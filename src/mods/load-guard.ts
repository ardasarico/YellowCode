import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { z } from "zod"
import { parseJson } from "../json.ts"
import { log } from "../log/log.ts"

// Loading a mod takes well under a second; one that another window is at for longer hangs there.
const HANGS_MS = 10_000

const Mark = z.object({ pid: z.number(), at: z.number(), version: z.string() })

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

// Code that never returns, or takes the process down, cannot be stopped from inside. So a file marks the mod whose code
// runs at the moment; one left behind by a YellowCode that is gone or hangs keeps the mod off from then on.
export type LoadGuard = {
  enter(id: string, version: string): void
  leave(id: string): void
  // This version did not get through its last load. Asking again, or another version, starts over: see `leave`.
  stuck(id: string, version: string): boolean
}

function attempt(what: () => void): void {
  try {
    what()
  } catch (error) {
    log.warn("cannot mark a mod as loading", error)
  }
}

export function createLoadGuard(folder: string): LoadGuard {
  const file = (id: string) => join(folder, `${id}.json`)
  return {
    enter: (id, version) =>
      attempt(() => {
        mkdirSync(folder, { recursive: true, mode: 0o700 })
        writeFileSync(file(id), JSON.stringify({ pid: process.pid, at: Date.now(), version }))
      }),
    leave: (id) => attempt(() => rmSync(file(id), { force: true })),
    stuck(id, version) {
      let text: string
      try {
        text = readFileSync(file(id), "utf8")
      } catch {
        return false
      }
      const json = parseJson(text)
      const mark = json.ok ? Mark.safeParse(json.value).data : undefined
      if (!mark || mark.version !== version || mark.pid === process.pid) return false
      return !alive(mark.pid) || Date.now() - mark.at > HANGS_MS
    },
  }
}
