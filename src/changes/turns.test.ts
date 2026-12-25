import { afterAll, expect, test } from "bun:test"
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { AgentEvent } from "../agent/events.ts"
import type { FileChange } from "../agent/tools.ts"
import { createCapture } from "../rewind/live-rewind.ts"
import { livePreview } from "../rewind/preview.ts"
import { createFileRewind } from "../rewind/rewind-files.ts"
import { createSession } from "../session/session.ts"
import { createPutBack, type Losing } from "./put-back.ts"
import { createTurnReader, type TurnChanges } from "./turns.ts"

const temp = realpathSync(mkdtempSync(join(tmpdir(), "yellowcode-changes-")))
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

// The files a call says it wrote; none for a command's.
type Work = () => FileChange[] | void

// A folder with no git, and sessions in it whose turns the real capture records.
function project(name: string, files: Record<string, string>) {
  const dir = join(temp, name)
  mkdirSync(dir)
  const path = (file: string) => join(dir, file)
  for (const [file, text] of Object.entries(files)) writeFileSync(path(file), text)

  // With prompts, the conversation is opened again: it is the same, and the process that recorded it is gone.
  const open = async (prompts: string[] = []) => {
    const session = createSession()
    const { state } = session
    const send = (
      event: { [T in AgentEvent["type"]]: Omit<Extract<AgentEvent, { type: T }>, "at"> }[AgentEvent["type"]],
    ) => session.event({ ...event, at: Date.now() })
    const begin = (id: string) => {
      send({ type: "user", prompt: id, text: id, images: [], to: null, history: false, cutPoint: true })
      send({ type: "turn.open", prompts: [id], endedTasks: [] })
    }
    const end = () => {
      const counts = { durationMs: 0, inputTokens: 0, outputTokens: 0, tokens: 0, sessionCostUsd: null }
      send({ type: "turn.end", error: null, interrupted: false, local: false, prompts: [], ...counts })
    }
    for (const id of prompts) {
      begin(id)
      end()
    }
    const capture = createCapture(dir)
    const snapshots = await capture.snapshots
    if (!snapshots) throw new Error("snapshots off")
    const unfollow = capture.follow(session)
    const start = async (id: string) => {
      await capture.before(id, null, session)
      begin(id)
    }
    let calls = 0
    const call = (work: Work) => {
      const id = `c${calls++}`
      send({ type: "tool.start", id, parent: null, name: "t", kind: "shell", title: "t", mcp: null, quiet: false })
      const written = work() ?? []
      const shown = { patch: null, created: false, content: null, unchanged: false, exitCode: null, count: null }
      const rest = { outcome: null, background: false, task: null, files: written }
      send({ type: "tool.end", id, status: "done", result: "", images: [], ...shown, ...rest })
    }
    const turn = async (id: string, work: Work) => {
      await start(id)
      call(work)
      end()
      await capture.settle()
    }
    const reader = createTurnReader(snapshots, capture)
    const of = async (index: number) => {
      const all = await reader.turns(state)
      const one = all[index]
      if (!one) throw new Error("no such turn")
      return reader.ofTurn(all, one)
    }
    const item = (uuid: string) =>
      state.items.find((id) => {
        const found = state.byId[id]
        return found?.kind === "user" && found.uuid === uuid
      }) ?? ""
    const actions = createPutBack(capture, dir)
    const back = {
      put: (prompt: string, paths: string[], agreed?: Losing) => actions.putBack(state, [item(prompt)], paths, agreed),
      bring: (file: string, agreed?: Losing) => actions.bringBack(state, file, agreed),
    }
    return { capture, state, item, start, call, end, turn, reader, of, back, unfollow }
  }
  return { path, dir, open, text: (file: string) => readFileSync(path(file), "utf8") }
}

const rows = (changes: TurnChanges) =>
  changes.files.map(({ path, from, status, plus, minus, what, by }) =>
    [path, from, status, plus, minus, what, by].filter((value) => value !== null),
  )

const LINES = "1\n2\n3\n4\n5\n6\n"

test("a turn has what it changed, the session what is left of it, and the user's edits are told apart", async () => {
  const { path, open } = project("views", { "a.txt": "a\n", "gone.txt": "g\n", "old.txt": LINES, "b.txt": "b\n" })
  const { turn, reader, of, state } = await open()
  await turn("u1", () => {
    writeFileSync(path("a.txt"), "a1\n")
    rmSync(path("gone.txt"))
    renameSync(path("old.txt"), path("new.txt"))
    writeFileSync(path("new.txt"), `${LINES}7\n`)
    writeFileSync(path("pic.bin"), "a\0b")
    writeFileSync(path("made.txt"), "m\n")
  })
  writeFileSync(path("a.txt"), "a1\nmine\n")
  writeFileSync(path("b.txt"), "mine\n")
  await turn("u2", () => {
    writeFileSync(path("a.txt"), "a2\nmine\n")
    rmSync(path("made.txt"))
  })

  const first = await of(0)
  const command = "unsure"
  expect(rows(first)).toEqual([
    ["a.txt", "changed", 1, 1, "text", command],
    ["gone.txt", "deleted", 0, 1, "text"],
    ["made.txt", "added", 1, 0, "text", command],
    ["new.txt", "old.txt", "changed", 1, 0, "text", command],
    ["pic.bin", "added", "binary", command],
  ])
  expect(rows(await of(1))).toEqual([
    ["a.txt", "changed", 1, 1, "text", command],
    ["made.txt", "deleted", 0, 1, "text"],
  ])
  const all = await reader.turns(state)
  const session = await reader.ofSession(all)
  expect(rows(session).map((row) => row[0])).toEqual(["a.txt", "gone.txt", "new.txt", "pic.bin"])
  expect(session.files[0]).toMatchObject({ plus: 2, minus: 1, by: "yours" })
  expect(all[0] && (await reader.summary(all[0]))).toEqual({ files: 5, plus: 3, minus: 2 })

  const renamed = first.files.find((file) => file.path === "new.txt")
  expect(renamed && (await reader.diff(renamed))?.hunks).toEqual([
    { oldStart: 4, oldLines: 3, newStart: 4, newLines: 4, lines: [" 4", " 5", " 6", "+7"] },
  ])
})

test("a turn that runs is measured up to now, and one of a session opened again still has its files", async () => {
  const { path, open } = project("running", { "a.txt": "a\n" })
  const first = await open()
  await first.turn("u1", () => writeFileSync(path("a.txt"), "a1\n"))
  await first.start("u2")
  first.call(() => writeFileSync(path("b.txt"), "b\n"))
  const running = await first.reader.turns(first.state)
  expect(running.map((turn) => [turn.running, turn.tracked])).toEqual([
    [false, true],
    [true, true],
  ])
  expect(rows(await first.of(1)).map((row) => row[0])).toEqual(["b.txt"])
  first.end()
  await first.capture.settle()
  first.unfollow()
  await first.capture.stop()

  const again = await open(["u1", "u2"])
  expect(rows(await again.of(0)).map((row) => row[0])).toEqual(["a.txt"])
  expect(rows(await again.of(1)).map((row) => row[0])).toEqual(["b.txt"])
  const unknown = await open(["u0"])
  expect((await unknown.reader.turns(unknown.state)).map((turn) => turn.tracked)).toEqual([false])
})

test("a file goes back to before its turn and comes back again, and a rewind takes neither for the user's work", async () => {
  const { dir, path, open, text } = project("back", { "a.txt": "a\n", "old.txt": LINES, "gone.txt": "g\n" })
  const { turn, of, back, state, item, capture } = await open()
  await turn("u1", () => {
    writeFileSync(path("a.txt"), "a1\n")
    writeFileSync(path("made.txt"), "m\n")
    renameSync(path("old.txt"), path("new.txt"))
    rmSync(path("gone.txt"))
  })
  await turn("u2", () => writeFileSync(path("other.txt"), "o\n"))

  expect(await back.put("u1", ["a.txt"])).toMatchObject({ kind: "done", paths: ["a.txt"], undoable: true })
  expect(await back.put("u1", ["made.txt"])).toMatchObject({ kind: "done", paths: ["made.txt"] })
  expect((await back.put("u1", ["new.txt", "old.txt"])).kind).toBe("done")
  expect((await back.put("u1", ["gone.txt"])).kind).toBe("done")
  expect([text("a.txt"), text("old.txt"), text("gone.txt"), text("other.txt")]).toEqual(["a\n", LINES, "g\n", "o\n"])
  expect([existsSync(path("made.txt")), existsSync(path("new.txt"))]).toEqual([false, false])
  expect((await of(0)).files.map((file) => [file.path, file.putBack])).toEqual([
    ["a.txt", true],
    ["gone.txt", true],
    ["made.txt", true],
    ["new.txt", true],
  ])

  expect(await back.bring("a.txt")).toMatchObject({ kind: "done", undoable: true })
  expect((await back.bring("new.txt")).kind).toBe("done")
  expect([text("a.txt"), text("new.txt"), existsSync(path("old.txt"))]).toEqual(["a1\n", LINES, false])
  expect((await of(0)).files.find((file) => file.path === "a.txt")?.putBack).toBe(false)

  const shown = await livePreview(capture, dir)(state, 1)
  expect(shown?.conflicts).toEqual([])
  expect((await shown?.dryRun?.(0))?.edited).toEqual([])
  expect((await createFileRewind(capture, dir).rewind(state, item("u1"), new Set())).kind).toBe("done")
  expect([text("a.txt"), text("old.txt"), text("gone.txt")]).toEqual(["a\n", LINES, "g\n"])
  expect([existsSync(path("new.txt")), existsSync(path("other.txt"))]).toEqual([false, false])
})

test("the user's work in a file, and what later turns did to it, stop it until the user agrees", async () => {
  const { path, open, text } = project("asks", { "a.txt": "a\n", "b.txt": "b\n", "c.txt": "c\n" })
  const { turn, back, start } = await open()
  await turn("u1", () => {
    writeFileSync(path("a.txt"), "a1\n")
    writeFileSync(path("b.txt"), "b1\n")
    rmSync(path("c.txt"))
  })
  await turn("u2", () => writeFileSync(path("b.txt"), "b2\n"))
  writeFileSync(path("a.txt"), "mine\n")
  writeFileSync(path("c.txt"), "mine too\n")

  const edited = { kind: "asks", edited: ["a.txt"], later: 0 }
  expect(await back.put("u1", ["a.txt"])).toMatchObject(edited)
  expect(await back.put("u1", ["c.txt"])).toMatchObject({ kind: "asks", edited: ["c.txt"] })
  expect(await back.put("u1", ["b.txt"])).toMatchObject({ kind: "asks", edited: [], later: 1 })
  // Agreeing to one loss is not agreeing to the other.
  expect(await back.put("u1", ["a.txt"], { edited: [], later: 5 })).toMatchObject(edited)
  expect([text("a.txt"), text("b.txt"), text("c.txt")]).toEqual(["mine\n", "b2\n", "mine too\n"])

  expect((await back.put("u1", ["a.txt"], { edited: ["a.txt"], later: 0 })).kind).toBe("done")
  expect(text("a.txt")).toBe("a\n")
  // The user's own text comes back too, also in a session opened again.
  const again = await open(["u1", "u2"])
  expect((await again.back.bring("a.txt")).kind).toBe("done")
  expect(text("a.txt")).toBe("mine\n")

  expect((await again.back.put("u2", ["b.txt"])).kind).toBe("done")
  writeFileSync(path("b.txt"), "b1\nmore\n")
  expect(await again.back.bring("b.txt")).toMatchObject({ kind: "asks", edited: ["b.txt"] })
  expect(text("b.txt")).toBe("b1\nmore\n")

  await start("u3")
  expect(await back.put("u2", ["b.txt"])).toMatchObject({
    kind: "failed",
    reason: "wait until the turn ends",
  })
})

test("a file outside the project is shown and put back only while it is what the turn left", async () => {
  const { path, open } = project("outside", { "a.txt": "a\n" })
  const file = join(temp, "outside.conf")
  writeFileSync(file, "one\n")
  const { turn, capture, start, call, end, of, back, reader } = await open()
  await turn("u1", () => writeFileSync(path("a.txt"), "a1\n"))
  await start("u2")
  // The capture reads it as the call is allowed.
  await capture.asked("c1", [file])
  call(() => {
    writeFileSync(file, "two\n")
    return [{ path: file, change: "update", movedTo: null, patch: null, before: "one\n", after: "two\n" }]
  })
  end()
  await capture.settle()

  const [shown] = (await of(1)).files
  expect(shown).toMatchObject({ path: file, status: "changed", plus: null })
  expect(shown && (await reader.diff(shown))?.hunks[0]?.lines).toEqual(["-one", "+two"])
  expect((await back.put("u2", [file])).kind).toBe("done")
  expect(readFileSync(file, "utf8")).toBe("one\n")
  expect((await back.bring(file)).kind).toBe("done")
  expect(readFileSync(file, "utf8")).toBe("two\n")
  writeFileSync(file, "mine\n")
  expect(await back.put("u2", [file])).toEqual({ kind: "kept", reason: "it changed since" })
  expect(shown && (await reader.diff(shown))).toBeNull()
  expect(readFileSync(file, "utf8")).toBe("mine\n")
})
