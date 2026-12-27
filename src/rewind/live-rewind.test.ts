import { afterAll, expect, spyOn, test } from "bun:test"
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createStore } from "solid-js/store"
import { createSession, type SessionStore } from "../session/session.ts"
import type { Agent, Session, ToolCall } from "../session/types.ts"
import { appAsk } from "../agent/ask.ts"
import type { AgentEvent } from "../agent/events.ts"
import type { FileChange, ToolKind } from "../agent/tools.ts"
import { createCapture, readManifest } from "./live-rewind.ts"
import { refsUnder } from "./outside.ts"
import { livePreview } from "./preview.ts"
import { pruneStore } from "./prune.ts"
import { createFileRewind } from "./rewind-files.ts"

const temp = realpathSync(mkdtempSync(join(tmpdir(), "yellowcode-live-")))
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

const tool = (id: string, name: string, input: unknown, extra: Partial<ToolCall> = {}): ToolCall => ({
  kind: "tool",
  id,
  name,
  toolKind: "other",
  title: name,
  server: null,
  inputText: "",
  input,
  summary: "",
  detail: null,
  background: false,
  status: "done",
  result: "",
  children: [],
  patch: null,
  createdFile: false,
  content: null,
  images: [],
  unchanged: false,
  count: null,
  files: [],
  questions: null,
  outcome: null,
  agent: null,
  taskId: null,
  ...extra,
})

const running: Agent = {
  name: "",
  task: "",
  prompt: "",
  type: "",
  model: "",
  tokens: 0,
  state: "running",
  toolUses: 0,
  durationMs: 0,
  report: "",
  error: null,
  activity: "",
  stoppedByUser: false,
}

// A project whose session's prompt A started a background agent that wrote b.txt after A's turn ended. The test
// writes the chat itself.
async function agentWroteAfterTurn(name: string) {
  const dir = join(temp, name)
  mkdirSync(dir)
  writeFileSync(join(dir, "a.txt"), "a\n")
  git(dir, "init", "-q", "-b", "main")
  git(dir, "add", "-A")
  git(dir, "commit", "-qm", "first")

  const real = createSession()
  const [state, setState] = createStore<Session>({ ...real.state })
  const session: SessionStore = { ...real, state }
  const capture = createCapture(dir)
  const snapshots = await capture.snapshots
  if (!snapshots) throw new Error("snapshots off")
  const unfollow = capture.follow(session)

  await capture.before("A", null, session)
  const agent = tool("agent", "Agent", {}, { status: "running", agent: running })
  setState("byId", { u: { kind: "user", id: "u", text: "", images: [], to: null, queue: null, uuid: "A" }, agent })
  setState("items", ["u", "agent"])
  setState("turn", "user")
  setState("turn", null)

  writeFileSync(join(dir, "b.txt"), "b\n")
  const file = join(dir, "b.txt")
  const written = { path: file, change: "create" as const, movedTo: null, patch: null, after: "b\n" }
  setState(
    "byId",
    "w",
    tool("w", "Write", { file_path: file, content: "b\n" }, { toolKind: "write", createdFile: true, files: [written] }),
  )
  setState("byId", "agent", { ...agent, children: ["w"] })
  return { capture, snapshots, session, unfollow }
}

test("an agent segment keeps its snapshot when the prompt whose take closed it is dropped", async () => {
  const { capture, snapshots, session } = await agentWroteAfterTurn("project")

  // Prompt B's before closes the agent's segment, then B is dropped.
  await capture.before("B", null, session)
  capture.drop("B")
  await capture.settle()
  // A drop goes through the store's queue, which this call waits for.
  await Bun.sleep(10)
  await snapshots.ignored([])

  const segments = readManifest(snapshots.store, "A")?.segments
  expect(segments?.map((segment) => segment.kind)).toEqual(["turn", "agent"])
  const after = segments?.[1]?.after?.id
  expect(after).toBeString()
  expect(await refsUnder(snapshots.store, `refs/yc/${after}`)).toEqual([`refs/yc/${after}`])
})

test("a session no longer followed still closes its agent's segment", async () => {
  const { capture, snapshots, unfollow } = await agentWroteAfterTurn("left")

  unfollow()
  await capture.settle()

  expect(readManifest(snapshots.store, "A")?.segments.map((segment) => segment.kind)).toEqual(["turn", "agent"])
})

// A turn of a real session: each step runs between the events of its prompt.
async function turn(name: string, files: Record<string, string>) {
  const dir = join(temp, name)
  mkdirSync(dir)
  for (const [path, content] of Object.entries(files)) writeFileSync(join(dir, path), content)
  git(dir, "init", "-q", "-b", "main")
  const session = createSession()
  const capture = createCapture(dir)
  const snapshots = await capture.snapshots
  if (!snapshots) throw new Error("snapshots off")
  capture.follow(session)
  const send = (
    event: { [T in AgentEvent["type"]]: Omit<Extract<AgentEvent, { type: T }>, "at"> }[AgentEvent["type"]],
  ) => session.event({ ...event, at: Date.now() })
  await capture.before("A", null, session)
  send({ type: "user", prompt: "A", text: "do it", images: [], to: null, history: false, cutPoint: true })
  send({ type: "turn.open", prompts: ["A"], endedTasks: [] })
  let calls = 0
  const start = (kind: ToolKind) => {
    const id = `c${calls++}`
    send({ type: "tool.start", id, parent: null, name: kind, kind, title: kind, mcp: null, quiet: false })
    return id
  }
  const finish = (id: string, written: FileChange[]) =>
    send({
      type: "tool.end",
      id,
      status: "done",
      result: "",
      images: [],
      patch: null,
      created: false,
      content: null,
      unchanged: false,
      exitCode: null,
      count: null,
      outcome: null,
      background: false,
      task: null,
      files: written,
    })
  const call = (kind: ToolKind, work: () => FileChange[]) => {
    const id = start(kind)
    finish(id, work())
  }
  const end = async () => {
    const counts = { durationMs: 0, inputTokens: 0, outputTokens: 0, tokens: 0, sessionCostUsd: null }
    send({ type: "turn.end", error: null, interrupted: false, local: false, prompts: [], ...counts })
    await capture.settle()
    const userId = session.state.items[0] ?? ""
    return { segment: readManifest(snapshots.store, "A")?.segments[0], userId }
  }
  return { dir, session, capture, send, start, finish, call, end }
}

const update = (path: string, after: string | null, before?: string): FileChange => ({
  path,
  change: "update",
  movedTo: null,
  patch: null,
  after,
  ...(before === undefined ? {} : { before }),
})

test("files changed by hand during a turn stop the rewind; the agent's own do not", async () => {
  const names = ["agent.txt", "both.txt", "hand.txt", "patched.txt", "shell.txt"]
  const { dir, session, capture, call, end } = await turn(
    "hands",
    Object.fromEntries(names.map((name) => [name, "0\n"])),
  )
  const write = (name: string, text: string) => writeFileSync(join(dir, name), text)
  // An agent that reports only its patch edits a file the user changed first in the turn.
  write("patched.txt", "0\nmine\n")
  await Bun.sleep(1100)
  call("edit", () => {
    write("patched.txt", "agent\nmine\n")
    const lines = ["-0", "+agent", " mine"]
    return [
      {
        ...update(join(dir, "patched.txt"), null),
        patch: [{ oldStart: 1, oldLines: 2, newStart: 1, newLines: 2, lines }],
      },
    ]
  })
  await Bun.sleep(1100)
  call("edit", () => {
    write("agent.txt", "agent\n")
    return [update(join(dir, "agent.txt"), null, "0\n")]
  })
  call("shell", () => {
    write("shell.txt", "shell\n")
    return []
  })
  // Well after the command.
  await Bun.sleep(1100)
  call("edit", () => {
    write("both.txt", "agent\n")
    return [update(join(dir, "both.txt"), "agent\n", "0\n")]
  })
  const later = new Date(Date.now() + 5000)
  write("hand.txt", "mine\n")
  write("new.txt", "mine\n")
  for (const name of ["hand.txt", "new.txt"]) utimesSync(join(dir, name), later, later)
  await Bun.sleep(1100)
  // The next call finds an edit the one before it did not leave.
  call("edit", () => {
    write("both.txt", "agent, mine and agent\n")
    return [update(join(dir, "both.txt"), null, "agent and mine\n")]
  })
  const { segment, userId } = await end()

  expect(segment?.yours?.toSorted()).toEqual(["both.txt", "hand.txt", "new.txt", "patched.txt"])
  expect(segment?.unsure).toEqual(["shell.txt"])
  const answer = await createFileRewind(capture, dir).rewind(session.state, userId, new Set())
  expect(answer).toMatchObject({ kind: "changed", unsure: ["shell.txt"], deletes: ["new.txt"] })
  expect(answer.kind === "changed" && answer.edited.toSorted()).toEqual([
    "both.txt",
    "hand.txt",
    "new.txt",
    "patched.txt",
  ])
  expect(readFileSync(join(dir, "hand.txt"), "utf8")).toBe("mine\n")
}, 15_000)

test("an edit by hand in a file a call already wrote, while it asks about the next, stops the rewind", async () => {
  const names = ["mine.txt", "agent.txt", "last.txt"]
  const { dir, session, capture, send, start, finish, end } = await turn(
    "asks",
    Object.fromEntries(names.map((name) => [name, "0\n"])),
  )
  const files = names.map((name) => update(join(dir, name), null))
  const id = start("edit")
  for (const { path } of files.slice(0, 2)) writeFileSync(path, "agent\n")
  send({ type: "tool.wrote", id, files: files.slice(0, 2) })
  await Bun.sleep(1100)
  writeFileSync(join(dir, "mine.txt"), "agent and mine\n")
  await Bun.sleep(1100)
  writeFileSync(join(dir, "last.txt"), "agent\n")
  finish(id, files)
  const { segment, userId } = await end()
  expect(segment?.yours).toEqual(["mine.txt"])
  expect(segment?.unsure).toEqual([])
  const answer = await createFileRewind(capture, dir).rewind(session.state, userId, new Set())
  expect(answer).toMatchObject({ kind: "changed", edited: ["mine.txt"] })
}, 15_000)

// Edit calls of an agent that tells the file it found and its patch, as Claude Code does.
const patched = (path: string, line: number, from: string, to: string, before: string): FileChange => ({
  ...update(path, null, before),
  patch: [{ oldStart: line, oldLines: 1, newStart: line, newLines: 1, lines: [`-${from}`, `+${to}`] }],
})

test("two windows that edit one file at once do not lose each other's work", async () => {
  const names = ["after.txt", "late.txt", "over.txt", "own.txt"]
  const { dir, session, capture, call, end } = await turn(
    "windows",
    Object.fromEntries(names.map((name) => [name, "1\n2\n3\n"])),
  )
  const path = (name: string) => join(dir, name)
  const edit = (name: string, other: () => void = () => {}) =>
    call("edit", () => {
      writeFileSync(path(name), "1 A\n2\n3\n")
      other()
      return [patched(path(name), 1, "1", "1 A", "1\n2\n3\n")]
    })
  // Before the end of the call is told, after it, and in place of what it wrote.
  edit("late.txt", () => writeFileSync(path("late.txt"), "1 A\n2\n3 B\n"))
  edit("over.txt", () => writeFileSync(path("over.txt"), "1\n2\n3 B\n"))
  edit("after.txt")
  writeFileSync(path("after.txt"), "1 A\n2\n3 B\n")
  // Two quick edits of the agent's own.
  edit("own.txt")
  call("edit", () => {
    writeFileSync(path("own.txt"), "1 A\n2\n3 A\n")
    return [patched(path("own.txt"), 3, "3", "3 A", "1 A\n2\n3\n")]
  })
  const { segment, userId } = await end()
  expect(segment?.yours?.toSorted()).toEqual(["after.txt", "late.txt", "over.txt"])
  expect(segment?.unsure).toEqual([])
  const answer = await createFileRewind(capture, dir).rewind(session.state, userId, new Set())
  expect(answer).toMatchObject({ kind: "changed" })
  expect(readFileSync(path("late.txt"), "utf8")).toBe("1 A\n2\n3 B\n")
}, 15_000)

test("an edit by hand long after a command is the user's, though the agent then wrote the file too", async () => {
  const { dir, send, start, finish, call, end } = await turn("between", { "a.txt": "1\n2\n" })
  const path = join(dir, "a.txt")
  call("shell", () => [])
  await Bun.sleep(1100)
  writeFileSync(path, "1\n2 mine\n")
  const id = start("edit")
  const names = { name: null, title: null, mcp: null, summary: "", detail: null, command: null }
  const rest = { background: false, questions: null, agent: null, message: null, todos: null }
  send({ type: "tool.called", id, kind: "edit", input: { file_path: path }, ...names, ...rest })
  writeFileSync(path, "1 A\n2 mine\n")
  finish(id, [{ ...patched(path, 1, "1", "1 A", ""), before: undefined }])
  const { segment } = await end()
  expect([segment?.yours, segment?.unsure]).toEqual([["a.txt"], []])
}, 15_000)

test("a formatter, a move and a call that does not say what it wrote are the agent's", async () => {
  const { dir, send, call, end } = await turn("own-work", { "a.ts": "a\n", "old.ts": "1\n2\n", "b.ts": "b\n" })
  const path = (name: string) => join(dir, name)
  call("edit", () => {
    writeFileSync(path("a.ts"), "A\n")
    return [patched(path("a.ts"), 1, "a", "A", "a\n")]
  })
  send({ type: "hook", id: "h", running: true })
  writeFileSync(path("a.ts"), "A;\n")
  send({ type: "hook", id: "h", running: false })
  call("move", () => {
    rmSync(path("old.ts"))
    writeFileSync(path("new.ts"), "1\n2 A\n")
    const moved = patched(path("old.ts"), 2, "2", "2 A", "1\n2\n")
    return [{ ...moved, before: undefined, change: "move", movedTo: path("new.ts") }]
  })
  call("edit", () => {
    writeFileSync(path("b.ts"), "B\n")
    return []
  })
  const { segment } = await end()
  expect(segment?.changes.map((change) => change.path).toSorted()).toEqual(["a.ts", "b.ts", "new.ts", "old.ts"])
  expect([segment?.yours, segment?.unsure]).toEqual([[], ["b.ts"]])
}, 15_000)

test("a turn that ran nothing has none of the files others changed meanwhile, and a rewind leaves them", async () => {
  const { dir, session, capture, end } = await turn("nothing", { "a.txt": "a\n", "gone.txt": "g\n" })
  writeFileSync(join(dir, "a.txt"), "mine\n")
  writeFileSync(join(dir, "new.txt"), "mine\n")
  rmSync(join(dir, "gone.txt"))
  const { segment, userId } = await end()
  expect(segment).toMatchObject({ changes: [], yours: [], unsure: [] })
  const answer = await createFileRewind(capture, dir).rewind(session.state, userId, new Set())
  expect(answer).toMatchObject({ kind: "done", paths: [] })
  expect(readFileSync(join(dir, "a.txt"), "utf8")).toBe("mine\n")
}, 15_000)

test("what a subagent in a chat of its own writes is the session's work, also after the turn", async () => {
  const { dir, session, capture, end } = await turn("subagent", { "a.txt": "1\n2\n", "b.txt": "b\n" })
  const child = createSession({ idPrefix: "c1-" })
  capture.helper(session, child, () => "A")
  const write = (id: string, change: FileChange, text: string) => {
    const at = Date.now()
    child.event({
      type: "tool.start",
      id,
      parent: null,
      name: "e",
      kind: "edit",
      title: "e",
      mcp: null,
      quiet: false,
      at,
    })
    writeFileSync(change.path, text)
    const shown = { patch: null, created: false, content: null, unchanged: false, exitCode: null, count: null }
    const rest = { outcome: null, background: false, task: null, images: [], result: "", files: [change] }
    child.event({ type: "tool.end", id, status: "done", ...shown, ...rest, at: Date.now() })
  }
  const a = join(dir, "a.txt")
  const b = join(dir, "b.txt")
  write("w1", patched(a, 1, "1", "1 c", "1\n2\n"), "1 c\n2\n")
  const { segment } = await end()
  expect(segment).toMatchObject({ changes: [{ path: "a.txt" }], yours: [], unsure: [] })

  await Bun.sleep(10)
  write("w2", patched(b, 1, "b", "b c", "b\n"), "b c\n")
  writeFileSync(join(dir, "hand.txt"), "mine\n")
  await capture.settle()
  const store = (await capture.snapshots)?.store ?? ""
  const later = readManifest(store, "A")?.segments[1]
  expect(later).toMatchObject({ kind: "agent", changes: [{ path: "b.txt" }], yours: [], unsure: [] })

  const userId = session.state.items[0] ?? ""
  const files = createFileRewind(capture, dir)
  expect(await files.rewind(session.state, userId, new Set())).toMatchObject({ kind: "done" })
  expect([a, b, join(dir, "hand.txt")].map((path) => readFileSync(path, "utf8"))).toEqual(["1\n2\n", "b\n", "mine\n"])
}, 15_000)

test("a file a subagent's command wrote after the turn is shown as unsure, and a rewind leaves it and says so", async () => {
  const { dir, session, capture, end } = await turn("command", { "a.txt": "a\n", "b.txt": "b\n" })
  const child = createSession({ idPrefix: "c1-" })
  capture.helper(session, child, () => "A")
  await end()
  const path = (name: string) => join(dir, name)
  writeFileSync(path("hand.txt"), "mine\n")
  await Bun.sleep(1100)
  await capture.settle()
  const shell = { parent: null, name: "s", kind: "shell", title: "s", mcp: null, quiet: false } as const
  child.event({ type: "tool.start", id: "s1", ...shell, at: Date.now() })
  writeFileSync(path("b.txt"), "made\n")
  rmSync(path("a.txt"))
  await capture.settle()
  const store = (await capture.snapshots)?.store ?? ""
  const segments = () => readManifest(store, "A")?.segments ?? []
  expect(segments()).toHaveLength(2)
  expect(segments()[1]).toMatchObject({
    kind: "agent",
    changes: [],
    beside: [{ path: "a.txt" }, { path: "b.txt" }],
    unsure: ["a.txt", "b.txt"],
  })
  // It still runs, and changes nothing more.
  await capture.settle()
  expect(segments()).toHaveLength(2)

  const look = await livePreview(capture, dir)(session.state, 0)
  expect(look?.restores).toMatchObject([{ paths: [], edited: [], unsure: [], stays: ["a.txt", "b.txt"] }])
  const files = createFileRewind(capture, dir)
  const answer = await files.rewind(session.state, session.state.items[0] ?? "", new Set())
  expect(answer).toMatchObject({ kind: "done", paths: [], kept: ["a.txt", "b.txt"] })
  expect([readFileSync(path("b.txt"), "utf8"), readFileSync(path("hand.txt"), "utf8")]).toEqual(["made\n", "mine\n"])
}, 15_000)

test("what the user changes is theirs once a subagent is closed, and while a command waits for a yes it does not get", async () => {
  const { dir, session, capture, send, start, call, end } = await turn("not running", {
    "a.txt": "a\n",
    "mine.txt": "0\n",
  })
  const child = createSession({ idPrefix: "c1-" })
  capture.helper(session, child, () => "A")
  const shell = { parent: null, name: "s", kind: "shell", title: "s", mcp: null, quiet: false } as const
  child.event({ type: "tool.start", id: "s1", ...shell, at: Date.now() })
  child.event({ type: "ended", problem: null, at: Date.now() })
  const id = start("shell")
  const asked = appAsk("Bash", { id: "ask", title: "Bash", target: "rm a.txt", options: [] }, "shell")
  send({ type: "ask.open", ask: { ...asked, call: id } })
  await Bun.sleep(1100)
  writeFileSync(join(dir, "mine.txt"), "mine\n")
  await Bun.sleep(1100)
  send({ type: "ask.close", id: "ask", outcome: { status: "denied", said: "", why: "declined", note: "" } })
  call("edit", () => {
    writeFileSync(join(dir, "a.txt"), "agent\n")
    return [update(join(dir, "a.txt"), "agent\n", "a\n")]
  })
  const { segment, userId } = await end()
  expect(segment).toMatchObject({ yours: ["mine.txt"], unsure: [] })
  const answer = await createFileRewind(capture, dir).rewind(session.state, userId, new Set())
  expect(answer).toMatchObject({ kind: "changed", edited: ["mine.txt"] })
}, 15_000)

test("an edit by hand before two quick calls that do not say what they found is still the user's", async () => {
  const { dir, send, start, finish, end } = await turn("two quick", { "a.txt": "1\n2\n" })
  const path = join(dir, "a.txt")
  writeFileSync(path, "1\n2\nmine\n")
  await Bun.sleep(1100)
  for (const text of ["x\n2\nmine\n", "x\nx\nmine\n"]) {
    const id = start("edit")
    const none = { kind: null, name: null, title: null, mcp: null, summary: "", detail: null, command: null }
    const more = { background: false, questions: null, agent: null, message: null, todos: null }
    send({ type: "tool.called", id, input: { file_path: path }, ...none, ...more })
    writeFileSync(path, text)
    finish(id, [update(path, null)])
  }
  expect((await end()).segment).toMatchObject({ yours: ["a.txt"], unsure: [] })
}, 15_000)

test("a folder a command replaced with a file goes back, and the calls after it are still told", async () => {
  const { dir, session, capture, call, end } = await turn("folder", { "a.txt": "a\n" })
  const [folder, inside, a] = [join(dir, "d"), join(dir, "d", "x.txt"), join(dir, "a.txt")]
  const write = (path: string, text: string, change: FileChange) =>
    call("write", () => {
      writeFileSync(path, text)
      return [change]
    })
  mkdirSync(folder)
  write(inside, "1\n", { ...update(inside, "1\n"), change: "create" })
  call("shell", () => {
    rmSync(folder, { recursive: true })
    writeFileSync(folder, "a file\n")
    return []
  })
  write(a, "agent\n", update(a, "agent\n", "a\n"))
  const { segment, userId } = await end()
  expect(segment?.changes.map((change) => change.path)).toEqual(["a.txt", "d"])
  const answer = await createFileRewind(capture, dir).rewind(session.state, userId, new Set())
  expect(answer).toMatchObject({ kind: "done", kept: [] })
  expect([readFileSync(a, "utf8"), lstatSync(folder, { throwIfNoEntry: false })]).toEqual(["a\n", undefined])
}, 15_000)

test("what the agent does in a turn it starts by itself is no work of a subagent's command that runs then", async () => {
  const { dir, session, capture, send, call, end } = await turn("own turn", { "b.txt": "b\n" })
  const child = createSession({ idPrefix: "c1-" })
  capture.helper(session, child, () => "A")
  await end()
  const shell = { parent: null, name: "s", kind: "shell", title: "s", mcp: null, quiet: false } as const
  child.event({ type: "tool.start", id: "s1", ...shell, at: Date.now() })
  // In a long chat a take lasts longer than a millisecond.
  const real = Date.now.bind(Date)
  let reads = 0
  const clock = spyOn(Date, "now").mockImplementation(() => real() + reads++)
  send({ type: "turn.step", prompts: [] })
  clock.mockRestore()
  await Bun.sleep(300)
  call("shell", () => {
    writeFileSync(join(dir, "b.txt"), "agent\n")
    return []
  })
  await end()
  const store = (await capture.snapshots)?.store ?? ""
  const segments = readManifest(store, "A")?.segments ?? []
  expect(segments.map(({ kind, beside }) => [kind, beside])).toEqual([
    ["turn", undefined],
    ["turn", undefined],
  ])
}, 15_000)

test("what the user changes while only a server runs in the background is theirs", async () => {
  const { dir, session, call, end } = await turn("server", { "hand.txt": "0\n" })
  call("shell", () => [])
  session.event({
    type: "task.start",
    id: "server",
    kind: "shell",
    call: null,
    parent: null,
    depth: null,
    taskType: "local_bash",
    description: "server",
    prompt: "",
    workflow: "",
    agentType: "",
    background: true,
    resumed: false,
    at: Date.now(),
  })
  await Bun.sleep(2100)
  writeFileSync(join(dir, "hand.txt"), "mine\n")
  const { segment } = await end()
  expect(segment?.yours).toEqual(["hand.txt"])
  expect(segment?.unsure).toEqual([])
}, 15_000)

test("a prune in a turn that is open for days leaves the snapshot from before it", async () => {
  const dir = join(temp, "days")
  mkdirSync(dir)
  writeFileSync(join(dir, "a.txt"), "mine\n")
  const session = createSession()
  const capture = createCapture(dir)
  const snapshots = await capture.snapshots
  if (!snapshots) throw new Error("snapshots off")
  capture.follow(session)
  await capture.before("A", null, session)
  await Bun.sleep(50)

  const refs = () =>
    refsUnder(snapshots.store, "refs/yc/").then((found) => found.filter((ref) => !ref.endsWith("warm-up")))
  const [before = ""] = await refs()
  const longAgo = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000)
  utimesSync(join(snapshots.store, "git", before), longAgo, longAgo)
  const cutoff = Date.now() - 7 * 24 * 60 * 60 * 1000
  await pruneStore(snapshots.store, { cutoff, redoCutoff: cutoff, open: new Set() })
  expect(await refs()).toEqual([before])
})

test("a file comes back with the permissions it had", async () => {
  const { dir, session, capture, call, end } = await turn("modes", { "a.txt": "a\n" })
  await end()
  for (const name of [".env", "key"]) {
    writeFileSync(join(dir, name), "KEY=1\n")
    chmodSync(join(dir, name), 0o600)
  }
  await capture.before("B", null, session)
  session.event({
    type: "user",
    prompt: "B",
    text: "do it",
    images: [],
    to: null,
    history: false,
    cutPoint: true,
    at: Date.now(),
  })
  session.event({ type: "turn.open", prompts: ["B"], endedTasks: [], at: Date.now() })
  call("shell", () => {
    rmSync(join(dir, ".env"))
    rmSync(join(dir, "key"))
    writeFileSync(join(dir, "key"), "KEY=2\n")
    return []
  })
  await end()

  const userId = session.state.items.findLast((id) => session.state.byId[id]?.kind === "user") ?? ""
  const files = createFileRewind(capture, dir)
  expect(await files.rewind(session.state, userId, new Set())).toMatchObject({ kind: "done", kept: [] })
  expect([".env", "key"].map((name) => lstatSync(join(dir, name)).mode & 0o777)).toEqual([0o600, 0o600])
})
