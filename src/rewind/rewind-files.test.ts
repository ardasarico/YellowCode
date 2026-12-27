import { afterAll, expect, setDefaultTimeout, test } from "bun:test"
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createSession } from "../session/session.ts"
import type { Session, UserMessage } from "../session/types.ts"
import { writeManifest } from "./common.ts"
import { type Capture, readManifest } from "./live-rewind.ts"
import { livePreview } from "./preview.ts"
import { createFileRewind } from "./rewind-files.ts"
import type { Write } from "./restore.ts"
import { openSnapshots, type Snapshots } from "./snapshots.ts"

// Each step is a few git calls, which take their time while the other tests run.
setDefaultTimeout(30_000)

const temp = mkdtempSync(join(tmpdir(), "yellowcode-rewind-files-"))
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

function git(cwd: string, ...args: string[]) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")))
  const result = Bun.spawnSync(["git", "-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd, env })
  if (result.exitCode !== 0) throw new Error(result.stderr.toString())
}

const user = (id: string, uuid: string): UserMessage => ({
  kind: "user",
  id,
  text: id,
  images: [],
  to: null,
  queue: null,
  uuid,
})

// A committed project whose prompts are saved the way the live capture saves them.
async function project(name: string, files: Record<string, string>) {
  const dir = join(temp, name)
  mkdirSync(dir)
  const old = new Date(Date.now() - 60_000)
  for (const [path, content] of Object.entries(files)) {
    writeFileSync(join(dir, path), content)
    utimesSync(join(dir, path), old, old)
  }
  git(dir, "init", "-q", "-b", "main")
  git(dir, "add", "-A")
  git(dir, "commit", "-qm", "first")
  const snapshots = await openSnapshots(dir)
  if (!snapshots) throw new Error("snapshots off")

  let taken = 0
  const take = async () => {
    const id = `t${taken++}`
    const point = await snapshots.take(id)
    return point ? { ...point, id } : null
  }
  const prompt = async (uuid: string, edit: () => void, writes: Write[] = []) => {
    const beforeAt = Date.now()
    const before = await take()
    await Bun.sleep(20)
    edit()
    const after = await take()
    if (!before || !after) throw new Error("no snapshot")
    const changes = await snapshots.changes(before.tree, after.tree)
    const segment = {
      kind: "turn",
      before,
      beforeAt,
      after,
      changes,
      writes,
      base: null,
      outside: [],
      outsideKept: [],
    }
    mkdirSync(join(snapshots.store, "prompts"), { recursive: true })
    const manifest = { uuid, sessionId: null, sentAt: beforeAt, segments: [segment], latest: {}, shells: [] }
    writeFileSync(join(snapshots.store, "prompts", `${uuid}.json`), JSON.stringify(manifest))
  }
  return { dir, snapshots, take, prompt }
}

const sessionOf = (...uuids: string[]): Session => ({
  ...createSession().state,
  items: uuids.map((uuid) => `item-${uuid}`),
  byId: Object.fromEntries(uuids.map((uuid) => [`item-${uuid}`, user(`item-${uuid}`, uuid)])),
})

const captureOf = (snapshots: Snapshots, snapshot: Capture["snapshot"]): Capture => ({
  snapshots: Promise.resolve(snapshots),
  offReason: () => null,
  before: async () => {},
  drop: () => {},
  follow: () => () => {},
  helper: () => {},
  settle: async () => {},
  stop: async () => {},
  snapshot,
  release: () => {},
  own: () => () => {},
  keep: () => {},
  asked: async () => {},
  adopt: () => {},
  running: () => Promise.resolve(undefined),
  add: () => Promise.resolve(false),
})

test("a rewind after one whose after-snapshot failed touches nothing", async () => {
  const { dir, snapshots, take, prompt } = await project("project", { "p.txt": "base\n", "q.txt": "q0\n" })
  await prompt("u1", () => writeFileSync(join(dir, "q.txt"), "q1\n"))
  await prompt("u2", () => writeFileSync(join(dir, "p.txt"), "claude\n"))

  let calls = 0
  // The first rewind's R is call 0, its R_after (failing) call 1.
  const capture = captureOf(snapshots, () => (calls++ === 1 ? Promise.resolve(null) : take()))
  const session: Session = {
    ...createSession().state,
    items: ["a", "b"],
    byId: { a: user("a", "u1"), b: user("b", "u2") },
  }
  const files = createFileRewind(capture, dir)
  const seen = new Set(["p.txt", "q.txt"])

  expect((await files.rewind(session, "b", seen)).kind).toBe("done")
  writeFileSync(join(dir, "p.txt"), "mine\n")
  expect(await files.rewind(session, "a", seen)).toEqual({
    kind: "failed",
    reason: "the last rewind left no snapshot; /redo or send first",
  })
  expect(readFileSync(join(dir, "p.txt"), "utf8")).toBe("mine\n")
  expect(readFileSync(join(dir, "q.txt"), "utf8")).toBe("q1\n")
})

test("a file changed after the dialog opened stops the rewind until it is seen", async () => {
  const { dir, snapshots, take, prompt } = await project("changed", { "p.txt": "base\n" })
  await prompt("u1", () => writeFileSync(join(dir, "p.txt"), "claude\n"))
  writeFileSync(join(dir, "p.txt"), "mine\n")
  const session: Session = { ...createSession().state, items: ["a"], byId: { a: user("a", "u1") } }
  const files = createFileRewind(captureOf(snapshots, take), dir)

  expect(await files.rewind(session, "a", new Set())).toMatchObject({ kind: "changed", edited: ["p.txt"] })
  expect(readFileSync(join(dir, "p.txt"), "utf8")).toBe("mine\n")
  expect((await files.rewind(session, "a", new Set(["p.txt"]))).kind).toBe("done")
  expect(readFileSync(join(dir, "p.txt"), "utf8")).toBe("base\n")
})

test("a file edited between two undone prompts is a conflict for the rewind over both only", async () => {
  const { dir, snapshots, take, prompt } = await project("between", { "a.txt": "a0\n", "b.txt": "b0\n" })
  await prompt("u1", () => writeFileSync(join(dir, "a.txt"), "a1\n"))
  writeFileSync(join(dir, "b.txt"), "mine\n")
  await prompt("u2", () => writeFileSync(join(dir, "b.txt"), "claude\n"))
  const session: Session = {
    ...createSession().state,
    items: ["a", "b"],
    byId: { a: user("a", "u1"), b: user("b", "u2") },
  }
  const files = createFileRewind(captureOf(snapshots, take), dir)

  const shown = await livePreview(captureOf(snapshots, take), dir)(session, 1)
  expect(shown?.conflicts).toEqual([])
  expect((await shown?.dryRun?.(0))?.edited).toEqual(["b.txt"])
  expect((await shown?.dryRun?.(1))?.edited).toEqual([])
  expect(await files.rewind(session, "a", new Set())).toMatchObject({ kind: "changed", edited: ["b.txt"] })
  expect(readFileSync(join(dir, "b.txt"), "utf8")).toBe("claude\n")
  expect((await files.rewind(session, "b", new Set())).kind).toBe("done")
  expect(readFileSync(join(dir, "b.txt"), "utf8")).toBe("mine\n")
})

test("redo brings back the undone files but keeps one edited after the rewind", async () => {
  const { dir, snapshots, take, prompt } = await project("redo", { "p.txt": "p0\n", "q.txt": "q0\n" })
  await prompt("u1", () => {
    writeFileSync(join(dir, "p.txt"), "p1\n")
    writeFileSync(join(dir, "q.txt"), "q1\n")
  })
  const session: Session = { ...createSession().state, items: ["a"], byId: { a: user("a", "u1") } }
  const files = createFileRewind(captureOf(snapshots, take), dir)

  expect((await files.rewind(session, "a", new Set(["p.txt", "q.txt"]))).kind).toBe("done")
  expect(readFileSync(join(dir, "p.txt"), "utf8")).toBe("p0\n")
  writeFileSync(join(dir, "q.txt"), "mine\n")

  expect(await files.redo(session)).toMatchObject({
    kind: "done",
    paths: ["p.txt"],
    kept: ["q.txt (changed after the rewind)"],
  })
  expect(readFileSync(join(dir, "p.txt"), "utf8")).toBe("p1\n")
  expect(readFileSync(join(dir, "q.txt"), "utf8")).toBe("mine\n")
})

test("/redo works when the snapshot after the rewind failed", async () => {
  const { dir, snapshots, take, prompt } = await project("unseen", { "a.txt": "a0\n", "b.txt": "b0\n" })
  await prompt("u1", () => {
    writeFileSync(join(dir, "a.txt"), "a1\n")
    writeFileSync(join(dir, "b.txt"), "b1\n")
  })
  let calls = 0
  const capture = captureOf(snapshots, () => (calls++ === 1 ? Promise.resolve(null) : take()))
  const session = sessionOf("u1")
  const files = createFileRewind(capture, dir)
  expect((await files.rewind(session, "item-u1", new Set())).kind).toBe("done")
  writeFileSync(join(dir, "b.txt"), "mine\n")
  expect(await files.redo(session)).toEqual({
    kind: "done",
    paths: ["a.txt"],
    kept: ["b.txt (changed after the rewind)"],
  })
  expect(readFileSync(join(dir, "a.txt"), "utf8")).toBe("a1\n")
})

test("a rewind over a later prompt without its snapshots touches no file", async () => {
  const { dir, snapshots, take, prompt } = await project("half", { "a.txt": "a0\n", "b.txt": "b0\n" })
  await prompt("u1", () => writeFileSync(join(dir, "a.txt"), "a1\n"))
  await prompt("u2", () => writeFileSync(join(dir, "b.txt"), "b1\n"))
  // The second prompt went out before its snapshot was ready.
  const manifest = readManifest(snapshots.store, "u2")
  if (!manifest) throw new Error("no manifest")
  for (const segment of manifest.segments) Object.assign(segment, { before: null, changes: [] })
  writeManifest(snapshots.store, manifest)

  const files = createFileRewind(captureOf(snapshots, take), dir)
  expect(await files.rewind(sessionOf("u1", "u2"), "item-u1", new Set())).toEqual({ kind: "untracked", which: "later" })
  expect(readFileSync(join(dir, "a.txt"), "utf8")).toBe("a1\n")
})

test("untracked files over 10 MB the undone prompt made or deleted are named as kept", async () => {
  const { dir, snapshots, take, prompt } = await project("big", { "a.txt": "a\n" })
  const big = new Uint8Array(11 * 1024 * 1024)
  writeFileSync(join(dir, "old.bin"), big)
  await prompt("u1", () => {
    writeFileSync(join(dir, "new.bin"), big)
    rmSync(join(dir, "old.bin"))
  })
  const session: Session = { ...createSession().state, items: ["a"], byId: { a: user("a", "u1") } }
  const result = await createFileRewind(captureOf(snapshots, take), dir).rewind(session, "a", new Set())

  expect(result.kind === "done" && result.kept.toSorted()).toEqual(["new.bin", "old.bin"])
  expect(existsSync(join(dir, "new.bin"))).toBe(true)
})

test.each([
  ["moved", (dir: string) => renameSync(join(dir, "notes.md"), join(dir, "docs", "notes.md")), ["docs/notes.md"]],
  ["deleted", (dir: string) => rmSync(join(dir, "notes.md")), []],
])("the user's own file the agent %s stops the rewind that would lose it", async (name, agent, deletes) => {
  const { dir, snapshots, take, prompt } = await project(`own-${name}`, { "a.txt": "a0\n" })
  mkdirSync(join(dir, "docs"))
  await prompt("u1", () => writeFileSync(join(dir, "a.txt"), "a1\n"))
  writeFileSync(join(dir, "notes.md"), "mine\n")
  await prompt("u2", () => agent(dir))
  const session = sessionOf("u1", "u2")
  const files = createFileRewind(captureOf(snapshots, take), dir)

  expect(await files.rewind(session, "item-u1", new Set())).toMatchObject({
    kind: "changed",
    edited: ["notes.md"],
    deletes,
  })
  expect(readFileSync(join(dir, "a.txt"), "utf8")).toBe("a1\n")
  expect(existsSync(join(dir, "docs", "notes.md"))).toBe(name === "moved")

  expect((await files.rewind(session, "item-u1", new Set(["notes.md"]))).kind).toBe("done")
  expect(existsSync(join(dir, "docs", "notes.md"))).toBe(false)
  expect((await files.redo(session)).kind).toBe("done")
  expect(existsSync(join(dir, "docs", "notes.md"))).toBe(name === "moved")

  // Back to the second prompt only, the file is as the user left it, and nothing is lost.
  expect((await files.rewind(session, "item-u2", new Set())).kind).toBe("done")
  expect(readFileSync(join(dir, "notes.md"), "utf8")).toBe("mine\n")
})

test("an edit an earlier rewind brought back is not lost by the next one", async () => {
  const { dir, snapshots, take, prompt } = await project("twice", { "a.txt": "a0\n" })
  await prompt("u1", () => writeFileSync(join(dir, "a.txt"), "a1\n"))
  writeFileSync(join(dir, "a.txt"), "mine\n")
  await prompt("u2", () => writeFileSync(join(dir, "a.txt"), "a2\n"))
  const session = sessionOf("u1", "u2")
  const files = createFileRewind(captureOf(snapshots, take), dir)

  expect((await files.rewind(session, "item-u2", new Set())).kind).toBe("done")
  expect(await files.rewind(session, "item-u1", new Set())).toMatchObject({ kind: "changed", edited: ["a.txt"] })
  expect(readFileSync(join(dir, "a.txt"), "utf8")).toBe("mine\n")
})

test("files the agent wrote where no snapshot looks are named before and after", async () => {
  const { dir, snapshots, take, prompt } = await project("unsnapped", { "a.txt": "a0\n", ".gitignore": ".env\n" })
  mkdirSync(join(dir, "lib"))
  writeFileSync(join(dir, "lib", "x.txt"), "x0\n")
  git(join(dir, "lib"), "init", "-q")
  git(join(dir, "lib"), "add", "-A")
  git(join(dir, "lib"), "commit", "-qm", "first")
  const writes: Write[] = ["a.txt", ".env", "lib/x.txt"].map((path) => ({ path, kind: "update" }))
  await prompt("u1", () => writes.forEach(({ path }) => writeFileSync(join(dir, path), "agent\n")), writes)
  const session = sessionOf("u1")
  const files = createFileRewind(captureOf(snapshots, take), dir)

  const dry = await (await livePreview(captureOf(snapshots, take), dir)(session, 0))?.dryRun?.(0)
  expect(dry).toEqual({ paths: ["a.txt"], deletes: [], edited: [], unsure: [], stays: [".env", "lib/x.txt"] })
  expect(await files.rewind(session, "item-u1", new Set())).toEqual({
    kind: "done",
    paths: ["a.txt"],
    kept: [".env", "lib/x.txt"],
  })
})

test("/redo works after a quit, until the conversation goes on", async () => {
  const { dir, snapshots, take, prompt } = await project("quit", { "a.txt": "a0\n" })
  await prompt("u1", () => writeFileSync(join(dir, "a.txt"), "a1\n"))
  await prompt("u2", () => writeFileSync(join(dir, "new.txt"), "new\n"))
  const before = createFileRewind(captureOf(snapshots, take), dir)
  expect((await before.rewind(sessionOf("u1", "u2"), "item-u1", new Set())).kind).toBe("done")
  await before.stop()

  const files = createFileRewind(captureOf(snapshots, take), dir)
  expect(await files.adopt(sessionOf("u1", "u2", "u3"))).toBeNull()
  // A long conversation is read back in parts, the newest first.
  expect(await files.adopt(sessionOf("u2"))).toBe("earlier")
  const session = sessionOf("u1", "u2")
  expect(await files.adopt(session)).toMatchObject({ userId: "item-u1", prompts: 2, keptFiles: false })
  expect(await files.redo(session)).toMatchObject({ kind: "done", paths: ["a.txt", "new.txt"], kept: [] })
  expect(readFileSync(join(dir, "a.txt"), "utf8")).toBe("a1\n")
  expect(readFileSync(join(dir, "new.txt"), "utf8")).toBe("new\n")
  expect(readdirSync(join(snapshots.store, "rewinds"))).toEqual([])
})

test("a rewind that was cut off is found at the next start and can be put back", async () => {
  const { dir, snapshots, take, prompt } = await project("killed", { "a.txt": "a0\n", "b.txt": "b0\n" })
  await prompt("u1", () => {
    writeFileSync(join(dir, "a.txt"), "a1\n")
    writeFileSync(join(dir, "b.txt"), "b1\n")
    writeFileSync(join(dir, "c.txt"), "c1\n")
  })
  // The process goes away before the rewind ends: its last snapshot never comes back.
  const ended = Promise.withResolvers<void>()
  let calls = 0
  const dying = captureOf(snapshots, () => {
    if (calls++ === 0) return take()
    ended.resolve()
    return new Promise(() => {})
  })
  void createFileRewind(dying, dir).rewind(sessionOf("u1"), "item-u1", new Set())
  await ended.promise
  // As if it had not come to b.txt, and the user changed c.txt since.
  expect(readFileSync(join(dir, "a.txt"), "utf8")).toBe("a0\n")
  writeFileSync(join(dir, "b.txt"), "b1\n")
  writeFileSync(join(dir, "c.txt"), "mine\n")

  const files = createFileRewind(captureOf(snapshots, take), dir)
  expect(await files.adopt(sessionOf("u1"))).toBeNull()
  const [found] = await files.unfinished()
  expect(found).toMatchObject({ what: "rewind", paths: ["a.txt", "b.txt", "c.txt"] })
  expect(await files.settleUnfinished(found?.id ?? "", "put back")).toEqual({
    kind: "done",
    paths: ["a.txt"],
    kept: ["c.txt"],
  })
  expect(readFileSync(join(dir, "a.txt"), "utf8")).toBe("a1\n")
  expect(readFileSync(join(dir, "c.txt"), "utf8")).toBe("mine\n")
  expect(await files.unfinished()).toEqual([])
})
