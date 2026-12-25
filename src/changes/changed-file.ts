import type { Hunk } from "../agent/tools.ts"

export type ChangedFile = {
  // Relative to the project's root with "/", or the full path of a file outside it.
  path: string
  // The path it had before, when it was renamed.
  from: string | null
  status: "added" | "changed" | "deleted"
  // Null when there are no lines to count.
  plus: number | null
  minus: number | null
  // "large" and "binary" files have no lines to show. "filtered": one of the user's git filters (git-lfs, git-crypt) has
  // to run to compare it. "folder": a new folder shown as one row, its path ending in "/". "unknown": its text before or
  // after is not kept.
  what: "text" | "binary" | "large" | "submodule" | "filtered" | "folder" | "unknown"
}

// `left` counts the lines cut from a very long diff.
export type FileDiff = { hunks: Hunk[]; left: number }

const MAX_LINES = 20_000
const SUBMODULE = "160000"

const count = (text: string | undefined) => (text === undefined || text === "-" ? null : Number(text))

// The output of `git diff --raw --numstat -z -M`. A file with no counts line did not change, only its time on disk did.
export function parseListing(listing: string): ChangedFile[] {
  const tokens = listing.split("\0")
  const files = new Map<string, ChangedFile>()
  let at = 0
  for (; tokens[at]?.startsWith(":"); at++) {
    const [, was, is, letter] = /^:(\d+) (\d+) \w+ \w+ ([A-Z])\d*$/.exec(tokens[at] ?? "") ?? []
    const renamed = letter === "R" || letter === "C"
    const from = renamed ? (tokens[++at] ?? null) : null
    const path = tokens[++at]
    if (path === undefined || letter === undefined) continue
    files.set(path, {
      path,
      from,
      status: letter === "A" ? "added" : letter === "D" ? "deleted" : "changed",
      plus: null,
      minus: null,
      what: was === SUBMODULE || is === SUBMODULE ? "submodule" : "text",
    })
  }
  const counted: ChangedFile[] = []
  for (; at < tokens.length; at++) {
    const [, plus, minus, name] = /^(\d+|-)\t(\d+|-)\t([\s\S]*)$/.exec(tokens[at] ?? "") ?? []
    if (name === undefined) continue
    // A rename has its two paths in tokens of their own.
    const file = files.get(name === "" ? (tokens[(at += 2)] ?? "") : name)
    if (!file) continue
    file.plus = count(plus)
    file.minus = count(minus)
    if (file.plus === null && file.what === "text") file.what = "binary"
    counted.push(file)
  }
  return counted
}

// The hunks of git's patch of one file. Each header says how many lines follow, so nothing between hunks is taken for one.
export function diffOf(patch: string): FileDiff {
  const lines = patch.split("\n")
  const hunks: Hunk[] = []
  let room = MAX_LINES
  let left = 0
  for (let at = 0; at < lines.length; at++) {
    const header = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(lines[at] ?? "")
    if (!header) continue
    const [oldStart = 0, oldLines = 1, newStart = 0, newLines = 1] = header
      .slice(1)
      .map((value) => (value === undefined ? undefined : Number(value)))
    const hunk: Hunk = { oldStart, oldLines, newStart, newLines, lines: [] }
    for (let was = oldLines, is = newLines; (was > 0 || is > 0) && at + 1 < lines.length;) {
      const line = lines[++at] ?? ""
      // "\ No newline at end of file"
      if (line.startsWith("\\")) continue
      if (!line.startsWith("+")) was--
      if (!line.startsWith("-")) is--
      if (room-- > 0) hunk.lines.push(line === "" ? " " : line)
      else left++
    }
    if (hunk.lines.length > 0) hunks.push(hunk)
  }
  return { hunks, left }
}

// A new file, all of it added.
export function addedDiff(text: string): FileDiff {
  if (text === "") return { hunks: [], left: 0 }
  const all = text.replace(/\n$/, "").split("\n")
  const lines = all.slice(0, MAX_LINES).map((line) => `+${line}`)
  const hunk = { oldStart: 0, oldLines: 0, newStart: 1, newLines: lines.length, lines }
  return { hunks: [hunk], left: all.length - lines.length }
}

export type Totals = { files: number; plus: number; minus: number }

export const totals = (files: readonly Pick<ChangedFile, "plus" | "minus">[]): Totals => ({
  files: files.length,
  plus: files.reduce((sum, file) => sum + (file.plus ?? 0), 0),
  minus: files.reduce((sum, file) => sum + (file.minus ?? 0), 0),
})
