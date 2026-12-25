// The sessions that began as a copy of another, marked in /resume, where the two have the same title. The mark is
// YellowCode's own: the agents keep none.
import { readFileSync } from "node:fs"
import { z } from "zod"
import type { SessionRef } from "../agent/sessions.ts"
import { saveFile } from "../files.ts"
import { parseJson } from "../json.ts"
import { homePath } from "../paths.ts"

const Copies = z.array(z.object({ agent: z.string(), id: z.string() }))

const copiesFile = () => homePath("copies.json")

// Read at each use, as another window may have changed it.
export function copies(path = copiesFile()): SessionRef[] {
  try {
    const json = parseJson(readFileSync(path, "utf8"))
    return (json.ok ? Copies.safeParse(json.value).data : undefined) ?? []
  } catch {
    return []
  }
}

// Throws when it cannot be saved.
export function setCopy({ agent, id }: SessionRef, on: boolean, path = copiesFile()): void {
  const all = copies(path)
  if (all.some((ref) => ref.agent === agent && ref.id === id) === on) return
  const others = all.filter((ref) => ref.agent !== agent || ref.id !== id)
  saveFile(path, JSON.stringify(on ? [...others, { agent, id }] : others))
}
