import { afterAll, expect, test } from "bun:test"
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { refsUnder } from "./outside.ts"
import { pruneStore } from "./prune.ts"
import { openSnapshots, type Snapshots } from "./snapshots.ts"

const temp = mkdtempSync(join(tmpdir(), "yellowcode-prune-"))
const saved = { HOME: process.env["HOME"], YELLOWCODE_SNAPSHOT_DIR: process.env["YELLOWCODE_SNAPSHOT_DIR"] }
mkdirSync(join(temp, "home"))
process.env["HOME"] = join(temp, "home")
process.env["YELLOWCODE_SNAPSHOT_DIR"] = join(temp, "store")
afterAll(() => {
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  rmSync(temp, { recursive: true, force: true })
})

function git(cwd: string, ...args: string[]): void {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")))
  const result = Bun.spawnSync(["git", "-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd, env })
  if (result.exitCode !== 0) throw new Error(result.stderr.toString())
}

function listing(dir: string): string[] {
  return readdirSync(dir, { recursive: true, encoding: "utf8" })
    .map((path) => {
      const stat = lstatSync(join(dir, path))
      return `${path} ${stat.size} ${stat.mtimeMs}`
    })
    .toSorted()
}

const NOTHING = { base: null, outside: [], outsideKept: [] }

function manifest(
  snapshots: Snapshots,
  uuid: string,
  sentAt: number,
  id: string,
  tree: string,
  sessionId: string | null = null,
): void {
  const point = { id, tree, unknown: [] }
  const segment = { kind: "turn", before: point, beforeAt: sentAt, after: null, changes: [], writes: [], ...NOTHING }
  mkdirSync(join(snapshots.store, "prompts"), { recursive: true })
  const body = { uuid, sessionId, sentAt, segments: [segment], latest: {}, shells: [] }
  writeFileSync(join(snapshots.store, "prompts", `${uuid}.json`), JSON.stringify(body))
}

test("old manifests and their refs go, recent snapshots still read", async () => {
  const dir = join(temp, "project")
  mkdirSync(dir)
  writeFileSync(join(dir, "kept.txt"), "committed\n")
  git(dir, "init", "-q", "-b", "main")
  git(dir, "add", "-A")
  git(dir, "commit", "-qm", "first")
  const snapshots = await openSnapshots(dir)
  if (!snapshots) throw new Error("snapshots off")

  writeFileSync(join(dir, "new.txt"), "old\n")
  const old = await snapshots.take("old")
  writeFileSync(join(dir, "new.txt"), "recent\n")
  writeFileSync(join(dir, "shared.txt"), "shared\n")
  const recent = await snapshots.take("recent")
  // The project now holds, packed, a blob the store has its own copy of.
  git(dir, "add", "shared.txt")
  git(dir, "commit", "-qm", "shared")
  git(dir, "gc", "-q")
  writeFileSync(join(dir, "new.txt"), "stray\n")
  await snapshots.take("stray")
  if (!old || !recent) throw new Error("snapshot not taken")

  const projectGit = listing(join(dir, ".git"))
  writeFileSync(
    join(snapshots.store, `index-${process.pid}`, "open.json"),
    '{"prompts":[],"sessions":[],"snapshots":[]}',
  )
  const now = Date.now()
  const day = 24 * 60 * 60 * 1000
  manifest(snapshots, "old-prompt", now - 40 * day, "old", old.tree)
  manifest(snapshots, "recent-prompt", now - day, "recent", recent.tree)
  const twoDaysAgo = new Date(now - 2 * day)
  utimesSync(join(snapshots.store, "git", "refs", "yc", "stray"), twoDaysAgo, twoDaysAgo)

  const limits = { cutoff: now - 30 * day, redoCutoff: now - 30 * day, open: new Set<string>(), now }
  const pruned = await pruneStore(snapshots.store, limits)
  expect(pruned).toEqual({ manifests: 1, refs: 2, gc: "done", removed: false })
  expect(existsSync(join(snapshots.store, "prompts", "old-prompt.json"))).toBe(false)
  expect(await refsUnder(snapshots.store, "refs/yc/")).toEqual(["refs/yc/recent"])

  expect(listing(join(dir, ".git"))).toEqual(projectGit)

  const entries = await snapshots.entries(recent.tree, ["new.txt", "kept.txt", "shared.txt"])
  const blobs = await snapshots.blobs([...entries.values()].map((entry) => entry.sha))
  expect([...blobs.values()].map((bytes) => new TextDecoder().decode(bytes)).toSorted()).toEqual([
    "committed\n",
    "recent\n",
    "shared\n",
  ])
  // Read without the project's objects: the store's own copy.
  const shared = entries.get("shared.txt")?.sha ?? ""
  const own = Bun.spawnSync(["git", "cat-file", "-e", shared], {
    env: { PATH: process.env["PATH"] ?? "", GIT_DIR: join(snapshots.store, "git") },
  })
  expect(own.exitCode).toBe(0)
}, 30_000)

test("backups of an open session stay, and what a running window's index holds is not pruned", async () => {
  const dir = join(temp, "project-open")
  mkdirSync(dir)
  writeFileSync(join(dir, "file.txt"), "held\n")
  const snapshots = await openSnapshots(dir)
  if (!snapshots) throw new Error("snapshots off")
  const now = Date.now()
  const day = 24 * 60 * 60 * 1000
  for (const id of ["by-session", "by-prompt", "closed"]) {
    // oxlint-disable-next-line no-await-in-loop -- one after another
    const taken = await snapshots.take(id)
    manifest(snapshots, id, now - 40 * day, id, taken?.tree ?? "", id === "by-session" ? "open" : "other")
  }
  // The session went on under another id, as a copy does.
  writeFileSync(
    join(snapshots.store, `index-${process.pid}`, "open.json"),
    '{"prompts":["by-prompt"],"sessions":[],"snapshots":[]}',
  )
  // Older than what the prune spares for being new.
  const objects = join(snapshots.store, "git", "objects")
  const longAgo = new Date(now - 2 * day)
  for (const name of readdirSync(objects, { recursive: true, encoding: "utf8" }))
    utimesSync(join(objects, name), longAgo, longAgo)

  const limits = { cutoff: now - 7 * day, redoCutoff: now - 7 * day, open: new Set(["open"]), now }
  expect(await pruneStore(snapshots.store, limits)).toMatchObject({ manifests: 1, refs: 1 })
  expect(readdirSync(join(snapshots.store, "prompts")).toSorted()).toEqual(["by-prompt.json", "by-session.json"])

  // Once no session holds them they go, but the next snapshot still has the file nothing changed since.
  rmSync(join(snapshots.store, `index-${process.pid}`, "open.json"))
  await pruneStore(snapshots.store, { ...limits, open: new Set<string>() })
  expect(readdirSync(join(snapshots.store, "prompts"))).toEqual([])
  const next = await snapshots.take("next")
  const entry = (await snapshots.entries(next?.tree ?? "", ["file.txt"])).get("file.txt")
  expect(await snapshots.missing([entry?.sha ?? ""])).toEqual(new Set())
})

const redo = { prompt: "a", newest: "b", shown: [], done: [], paths: [], outside: [], doing: null, left: [] }
const record = (pid: number | null, id: string, createdAt: number) =>
  JSON.stringify({ id, pid, started: "", sessionId: null, createdAt, refs: [id], blobs: [], redo })

test("a pending /redo keeps its snapshots, and one of a session left long ago goes", async () => {
  const dir = join(temp, "project-redo")
  mkdirSync(dir)
  writeFileSync(join(dir, "file.txt"), "one\n")
  git(dir, "init", "-q", "-b", "main")
  const snapshots = await openSnapshots(dir)
  if (!snapshots) throw new Error("snapshots off")
  const ids = ["running", "left", "killed", "gone"]
  for (const id of ids) {
    writeFileSync(join(dir, "file.txt"), id)
    // oxlint-disable-next-line no-await-in-loop -- one after another
    await snapshots.take(id)
  }

  const now = Date.now()
  const day = 24 * 60 * 60 * 1000
  const twoDaysAgo = new Date(now - 2 * day)
  for (const id of ids) utimesSync(join(snapshots.store, "git", "refs", "yc", id), twoDaysAgo, twoDaysAgo)
  const ended = Bun.spawn(["true"])
  await ended.exited
  const records = join(snapshots.store, "rewinds")
  mkdirSync(records, { recursive: true })
  writeFileSync(join(records, "running.json"), record(process.pid, "running", now - 40 * day))
  writeFileSync(join(records, "left.json"), record(null, "left", now - 2 * day))
  writeFileSync(join(records, "killed.json"), record(ended.pid, "killed", now - 2 * day))
  writeFileSync(join(records, "gone.json"), record(null, "gone", now - 40 * day))

  const limits = { cutoff: now - 30 * day, redoCutoff: now - 30 * day, open: new Set<string>(), now }
  expect(await pruneStore(snapshots.store, limits)).toEqual({ manifests: 0, refs: 1, gc: "done", removed: false })
  const kept = ["killed", "left", "running"]
  expect(await refsUnder(snapshots.store, "refs/yc/")).toEqual(kept.map((id) => `refs/yc/${id}`))
  expect(readdirSync(records).toSorted()).toEqual(kept.map((id) => `${id}.json`))
})

test("the backups of a deleted session go however new, but for the prompts a copy still has", async () => {
  const dir = join(temp, "project-deleted")
  mkdirSync(dir)
  writeFileSync(join(dir, "file.txt"), "held\n")
  const snapshots = await openSnapshots(dir)
  if (!snapshots) throw new Error("snapshots off")
  const now = Date.now()
  const sent = { own: "gone", shared: "gone", open: "gone", other: "other" }
  for (const [id, session] of Object.entries(sent)) {
    // oxlint-disable-next-line no-await-in-loop
    const taken = await snapshots.take(id)
    if (taken) manifest(snapshots, id, now, id, taken.tree, session)
  }
  // Another window's session has the prompt, as a copy it runs.
  const index = join(snapshots.store, `index-${process.pid}`)
  writeFileSync(join(index, "open.json"), '{"prompts":["open"],"sessions":[],"snapshots":[]}')
  // One that cannot be read is nobody's.
  writeFileSync(join(snapshots.store, "prompts", "unread.json"), "{")
  const everything = { cutoff: -Infinity, redoCutoff: -Infinity, open: new Set<string>() }
  expect(await pruneStore(snapshots.store, everything)).toMatchObject({ manifests: 0, refs: 0 })
  const deleted = { session: "gone", shared: new Set(["shared"]) }
  const pruned = await pruneStore(snapshots.store, { ...everything, deleted })
  expect(pruned).toMatchObject({ manifests: 1, refs: 1, removed: false })
  expect(await refsUnder(snapshots.store, "refs/yc/")).toEqual(["refs/yc/open", "refs/yc/other", "refs/yc/shared"])
})
