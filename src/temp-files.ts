// What YellowCode writes for a moment and may hold secrets or the user's words: Pi's server file and the editor's prompt.
// Named with our pid, so what one that ended badly left is told from what a running one still uses.
import { readdirSync, rmSync, statSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { log } from "./log/log.ts"
import { homePath } from "./paths.ts"

const held = new Set<string>()
const remove = (path: string) => rmSync(path, { recursive: true, force: true })
process.on("exit", () => {
  for (const path of held) remove(path)
})

// Also removed when YellowCode ends before the returned function is called.
export function removedOnExit(path: string): () => void {
  held.add(path)
  return () => {
    remove(path)
    held.delete(path)
  }
}

const SERVERS = /^mcp-(?:(\d+)-)?[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\.json$/
const PROMPT = /^yellowcode-prompt-(?:(\d+)-)?[A-Za-z0-9]{6}$/
// For a name without a pid, from an earlier version.
const OLD_MS = 24 * 60 * 60 * 1000

function running(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return error instanceof Error && "code" in error && error.code === "EPERM"
  }
}

function sweep(folder: string, ours: RegExp): void {
  let names: string[]
  try {
    names = readdirSync(folder)
  } catch {
    return
  }
  for (const name of names) {
    const match = ours.exec(name)
    if (!match) continue
    const path = join(folder, name)
    try {
      const left = match[1] ? !running(Number(match[1])) : Date.now() - statSync(path).mtimeMs > OLD_MS
      if (left) remove(path)
    } catch (error) {
      log.warn("a temporary file stays", error)
    }
  }
}

export function sweepLeftovers(extensions = homePath("pi-extensions"), temp = tmpdir()): void {
  sweep(extensions, SERVERS)
  sweep(temp, PROMPT)
}
