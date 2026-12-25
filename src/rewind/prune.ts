import { copyFileSync, existsSync, lstatSync, readdirSync, readFileSync, renameSync, rmSync } from "node:fs"
import { rm } from "node:fs/promises"
import { dirname, join } from "node:path"
import { z } from "zod"
import { log } from "../log/log.ts"
import { parseJson } from "../json.ts"
import { gitEnv, runGit } from "../git.ts"
import { alive } from "../process.ts"
import { type Manifest, OPEN_FILE, readManifest } from "./live-rewind.ts"
import { heldByProcess, readRecords, removeRecord } from "./record.ts"
import { ownStore, PROJECT_FILE } from "./snapshots.ts"

const DAY_MS = 24 * 60 * 60 * 1000
const WARM_UP_REF = "refs/yc/warm-up"
// Objects written before their ref exists (a take, keepBytes, another process just starting) outlive the prune.
const PRUNE_EXPIRE = "1.hour.ago"
const OPENING_MS = 60_000
// A store on its way out, renamed first so a window that opens the project starts a new one.
const goneName = (now: number) => `.gone-${process.pid}-${now}`
export const isGone = (name: string) => /^\.gone-\d+-\d+$/.test(name)

export type Pruned = { manifests: number; refs: number; gc: "done" | "failed"; removed: boolean }

export type PruneLimits = {
  // Prompts sent before this lose their backups, unless their session is open.
  cutoff: number
  // The same for a /redo of a session that was left.
  redoCutoff: number
  // The ids of the sessions open in any window.
  open: ReadonlySet<string>
  // A deleted session: its prompts and /redo go however new they are, but for the prompts a copy of it still has.
  deleted?: { session: string; shared: ReadonlySet<string> }
  now?: number
}

// Whether the folder is a store YellowCode made; the snapshots folder may hold other things, and nothing else is
// touched there.
export function isStore(store: string): boolean {
  return lstatSync(store, { throwIfNoEntry: false })?.isDirectory() === true && ownStore(store)
}

const pause = () => new Promise((resolve) => setTimeout(resolve, 0))

// Prunes one project's store, whether or not the project is still there.
export async function pruneStore(store: string, limits: PruneLimits): Promise<Pruned> {
  const { cutoff, redoCutoff, open, now = Date.now() } = limits
  // Not of a manifest that cannot be read.
  const gone = (session: string | null | undefined) =>
    typeof session === "string" && session === limits.deleted?.session
  if (!isStore(store)) throw new Error("not a snapshot store")
  const gitDir = join(store, "git")
  const windows = windowsOf(store)
  const keptRefs = new Set(windows.snapshots.map((id) => `refs/yc/${id}`))
  const oldRefs = new Set<string>()
  let manifests = 0
  let left = 0
  // A recent manifest this version cannot read still names refs, so no stray is safe to remove.
  let unreadRecent = false
  const folder = join(store, "prompts")
  for (const [at, name] of listDir(folder).entries()) {
    if (!name.endsWith(".json")) continue
    // oxlint-disable-next-line no-await-in-loop -- keys and frames get through in a store with many prompts
    if (at % 50 === 49) await pause()
    const uuid = name.slice(0, -".json".length)
    const file = join(folder, name)
    const manifest = readManifest(store, uuid)
    const sentAt = manifest?.sentAt ?? lstatSync(file, { throwIfNoEntry: false })?.mtimeMs ?? now
    const old = sentAt < cutoff || (gone(manifest?.sessionId) && !limits.deleted?.shared.has(uuid))
    if (!old || windows.holds(uuid, manifest, open)) {
      left++
      if (manifest) for (const ref of refsOf(manifest)) keptRefs.add(ref)
      else unreadRecent = true
      continue
    }
    if (manifest) for (const ref of refsOf(manifest)) oldRefs.add(ref)
    rmSync(file, { force: true })
    manifests++
  }

  // A pending /redo needs its snapshots, which no manifest names. One of a session that was left lasts as long as a
  // prompt's snapshots do; a rewind that was cut off waits for the user.
  for (const record of readRecords(store)) {
    if (!record) {
      left++
      unreadRecent = true
      continue
    }
    const old = record.createdAt < redoCutoff || gone(record.sessionId)
    if (!heldByProcess(record) && record.redo.doing === null && old) {
      removeRecord(store, record.id)
      for (const id of record.refs) oldRefs.add(`refs/yc/${id}`)
      for (const blob of record.blobs) oldRefs.add(`refs/yc-outside/${blob}`)
      continue
    }
    left++
    for (const id of record.refs) keptRefs.add(`refs/yc/${id}`)
    for (const blob of record.blobs) keptRefs.add(`refs/yc-outside/${blob}`)
  }

  // A window opening the project right now has no index yet.
  const opened = lstatSync(join(store, PROJECT_FILE), { throwIfNoEntry: false })?.mtimeMs ?? 0
  if (left === 0 && windows.pids.length === 0 && Date.now() - opened > OPENING_MS) {
    const away = join(dirname(store), goneName(now))
    renameSync(store, away)
    await rm(away, { recursive: true, force: true })
    log.info("snapshot store removed", { manifests })
    return { manifests, refs: 0, gc: "done", removed: true }
  }

  const remove = (await refs(gitDir)).filter((ref) => {
    if (keptRefs.has(ref) || ref === WARM_UP_REF) return false
    if (oldRefs.has(ref)) return true
    return !unreadRecent && now - refTime(gitDir, ref, now) > DAY_MS
  })
  if (remove.length > 0) {
    const input = remove.map((ref) => `delete ${ref}\n`).join("")
    const deleted = await git(gitDir, ["update-ref", "--stdin"], { input })
    if (deleted.code !== 0) throw new Error(`git update-ref failed: ${deleted.stderr}`)
  }

  // A running window's index names blobs of files that did not change since, which its next snapshot takes as there
  // without looking. So they stay too, or nothing is pruned.
  const heads = await Promise.all(windows.pids.map((pid) => indexTree(store, pid)))
  if (heads.includes(undefined)) return { manifests, refs: remove.length, gc: "failed", removed: false }
  // Without the project's objects as alternates: with them, prune removes the store's own copy of a blob the
  // project's pack also holds. Loose objects only, so packs of unreachable trees stay behind.
  const pruning = await git(gitDir, ["prune", `--expire=${PRUNE_EXPIRE}`, "--", ...heads.flatMap((tree) => tree ?? [])])
  if (pruning.code !== 0) log.warn("snapshot prune failed, pruned refs only", pruning.stderr.trim())

  const pruned: Pruned = { manifests, refs: remove.length, gc: pruning.code === 0 ? "done" : "failed", removed: false }
  log.info("snapshots pruned", pruned)
  return pruned
}

// What the store could free: when the prompts that may go were sent, oldest first, and the bytes the rest needs.
export async function freeable(store: string, open: ReadonlySet<string>): Promise<{ ages: number[]; needed: number }> {
  const windows = windowsOf(store)
  const folder = join(store, "prompts")
  const ages: number[] = []
  const trees: string[] = []
  for (const [at, name] of listDir(folder).entries()) {
    if (!name.endsWith(".json")) continue
    // oxlint-disable-next-line no-await-in-loop -- as in pruneStore
    if (at % 50 === 49) await pause()
    const uuid = name.slice(0, -".json".length)
    const manifest = readManifest(store, uuid)
    if (manifest && !windows.holds(uuid, manifest, open)) ages.push(manifest.sentAt)
    else if (manifest)
      for (const { before, after, base } of manifest.segments)
        for (const point of [before, after, base?.before]) if (point) trees.push(point.tree)
  }
  for (const record of readRecords(store))
    for (const { safety, after } of record?.redo.done ?? []) trees.push(safety.tree, ...(after ? [after.tree] : []))
  if (trees.length === 0) return { ages: ages.toSorted((a, b) => a - b), needed: 0 }
  const args = ["rev-list", "--objects", "--disk-usage", "--missing=allow-any", "--stdin"]
  const input = `${[...new Set(trees)].join("\n")}\n`
  const used = await git(join(store, "git"), args, { input })
  if (used.code !== 0) log.warn("the size of open sessions' snapshots is not known", used.stderr)
  return { ages: ages.toSorted((a, b) => a - b), needed: used.code === 0 ? Number(used.stdout.trim()) || 0 : 0 }
}

const openFile = z.object({
  prompts: z.array(z.string()),
  sessions: z.array(z.string()),
  snapshots: z.array(z.string()),
})

// The windows that have the store open, by their index folders; those of ended ones are removed. Each names the prompts
// of its session, which may go on under another session id than the one a prompt was sent in, the session it goes on
// from, and its snapshots no manifest names yet.
function windowsOf(store: string) {
  const pids: number[] = []
  const prompts = new Set<string>()
  const sessions = new Set<string>()
  const snapshots: string[] = []
  for (const name of listDir(store)) {
    const pid = Number(/^index-(\d+)$/.exec(name)?.[1])
    if (!Number.isInteger(pid)) continue
    if (!alive(pid)) {
      rmSync(join(store, name), { recursive: true, force: true })
      continue
    }
    pids.push(pid)
    const json = parseJson(readText(join(store, name, OPEN_FILE)))
    const held = json.ok ? openFile.safeParse(json.value).data : undefined
    if (!held) continue
    for (const prompt of held.prompts) prompts.add(prompt)
    for (const session of held.sessions) sessions.add(session)
    snapshots.push(...held.snapshots)
  }
  return {
    pids,
    snapshots,
    holds(uuid: string, manifest: Manifest | null, open: ReadonlySet<string>): boolean {
      const session = manifest?.sessionId ?? null
      return prompts.has(uuid) || (session !== null && (open.has(session) || sessions.has(session)))
    },
  }
}

// The tree of what the window's index holds, null when it has none yet; undefined when it cannot be read. Read from a
// copy, as git would lock the index itself.
async function indexTree(store: string, pid: number): Promise<string | null | undefined> {
  const index = join(store, `index-${pid}`, "index")
  const copy = `${index}-prune-${process.pid}`
  try {
    if (!existsSync(index)) return null
    copyFileSync(index, copy)
    const written = await git(join(store, "git"), ["write-tree", "--missing-ok"], { env: { GIT_INDEX_FILE: copy } })
    if (written.code === 0) return written.stdout.trim()
    log.warn("a window's snapshot index could not be read", written.stderr)
    // A window that quit meanwhile holds nothing any more.
    return alive(pid) ? undefined : null
  } catch (error) {
    log.warn("a window's snapshot index could not be copied", String(error))
    return alive(pid) ? undefined : null
  } finally {
    rmSync(copy, { force: true })
    rmSync(`${copy}.lock`, { force: true })
  }
}

function refsOf(manifest: Manifest): string[] {
  const found: string[] = []
  for (const segment of manifest.segments) {
    for (const point of [segment.before, segment.after, segment.base?.before])
      if (point) found.push(`refs/yc/${point.id}`)
    for (const file of segment.outside) if (file.before) found.push(`refs/yc-outside/${file.before}`)
  }
  return found
}

async function refs(gitDir: string): Promise<string[]> {
  const listed = await git(gitDir, ["for-each-ref", "--format=%(refname)", "refs/yc/", "refs/yc-outside/"])
  if (listed.code !== 0) throw new Error(`git for-each-ref failed: ${listed.stderr}`)
  return listed.stdout.split("\n").filter(Boolean)
}

// A packed ref has no file of its own; packed-refs is at least as new as it. A ref with neither (reftable) counts as
// new, so it is never swept as a stray.
function refTime(gitDir: string, ref: string, now: number): number {
  const stat =
    lstatSync(join(gitDir, ref), { throwIfNoEntry: false }) ??
    lstatSync(join(gitDir, "packed-refs"), { throwIfNoEntry: false })
  return stat?.mtimeMs ?? now
}

async function git(
  gitDir: string,
  args: string[],
  { input, env = {} }: { input?: string; env?: Record<string, string> } = {},
): Promise<{ code: number; stdout: string; stderr: string }> {
  const run = await runGit(args, { env: gitEnv({ GIT_DIR: gitDir, ...env }), input })
  return { code: run.code, stdout: new TextDecoder().decode(run.stdout), stderr: run.stderr }
}

function listDir(dir: string): string[] {
  try {
    return readdirSync(dir)
  } catch {
    return []
  }
}

function readText(file: string): string {
  try {
    return readFileSync(file, "utf8")
  } catch {
    return ""
  }
}

// The prompts sent in the session that have backups.
export function promptsOf(store: string, session: string): Set<string> {
  const names = listDir(join(store, "prompts")).filter((name) => name.endsWith(".json"))
  const uuids = names.map((name) => name.slice(0, -".json".length))
  return new Set(uuids.filter((uuid) => readManifest(store, uuid)?.sessionId === session))
}
