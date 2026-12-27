import { readlinkSync } from "node:fs"
import { lstat, readFile } from "node:fs/promises"
import { join } from "node:path"
import { gitDiff, gitRead } from "../git.ts"
import { statAt } from "../rewind/common.ts"
import { emptyTree, findProject } from "../rewind/snapshots.ts"
import { addedDiff, type ChangedFile, diffOf, type FileDiff, parseListing } from "./changed-file.ts"

// What git has not committed yet. The folder may be anyone's, so nothing its config names is run (git.ts).

export type UncommittedFile = ChangedFile & { untracked: boolean }
// `base` is what the files are held against: HEAD, or the empty tree before the first commit.
export type Uncommitted =
  | { kind: "no repository" }
  // Git took too long or failed.
  | { kind: "failed" }
  | { kind: "read"; root: string; base: string; files: UncommittedFile[] }

const TIMEOUT_MS = 10_000
// The same limit as git's core.bigFileThreshold (BIG_FILE).
const LARGE = 10 * 1024 * 1024
// Past this many new files, a folder with nothing but new files is one row.
const MANY = 500
// New files are read to count their lines, up to this much in one go.
const READ_LIMIT = 32 * 1024 * 1024

const COMPARE = ["-M", "--no-relative", "-O/dev/null"]

export async function readUncommitted(cwd: string): Promise<Uncommitted> {
  const found = await findProject(cwd).catch(() => null)
  if (!found?.project) return { kind: "no repository" }
  const { root, format } = found.project
  const list = (base: string) => gitDiff(["--raw", "--numstat", "-z", ...COMPARE, base, "--"], root, TIMEOUT_MS)
  const [first, others] = await Promise.all([list("HEAD"), untracked(root)])
  let base = "HEAD"
  let { run, filters } = first
  if (run && run.code !== 0) {
    // Before the first commit there is no HEAD.
    const head = await gitRead(["rev-parse", "--verify", "--quiet", "HEAD"], root, TIMEOUT_MS)
    if (head?.code !== 1) return { kind: "failed" }
    base = emptyTree(format)
    ;({ run, filters } = await list(base))
  }
  if (run?.code !== 0 || others === null) return { kind: "failed" }
  const changed = parseListing(run.stdout)
  const needFilter = await filtered(
    root,
    changed.map((file) => file.path),
    filters,
  )
  for (const file of changed) {
    if (needFilter.has(file.path)) Object.assign(file, { plus: null, minus: null, what: "filtered" })
    else if (file.what === "binary" && sizeOf(join(root, file.path)) > LARGE) file.what = "large"
  }
  const tracked = changed.map((file) => Object.assign(file, { untracked: false }))
  return { kind: "read", root, base, files: [...tracked, ...others].toSorted((a, b) => (a.path < b.path ? -1 : 1)) }
}

const sizeOf = (full: string) => statAt(full)?.size ?? 0

// The paths a filter that did not run would have changed on the way in, so comparing them says nothing.
async function filtered(root: string, paths: string[], filters: ReadonlySet<string>): Promise<Set<string>> {
  if (filters.size === 0 || paths.length === 0) return new Set()
  const args = ["check-attr", "-z", "--stdin", "filter"]
  const run = await gitRead(args, root, TIMEOUT_MS, { stdin: `${paths.join("\0")}\0` })
  const tokens = run?.stdout.split("\0") ?? []
  const found = new Set<string>()
  for (let at = 0; at + 2 < tokens.length; at += 3) if (filters.has(tokens[at + 2] ?? "")) found.add(tokens[at] ?? "")
  return found
}

async function untracked(root: string): Promise<UncommittedFile[] | null> {
  const list = async (...more: string[]) => {
    const args = ["--no-optional-locks", "ls-files", "-z", "--others", "--exclude-standard", ...more]
    const run = await gitRead(args, root, TIMEOUT_MS)
    return run?.code === 0 ? run.stdout.split("\0").filter(Boolean) : null
  }
  let paths = await list()
  if (paths && paths.length > MANY) paths = await list("--directory", "--no-empty-directory")
  if (paths === null) return null
  let room = READ_LIMIT
  const files: UncommittedFile[] = []
  for (const path of paths) {
    const file: UncommittedFile = {
      path,
      from: null,
      status: "added",
      plus: null,
      minus: null,
      // A repository inside this one is named as a folder too.
      what: path.endsWith("/") ? "folder" : "text",
      untracked: true,
    }
    files.push(file)
    if (file.what === "folder") continue
    // oxlint-disable-next-line no-await-in-loop -- one at a time, so a folder full of new files does not take all handles
    const read = await readNew(join(root, path), room)
    if (typeof read === "string") file.what = read
    else if (read !== null) {
      room -= read.length
      file.plus = lineCount(read)
      file.minus = 0
    }
  }
  return files
}

const lineCount = (bytes: Uint8Array) => {
  let lines = 0
  for (let at = bytes.indexOf(10); at !== -1; at = bytes.indexOf(10, at + 1)) lines++
  return bytes.length > 0 && bytes.at(-1) !== 10 ? lines + 1 : lines
}

// What a new file holds, a symlink the path it points to; or why there are no lines, null when it was not read.
async function readNew(full: string, room: number): Promise<Uint8Array | "binary" | "large" | "unknown" | null> {
  try {
    const stat = await lstat(full)
    if (stat.isSymbolicLink()) return Buffer.from(readlinkSync(full))
    if (!stat.isFile()) return "unknown"
    if (stat.size > LARGE) return "large"
    if (stat.size > room) return null
    const bytes = await readFile(full)
    // As git tells a binary file.
    return bytes.subarray(0, 8000).includes(0) ? "binary" : bytes
  } catch {
    return "unknown"
  }
}

// Null when it cannot be read any more; no hunks when there are no lines to show.
export async function uncommittedDiff(
  state: Extract<Uncommitted, { kind: "read" }>,
  file: UncommittedFile,
): Promise<FileDiff | null> {
  if (file.what !== "text" && file.what !== "submodule") return { hunks: [], left: 0 }
  if (file.untracked) {
    const read = await readNew(join(state.root, file.path), LARGE)
    if (read === "unknown" || read === null) return null
    return typeof read === "string" ? { hunks: [], left: 0 } : addedDiff(new TextDecoder().decode(read))
  }
  const paths = [file.path, ...(file.from === null ? [] : [file.from])].map((path) => `:(top,literal)${path}`)
  const args = ["-p", "-U3", "--inter-hunk-context=0", ...COMPARE, state.base, "--", ...paths]
  const { run } = await gitDiff(args, state.root, TIMEOUT_MS)
  return run?.code === 0 ? diffOf(run.stdout) : null
}

// Runs one at a time: asked for while one runs, it runs once more after it, and everyone who asked meanwhile gets that.
export function coalesced<T>(work: () => Promise<T>): () => Promise<T> {
  let running: Promise<T> | null = null
  let next: Promise<T> | null = null
  const start = (): Promise<T> => {
    const run = work().finally(() => {
      if (running === run) running = null
    })
    running = run
    return run
  }
  return () => {
    if (!running) return start()
    next ??= running
      .catch(() => {})
      .then(() => {
        next = null
        return start()
      })
    return next
  }
}
