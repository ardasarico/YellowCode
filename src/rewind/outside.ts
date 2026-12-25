/* oxlint-disable no-await-in-loop */
import { accessSync, constants, lstatSync, readFileSync, renameSync, rmSync, statSync, unlinkSync } from "node:fs"
import { dirname, isAbsolute, join } from "node:path"
import { log } from "../log/log.ts"
import { writeBeside } from "./common.ts"
import { gitEnv, runGit } from "../git.ts"

// Files outside the snapshots' root: what the file held before a main-thread call changed it goes into the store as a
// blob of its own, and only the file's hash is taken afterwards.

async function git(store: string, args: string[], input?: Uint8Array): Promise<string | null> {
  const run = await runGit(args, { env: gitEnv({ GIT_DIR: join(store, "git") }), input })
  if (run.code === 0) return new TextDecoder().decode(run.stdout).trim()
  log.warn("git failed", { args: args.slice(0, 2), error: run.stderr })
  return null
}

// The bytes as a blob in the store, under a ref of its own so pruning finds it with the manifest that names it.
export async function keepBytes(store: string, bytes: Uint8Array): Promise<string | null> {
  const sha = await git(store, ["hash-object", "-w", "--no-filters", "--stdin"], bytes)
  if (!sha) return null
  return (await git(store, ["update-ref", `refs/yc-outside/${sha}`, sha])) === null ? null : sha
}

// The blob sha the file has now: null when nothing is there, undefined when it is no regular file or cannot be read.
export async function fileHash(store: string, file: string): Promise<string | null | undefined> {
  let stat: ReturnType<typeof lstatSync>
  try {
    stat = lstatSync(file, { throwIfNoEntry: false })
  } catch {
    return undefined
  }
  if (!stat) return null
  if (!stat.isFile()) return undefined
  return (await git(store, ["hash-object", "--no-filters", "--", file])) ?? undefined
}

export async function refsUnder(store: string, prefix: string): Promise<string[]> {
  const listed = await git(store, ["for-each-ref", "--format=%(refname)"])
  return (listed ?? "").split("\n").filter((ref) => ref.startsWith(prefix))
}

async function blobBytes(store: string, sha: string): Promise<Uint8Array | null> {
  const run = await runGit(["cat-file", "blob", sha], { env: gitEnv({ GIT_DIR: join(store, "git") }) })
  return run.code === 0 ? run.stdout : null
}

// A file outside the root as a rewind sees it: `before` is the blob it goes back to (null: no file), `after` the hash
// it must have now (null: no file), or it is kept. `mode` is the one a file brought back gets.
export type OutsideFile = { path: string; before: string | null; after: string | null; mode?: number }
export type OutsideResult = { restored: string[]; deleted: string[]; kept: string[] }

// Every folder above the file is a real folder, none a symlink but the system's own at the top, such as macOS's /tmp.
function plainFolders(file: string): boolean {
  if (!isAbsolute(file) || file.split("/").some((part) => part === "." || part === "..")) return false
  for (let dir = dirname(file); ; dir = dirname(dir)) {
    const stat = lstatSync(dir, { throwIfNoEntry: false })
    const ofSystem = stat?.isSymbolicLink() && stat.uid === 0 && dirname(dirname(dir)) === dirname(dir)
    if (!stat?.isDirectory() && !(ofSystem && statSync(dir).isDirectory())) return false
    if (dirname(dir) === dir) return true
  }
}

// The file's hash when a rewind may change it: a regular file, or none, in plain folders. Undefined otherwise.
export async function outsideNow(store: string, file: string): Promise<string | null | undefined> {
  try {
    return plainFolders(file) ? await fileHash(store, file) : undefined
  } catch {
    return undefined
  }
}

// What changes the files back once a restore has put them to `before`: what each holds now is stored for it. A file that
// cannot be read is left out.
export async function undoOutside(store: string, files: readonly OutsideFile[]): Promise<OutsideFile[]> {
  const undo: OutsideFile[] = []
  for (const file of files) {
    let before: string | null = null
    let mode: number | undefined
    if (file.after !== null) {
      try {
        const bytes = readFileSync(file.path, { flag: constants.O_RDONLY | constants.O_NOFOLLOW })
        before = await keepBytes(store, bytes)
        mode = lstatSync(file.path).mode & 0o777
      } catch {
        continue
      }
      if (before !== file.after) continue
    }
    undo.push({ path: file.path, before, after: file.before, mode })
  }
  return undo
}

// Puts each file back to `before` only while it still is exactly `after`, writing beside it and renaming over it; a
// file goes away only when `before` says there was none. A dry run checks the same and changes nothing.
export async function restoreOutside(
  store: string,
  files: readonly OutsideFile[],
  options: { dryRun?: boolean } = {},
): Promise<OutsideResult> {
  const result: OutsideResult = { restored: [], deleted: [], kept: [] }
  for (const file of files) {
    const now = await outsideNow(store, file.path)
    if (now !== undefined && now === file.before) continue
    const done = now === file.after && (options.dryRun ? writable(file.path) : await change(store, file))
    if (!done) result.kept.push(file.path)
    else if (file.before === null) result.deleted.push(file.path)
    else result.restored.push(file.path)
  }
  if (!options.dryRun && files.length > 0)
    log.info("outside files restored", {
      restored: result.restored.length,
      deleted: result.deleted.length,
      kept: result.kept.length,
    })
  return result
}

function writable(file: string): boolean {
  try {
    accessSync(dirname(file), constants.W_OK)
    return true
  } catch {
    return false
  }
}

// False when the file stays as it is.
async function change(store: string, file: OutsideFile): Promise<boolean> {
  if (file.before === null) {
    if ((await outsideNow(store, file.path)) !== file.after) return false
    try {
      unlinkSync(file.path)
      return true
    } catch {
      return false
    }
  }
  const bytes = await blobBytes(store, file.before)
  if (!bytes) return false
  const mode = file.mode ?? lstatSync(file.path, { throwIfNoEntry: false })?.mode
  // Checked before the temp file exists: from there to the rename nothing waits, so a quit cannot leave it behind.
  if ((await outsideNow(store, file.path)) !== file.after) return false
  let temp: string | null = null
  try {
    temp = writeBeside(file.path, bytes, mode === undefined ? 0o644 : mode & 0o777)
    renameSync(temp, file.path)
    return true
  } catch {
    if (temp) rmSync(temp, { force: true })
    return false
  }
}
