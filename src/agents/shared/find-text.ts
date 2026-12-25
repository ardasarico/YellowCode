// The search inside saved conversations: what counts as a match, and the reading of session files for it. Nothing is
// indexed: 1 GB of files takes well under a second to look through, and a piece of one a few milliseconds.
/* oxlint-disable no-await-in-loop -- files and their pieces are read one after the other */
import type { Found } from "../../agent/agent.ts"
import type { SessionHit, SessionRef } from "../../agent/sessions.ts"

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")

// Escape sequences and characters that would show as stray text or turn the line around.
const clean = (text: string) =>
  Bun.stripANSI(text)
    .replace(/[\s\p{Cc}]+/gu, " ")
    .replace(/\p{Cf}/gu, "")

// Kept of a long line on each side of the match, more than a row shows.
const AROUND = 200

// The first line of a text that holds the query, in any case; null when none does.
export function finder(query: string): (text: string) => SessionHit["line"] | null {
  const wanted = new RegExp(escape(query), "iu")
  return (text) => {
    const found = wanted.exec(text)
    if (!found) return null
    const start = text.lastIndexOf("\n", found.index) + 1
    const end = text.indexOf("\n", found.index + found[0].length)
    const last = found.index + found[0].length
    return {
      before: clean(text.slice(start, found.index)).trimStart().slice(-AROUND),
      match: clean(found[0]),
      after: clean(text.slice(last, end === -1 ? undefined : end))
        .trimEnd()
        .slice(0, AROUND),
    }
  }
}

const PIECE = 2 * 1024 * 1024
// The keys and the frames get through this often.
const BUSY_MS = 8
const NEWLINE = 0x0a

const pause = () => new Promise<void>((resolve) => setImmediate(resolve))

// The lines of a file that match `wanted`, which has to be global. Ends early once `signal` aborts.
export async function* matchingLines(path: string, wanted: RegExp, signal?: AbortSignal): AsyncGenerator<string> {
  const file = Bun.file(path)
  const { size } = file
  let carry: Uint8Array = new Uint8Array(0)
  let since = performance.now()
  for (let from = 0; from < size; from += PIECE) {
    const read = await file.slice(from, Math.min(size, from + PIECE)).bytes()
    if (signal?.aborted) return
    since = performance.now()
    const bytes = carry.length === 0 ? read : Buffer.concat([carry, read])
    // The end of a file still being written may be half a line, which no match can be read from anyway.
    const end = from + PIECE >= size ? bytes.length : bytes.lastIndexOf(NEWLINE) + 1
    carry = bytes.slice(end)
    const text = new TextDecoder().decode(bytes.subarray(0, end))
    wanted.lastIndex = 0
    for (let found = wanted.exec(text); found; found = wanted.exec(text)) {
      const start = text.lastIndexOf("\n", found.index) + 1
      const newline = text.indexOf("\n", found.index)
      yield text.slice(start, newline === -1 ? undefined : newline)
      if (newline === -1) break
      wanted.lastIndex = newline + 1
      if (performance.now() - since < BUSY_MS) continue
      await pause()
      if (signal?.aborted) return
      since = performance.now()
    }
  }
}

// Looks through session files of JSON lines. `said` gives what the user or the agent said in a line, null for any other.
export async function searchFiles(
  query: string,
  files: { ref: SessionRef; path: string | null }[],
  said: (line: string) => string | null,
  signal: AbortSignal,
  found: Found,
): Promise<void> {
  const find = finder(query)
  // As the query stands in a JSON string.
  const raw = new RegExp(escape(JSON.stringify(query).slice(1, -1)), "giu")
  for (const { ref, path } of files) {
    if (path !== null) {
      try {
        for await (const text of matchingLines(path, raw, signal)) {
          const spoken = said(text)
          const line = spoken === null ? null : find(spoken)
          if (!line) continue
          found.hit({ ref, line })
          break
        }
      } catch {
        // Gone since the list was read, or not readable.
      }
    }
    if (signal.aborted) return
    found.done(ref)
  }
}
