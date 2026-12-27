import { afterAll, expect, setDefaultTimeout, test } from "bun:test"
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs"
import { homedir, tmpdir } from "node:os"
import { join } from "node:path"
import type { AgentEvent } from "../agent/events.ts"
import type { FileChange } from "../agent/tools.ts"
import { createCapture } from "../rewind/live-rewind.ts"
import { livePreview, promptsOf } from "../rewind/preview.ts"
import { createFileRewind } from "../rewind/rewind-files.ts"
import { leaving, type Moved } from "../session/moved.ts"
import { createSession } from "../session/session.ts"
import { createPutBack, type Losing } from "./put-back.ts"
import { createTurnReader, type TurnChanges } from "./turns.ts"

// Each step is a few git calls, which take their time while the other tests run.
setDefaultTimeout(30_000)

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
  const open = async (prompts: string[] = [], moved?: Moved) => {
    const session = createSession()
    if (moved) session.moveIn(moved)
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
      [...(state.moved ?? []), ...state.items].find((id) => {
        const found = state.byId[id]
        return found?.kind === "user" && (found.uuid ?? found.was) === uuid
      }) ?? `older-${uuid}`
    const actions = createPutBack(capture, dir)
    const back = {
      put: (prompt: string, paths: string[], agreed?: Losing) => actions.putBack(state, [item(prompt)], paths, agreed),
      bring: (file: string, agreed?: Losing) => actions.bringBack(state, file, agreed),
    }
    return { session, capture, state, item, start, call, end, turn, reader, of, back, unfollow }
  }
  return { path, dir, open, text: (file: string) => readFileSync(path(file), "utf8") }
}

const rows = (changes: TurnChanges) =>
  changes.files.map(({ path, from, status, plus, minus, what, by }) =>
    [path, from, status, plus, minus, what, by].filter((value) => value !== null),
  )

const losing = (file: string): Losing => ({ edited: [], unsure: [file], later: 0 })

const LINES = "1\n2\n3\n4\n5\n6\n"

test("a file a subagent's command wrote after the turn is in it as unsure, and x asks before it puts it back", async () => {
  const { path, open, text } = project("command", { "a.txt": "a\n", "b.txt": "b\n" })
  const session = await open()
  const child = createSession({ idPrefix: "c1-" })
  session.capture.helper(session.session, child, () => "u1")
  await session.turn("u1", () => writeFileSync(path("a.txt"), "a1\n"))
  const shell = { parent: null, name: "s", kind: "shell", title: "s", mcp: null, quiet: false } as const
  child.event({ type: "tool.start", id: "s1", ...shell, at: Date.now() })
  writeFileSync(path("b.txt"), "made\n")
  await session.capture.settle()
  expect(rows(await session.of(0))).toEqual([
    ["a.txt", "changed", 1, 1, "text", "unsure"],
    ["b.txt", "changed", 1, 1, "text", "unsure"],
  ])
  expect(await session.back.put("u1", ["b.txt"])).toEqual({ kind: "asks", edited: [], unsure: ["b.txt"], later: 0 })
  const agreed = { edited: [], unsure: ["b.txt"], later: 0 }
  expect(await session.back.put("u1", ["b.txt"], agreed)).toMatchObject({ kind: "done", paths: ["b.txt"] })
  expect([text("a.txt"), text("b.txt")]).toEqual(["a1\n", "b\n"])
  expect(await session.back.bring("b.txt")).toMatchObject({ kind: "done" })
  expect(text("b.txt")).toBe("made\n")
})

test("while a subagent's command runs, a file put back can come back, and a rewind is no work of the command", async () => {
  const { path, open, text } = project("meanwhile", { "a.txt": "a\n", "b.txt": "b\n", "c.txt": "c\n" })
  const { session, capture, state, item, turn, of, back } = await open()
  const child = createSession({ idPrefix: "c1-" })
  capture.helper(session, child, () => "u1")
  await turn("u1", () => writeFileSync(path("a.txt"), "a1\n"))
  await turn("u2", () => writeFileSync(path("c.txt"), "c2\n"))
  const shell = { parent: null, name: "s", kind: "shell", title: "s", mcp: null, quiet: false } as const
  child.event({ type: "tool.start", id: "s1", ...shell, at: Date.now() })
  writeFileSync(path("b.txt"), "made\n")
  const backAndForth = async (file: string, was: string) => {
    const left = text(file)
    expect(await back.put("u1", [file], losing(file))).toMatchObject({ kind: "done" })
    expect(text(file)).toBe(was)
    expect((await of(0)).files.find((one) => one.path === file)?.putBack).toBe(true)
    expect(await back.bring(file)).toMatchObject({ kind: "done" })
    expect(text(file)).toBe(left)
  }
  await backAndForth("a.txt", "a\n")
  await backAndForth("b.txt", "b\n")

  const files = createFileRewind(capture, path(""))
  expect(await files.rewind(state, item("u2"), new Set())).toMatchObject({ kind: "done", paths: ["c.txt"] })
  expect((await of(0)).files.map((file) => file.path)).toEqual(["a.txt", "b.txt"])
  // Put back and brought back, it is still not the agent's for certain.
  expect(await files.rewind(state, item("u1"), new Set())).toMatchObject({ kind: "done", kept: ["b.txt"] })
  expect(text("b.txt")).toBe("made\n")
  expect(await files.redo(state)).toMatchObject({ kind: "done", kept: [] })
  expect([text("a.txt"), text("b.txt"), text("c.txt")]).toEqual(["a1\n", "made\n", "c2\n"])

  // The command writes it once more after it was put back, so x puts it back again.
  expect(await back.put("u1", ["b.txt"], losing("b.txt"))).toMatchObject({ kind: "done" })
  await Bun.sleep(20)
  writeFileSync(path("b.txt"), "again\n")
  expect((await of(0)).files.find((one) => one.path === "b.txt")?.putBack).toBe(false)
})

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

test("the turns from before the chat moved to another provider stay, but a rewind does not reach them", async () => {
  const { path, open, text } = project("moved", { "a.txt": "a\n", "b.txt": "b\n" })
  const old = await open()
  await old.turn("u1", () => writeFileSync(path("a.txt"), "a1\n"))
  const { moved } = leaving(old.state, "One")
  const here = await open([], moved)
  // Nothing was sent here yet.
  expect(rows(await here.of(0)).map((row) => row[0])).toEqual(["a.txt"])
  await here.turn("u2", () => writeFileSync(path("b.txt"), "b2\n"))
  expect(promptsOf(here.state).map((prompt) => prompt.uuid)).toEqual(["u2"])

  // Opened again, the older part is only text.
  const asText = Object.values(moved.byId).map((item) => {
    if (item.kind !== "user") return item
    const { was: _, ...message } = item
    return message
  })
  const again = await open(["u2"], { ids: moved.ids, byId: Object.fromEntries(asText.map((item) => [item.id, item])) })
  for (const session of [here, again]) {
    // oxlint-disable-next-line no-await-in-loop -- they share the files
    const all = await session.reader.turns(session.state)
    expect(all.map((turn) => turn.prompts)).toEqual([[session.item("u1")], [session.item("u2")]])
    // oxlint-disable-next-line no-await-in-loop
    expect(rows(await session.reader.ofSession(all)).map((row) => row[0])).toEqual(["a.txt", "b.txt"])
    // oxlint-disable-next-line no-await-in-loop
    expect(await session.back.put("u1", ["a.txt"], losing("a.txt"))).toMatchObject({ kind: "done" })
    expect([text("a.txt"), text("b.txt")]).toEqual(["a\n", "b2\n"])
    // oxlint-disable-next-line no-await-in-loop
    expect(await session.back.bring("a.txt")).toMatchObject({ kind: "done" })
    expect(text("a.txt")).toBe("a1\n")
  }
})

test("a changed, a new, a renamed and a deleted file go back to before their turn", async () => {
  const { path, open, text } = project("back", { "a.txt": "a\n", "old.txt": LINES, "gone.txt": "g\n" })
  const { turn, of, back } = await open()
  await turn("u1", () => {
    writeFileSync(path("a.txt"), "a1\n")
    writeFileSync(path("made.txt"), "m\n")
    renameSync(path("old.txt"), path("new.txt"))
    rmSync(path("gone.txt"))
  })
  const [a, gone, made, renamed] = (await of(0)).files
  for (const file of [a, gone, made, renamed]) {
    const paths = file ? [file.path, ...(file.from === null ? [] : [file.from])] : []
    // A command may not be the only one that wrote them, so each is asked about. A deleted one holds nothing to lose.
    const unsure = file && file.status !== "deleted" ? [file.path] : []
    if (unsure.length > 0)
      // oxlint-disable-next-line no-await-in-loop -- one after another, as in the window
      expect(await back.put("u1", paths)).toMatchObject({ kind: "asks", edited: [], unsure })
    // oxlint-disable-next-line no-await-in-loop
    const done = await back.put("u1", paths, { edited: [], unsure, later: 0 })
    expect(done).toMatchObject({ kind: "done", undoable: true })
  }
  expect([text("a.txt"), text("old.txt"), text("gone.txt")]).toEqual(["a\n", LINES, "g\n"])
  expect([existsSync(path("made.txt")), existsSync(path("new.txt"))]).toEqual([false, false])
  expect((await of(0)).files.map((file) => [file.path, file.putBack])).toEqual([
    ["a.txt", true],
    ["gone.txt", true],
    ["made.txt", true],
    ["new.txt", true],
  ])
})

test("a rewind takes a file put back, or brought back, for no work of the user's", async () => {
  const { dir, path, open, text } = project("rewound", { "a.txt": "a\n", "old.txt": LINES })
  const { turn, of, back, state, item, capture } = await open()
  await turn("u1", () => {
    writeFileSync(path("a.txt"), "a1\n")
    renameSync(path("old.txt"), path("new.txt"))
  })
  const agreed = { edited: [], unsure: ["a.txt", "new.txt"], later: 0 }
  expect((await back.put("u1", ["a.txt"], agreed)).kind).toBe("done")
  expect((await back.put("u1", ["new.txt", "old.txt"], agreed)).kind).toBe("done")
  expect((await back.bring("new.txt")).kind).toBe("done")
  expect([text("a.txt"), text("new.txt"), existsSync(path("old.txt"))]).toEqual(["a\n", LINES, false])
  expect((await of(0)).files.map((file) => file.putBack)).toEqual([true, false])

  expect((await livePreview(capture, dir)(state, 0))?.conflicts).toEqual([])
  expect((await createFileRewind(capture, dir).rewind(state, item("u1"), new Set())).kind).toBe("done")
  expect([text("a.txt"), text("old.txt"), existsSync(path("new.txt"))]).toEqual(["a\n", LINES, false])
})

test("what others did to a file, and what later turns did, stop it until the user agrees", async () => {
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
  expect(await back.put("u1", ["a.txt"], { edited: [], unsure: [], later: 5 })).toMatchObject(edited)
  expect([text("a.txt"), text("b.txt"), text("c.txt")]).toEqual(["mine\n", "b2\n", "mine too\n"])
  await start("u3")
  expect(await back.put("u2", ["b.txt"])).toMatchObject({ kind: "failed", reason: "wait until the turn ends" })
})

test("the user's own text comes back too, also in a session opened again", async () => {
  const { path, open, text } = project("own", { "a.txt": "a\n" })
  const { turn, back } = await open()
  await turn("u1", () => writeFileSync(path("a.txt"), "a1\n"))
  writeFileSync(path("a.txt"), "mine\n")
  expect((await back.put("u1", ["a.txt"], { edited: ["a.txt"], unsure: [], later: 0 })).kind).toBe("done")
  expect(text("a.txt")).toBe("a\n")
  // Once more changes nothing, and leaves the way back as it was.
  expect((await back.put("u1", ["a.txt"])).kind).toBe("kept")

  const again = await open(["u1"])
  writeFileSync(path("a.txt"), "a\nmore\n")
  expect(await again.back.bring("a.txt")).toMatchObject({ kind: "asks", edited: ["a.txt"] })
  expect(text("a.txt")).toBe("a\nmore\n")
  writeFileSync(path("a.txt"), "a\n")
  expect((await again.back.bring("a.txt")).kind).toBe("done")
  expect(text("a.txt")).toBe("mine\n")
})

test("Claude Code's own plan file is no file of the turn", async () => {
  const { dir, open } = project("plan", { "a.txt": "a\n" })
  const plans = join(process.env["CLAUDE_CONFIG_DIR"] || join(homedir(), ".claude"), "plans")
  const { turn, of, capture, state } = await open()
  await turn("u1", () => [
    { path: join(plans, "quiet-fox.md"), change: "create", movedTo: null, patch: null, after: "# Plan\n" },
  ])
  expect(await of(0)).toEqual({ files: [], notHeld: [] })
  expect((await livePreview(capture, dir)(state, 0))?.outside).toEqual([])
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

test("the row that ends a turn leaves out the files only someone else changed", async () => {
  const { path, open } = project("row", { "a.txt": "a\n", "hand.txt": "h\n" })
  const { start, call, end, capture, reader, state, of } = await open()
  await start("u1")
  call(() => {})
  await Bun.sleep(2100)
  writeFileSync(path("hand.txt"), "mine\n")
  call(() => {
    writeFileSync(path("a.txt"), "a1\n")
    return [{ path: path("a.txt"), change: "update", movedTo: null, patch: null, before: "a\n", after: "a1\n" }]
  })
  // The last command ran well after the edit by hand.
  const old = new Date(Date.now() - 1050)
  utimesSync(path("hand.txt"), old, old)
  end()
  await capture.settle()
  const [turn] = await reader.turns(state)
  expect((await of(0)).files.map((file) => [file.path, file.by])).toEqual([
    ["a.txt", null],
    ["hand.txt", "yours"],
  ])
  expect(turn && (await reader.summary(turn))).toEqual({ files: 1, plus: 1, minus: 1 })
})
