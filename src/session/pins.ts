// The sessions the user pinned to the top of /resume, by project folder. The agents have no place for it.
import { mkdirSync, readFileSync } from "node:fs"
import { dirname } from "node:path"
import { z } from "zod"
import type { SessionRef } from "../agent/sessions.ts"
import { parseJson } from "../json.ts"
import { homePath } from "../paths.ts"
import { writeJson } from "../rewind/common.ts"
import { real } from "../trust/folder.ts"

const Pins = z.record(z.string(), z.array(z.object({ agent: z.string(), id: z.string() })))
type Pins = z.infer<typeof Pins>

export const pinsFile = () => homePath("pins.json")

// Read at each use, as another window may have changed it.
function readPins(path: string): Pins {
  try {
    const json = parseJson(readFileSync(path, "utf8"))
    return (json.ok ? Pins.safeParse(json.value).data : undefined) ?? {}
  } catch {
    return {}
  }
}

export const pinned = (cwd: string, path = pinsFile()): SessionRef[] => readPins(path)[real(cwd)] ?? []

// Throws when it cannot be saved.
export function setPinned(cwd: string, ref: SessionRef, on: boolean, path = pinsFile()): void {
  const { [real(cwd)]: own = [], ...others } = readPins(path)
  const kept = own.filter((pin) => pin.agent !== ref.agent || pin.id !== ref.id)
  const next = on ? [...kept, { agent: ref.agent, id: ref.id }] : kept
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
  writeJson(path, next.length > 0 ? { ...others, [real(cwd)]: next } : others)
}
