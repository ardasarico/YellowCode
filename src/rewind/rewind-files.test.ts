import { afterAll, expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createSession } from "../session/session.ts"
import type { Session, UserMessage } from "../session/types.ts"
import type { Capture } from "./live-rewind.ts"
import { livePreview } from "./preview.ts"
import { createFileRewind } from "./rewind-files.ts"
import { openSnapshots, type Snapshots } from "./snapshots.ts"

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
  const prompt = async (uuid: string, edit: () => void) => {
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
      writes: [],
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

const captureOf = (snapshots: Snapshots, snapshot: Capture["snapshot"]): Capture => ({
  snapshots: Promise.resolve(snapshots),
  offReason: () => null,
  before: async () => {},
  drop: () => {},
  follow: () => () => {},
  settle: async () => {},
  stop: async () => {},
  snapshot,
  release: () => {},
  asked: async () => {},
  adopt: () => {},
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

  expect(await files.rewind(session, "a", new Set())).toMatchObject({ kind: "changed", conflicts: ["p.txt"] })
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
  expect(await files.rewind(session, "a", new Set())).toMatchObject({ kind: "changed", conflicts: ["b.txt"] })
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

  expect(await files.redo(session)).toMatchObject({ kind: "done", paths: ["p.txt"], kept: ["q.txt"] })
  expect(readFileSync(join(dir, "p.txt"), "utf8")).toBe("p1\n")
  expect(readFileSync(join(dir, "q.txt"), "utf8")).toBe("mine\n")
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
