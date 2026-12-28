// What an edit changes, for an agent that shows no diff and only gives what its model wrote: a text and the one in its
// place, or a whole file. The file itself tells where that goes, so it is read before the call runs, and once more after
// an edit, as a call that is not asked about can have run by the time its update is read.
import { readFileSync, statSync } from "node:fs"
import { diffText, wholeFile } from "../shared/hunks.ts"
import type { FileDiff } from "./tools.ts"

export type SaidEdit = { path: string } & ({ from: string; to: string } | { content: string })

const MAX_BYTES = 2_000_000

// Null when there is no such file; undefined for one that cannot be read as a text of a usual size.
function textIn(path: string): string | null | undefined {
  try {
    const stat = statSync(path, { throwIfNoEntry: false })
    if (!stat) return null
    if (!stat.isFile() || stat.size > MAX_BYTES) return undefined
    return readFileSync(path, "utf8")
  } catch {
    return undefined
  }
}

// `text` with its one `from` replaced; null when it is not there exactly once.
function swapped(text: string, from: string, to: string): string | null {
  const parts = from === "" ? [] : text.split(from)
  return parts.length === 2 ? parts.join(to) : null
}

const changed = (path: string, before: string, after: string): FileDiff => ({
  path,
  change: "update",
  movedTo: null,
  hunks: diffText(before, after),
})

// Where nothing tells the place.
const unplaced = (said: SaidEdit): FileDiff => ({
  path: said.path,
  change: "update",
  movedTo: null,
  hunks: "content" in said ? wholeFile(said.content, "+") : diffText(said.from, said.to),
  said,
})

// The change of a call that was just told of. `live`: it runs now; one read back from a saved session says nothing of
// the file as it is today.
export function changeAhead(said: SaidEdit, live: boolean): FileDiff {
  const text = live ? textIn(said.path) : undefined
  if ("content" in said) {
    // Only a file that is not there yet is surely a new one.
    if (text === null) return { path: said.path, change: "create", movedTo: null, hunks: wholeFile(said.content, "+") }
    return text === undefined || text === said.content ? unplaced(said) : changed(said.path, text, said.content)
  }
  const after = typeof text === "string" ? swapped(text, said.from, said.to) : null
  return typeof text === "string" && after !== null ? changed(said.path, text, after) : unplaced(said)
}

// The same once the call is done: the file as it is now shows where an edit went.
export function changeAfter(said: SaidEdit, ahead: FileDiff): FileDiff {
  if ("content" in said) return ahead
  const text = textIn(said.path)
  const before = typeof text === "string" ? swapped(text, said.to, said.from) : null
  return typeof text === "string" && before !== null ? changed(said.path, before, text) : ahead
}
