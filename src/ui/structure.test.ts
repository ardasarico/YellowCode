import { expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { feed } from "../agents/claude/translate.ts"
import { interruptRequest, userMessage } from "../agents/claude/wire/outgoing.ts"
import { parse } from "../agents/claude/wire/parse.ts"
import { createSession } from "../session/session.ts"
import { parseRecording } from "../agents/claude/connection/recording.ts"
import { buildRows, foldRuns, groupLabel, runLabel, splitGroups } from "./structure.ts"

function rowsOf(name: string) {
  const path = join(import.meta.dir, "..", "..", "fixtures", "sessions", `${name}.jsonl`)
  const session = createSession()
  for (const entry of parseRecording(readFileSync(path, "utf8")).entries)
    feed(session, entry.dir, parse(entry.line), entry.t)
  return buildRows(session.state).map((row) => (row.kind === "end" ? `end×${row.turnEnds.length}` : row.kind))
}

test("a turn Claude continues on its own merges into the previous one", () => {
  expect(rowsOf("subagent")).toEqual(["user", "agent", "markdown", "thinking", "markdown", "end×2"])
  expect(rowsOf("agents").filter((row) => row.startsWith("end"))).toEqual(["end×4"])
})

test("a workflow call is one agent row", () => {
  expect(rowsOf("workflow").filter((row) => row === "agent")).toHaveLength(1)
})

test("each shell end is its own row after the Bash rows that started them", () => {
  const rows = rowsOf("shells")
  const ends = rows.flatMap((row, index) => (row === "shell-end" ? [index] : []))
  expect(ends).toHaveLength(3)
  expect(rows.lastIndexOf("tool")).toBeLessThan(ends[0] ?? -1)
  expect(rowsOf("tools")).not.toContain("shell-end")
})

const result = {
  type: "result",
  subtype: "success",
  is_error: false,
  total_cost_usd: 0,
  duration_ms: 1,
  usage: { input_tokens: 0, output_tokens: 0 },
}

// A turn with a tool and a message queued during it; `endFirst` ends that turn, then the queued message runs. The
// queued message shows below the turn it waited for, not where it was sent.
function queuedRows(endFirst: (send: (line: string) => void, receive: (message: object) => void) => void) {
  const session = createSession()
  const send = (line: string) => feed(session, "out", parse(line), 0)
  const receive = (message: object) => feed(session, "in", parse(JSON.stringify(message)), 0)
  send(userMessage("run it"))
  receive({
    type: "assistant",
    message: { id: "a", content: [{ type: "tool_use", id: "t1", name: "Bash", input: {} }] },
  })
  send(userMessage("after that", [], "u2"))
  endFirst(send, receive)
  receive({ type: "command_lifecycle", command_uuid: "u2", state: "started" })
  receive({ type: "assistant", message: { id: "b", content: [{ type: "text", text: "the queued one ran" }] } })
  receive({ ...result, user_message_uuids: ["u2"] })
  return buildRows(session.state).map((row) => (row.kind === "end" ? `end×${row.turnEnds.length}` : row.kind))
}

test("an interrupted or failed turn keeps its end row when a queued message runs as the next turn", () => {
  const interrupted = queuedRows((send, receive) => {
    send(interruptRequest("yc-1"))
    receive({ ...result, subtype: "error_during_execution", is_error: true })
  })
  const failed = queuedRows((_, receive) => receive({ ...result, is_error: true, result: "API Error: 529 Overloaded" }))
  for (const rows of [interrupted, failed]) expect(rows).toEqual(["user", "tool", "end×1", "user", "markdown", "end×1"])
})

test("a finished turn keeps its own end row when the turn claude starts next is interrupted or fails", () => {
  const rowsWith = (second: object) => {
    const session = createSession()
    const receive = (message: object) => feed(session, "in", parse(JSON.stringify(message)), 0)
    feed(session, "out", parse(userMessage("run it")), 0)
    receive({ type: "assistant", message: { id: "a", content: [{ type: "text", text: "done here" }] } })
    receive(result)
    receive({ type: "system", subtype: "status", status: "requesting" })
    feed(session, "out", parse(interruptRequest("yc-1")), 0)
    receive({ type: "assistant", message: { id: "b", content: [{ type: "text", text: "a shell ended" }] } })
    receive(second)
    return buildRows(session.state).map((row) => (row.kind === "end" ? `end×${row.turnEnds.length}` : row.kind))
  }
  const ends = ["user", "markdown", "end×1", "markdown", "end×1"]
  expect(rowsWith({ ...result, subtype: "error_during_execution", is_error: true })).toEqual(ends)
  expect(rowsWith({ ...result, is_error: true, result: "API Error: 529 Overloaded" })).toEqual(ends)
})

test("finished reads, searches and commands fold, and those in a row share one group once something follows", () => {
  expect(rowsOf("tools")).toEqual(["user", "brief", "tool", "brief", "markdown", "end×1"])

  const session = createSession()
  const receive = (message: object) => feed(session, "in", parse(JSON.stringify(message)), 0)
  let n = 0
  const assistant = (block: object) => receive({ type: "assistant", message: { id: `m${n++}`, content: [block] } })
  const call = (id: string, name: string, failed = false) => {
    assistant({ type: "tool_use", id, name, input: {} })
    receive({
      type: "user",
      message: { content: [{ type: "tool_result", tool_use_id: id, content: "out", is_error: failed }] },
    })
  }
  feed(session, "out", parse(userMessage("look around")), 0)
  call("t1", "Bash")
  assistant({ type: "thinking", thinking: "next" })
  call("t2", "Bash", true)
  call("t3", "Grep")
  // Nothing follows the calls yet, so each keeps its own line.
  expect(buildRows(session.state).map((row) => row.kind)).toEqual(["user", "brief", "brief", "brief"])
  assistant({ type: "thinking", thinking: "skipped" })
  assistant({ type: "thinking", thinking: "answer" })
  assistant({ type: "text", text: "found it" })
  receive(result)

  const rows = buildRows(session.state)
  expect(rows.map((row) => row.kind)).toEqual(["user", "group", "thinking", "markdown", "end"])
  const group = rows[1]
  if (group?.kind !== "group") throw new Error("no group")
  expect(group.members.map((id) => session.state.byId[id]?.kind)).toEqual(["tool", "thinking", "tool", "tool"])
  expect(groupLabel(session.state, group.members)).toEqual({
    text: "Ran 2 shell commands, searched 1 pattern",
    failed: 1,
  })
})

test("a message queued while the agent writes stays below its output until the agent takes it in", () => {
  const session = createSession()
  const send = (line: string) => feed(session, "out", parse(line), 0)
  const receive = (message: object) => feed(session, "in", parse(JSON.stringify(message)), 0)
  const kinds = () => buildRows(session.state).map((row) => row.kind)
  send(userMessage("run it"))
  receive({ type: "assistant", message: { id: "a", content: [{ type: "text", text: "first" }] } })
  send(userMessage("after that", [], "u2"))
  receive({
    type: "assistant",
    message: { id: "a2", content: [{ type: "tool_use", id: "t1", name: "Bash", input: {} }] },
  })
  expect(kinds()).toEqual(["user", "markdown", "tool", "user"])
  receive({ ...result, subtype: "success", is_error: false })
  expect(kinds()).toEqual(["user", "markdown", "tool", "end", "user"])
  receive({ type: "command_lifecycle", command_uuid: "u2", state: "started" })
  receive({ type: "assistant", message: { id: "b", content: [{ type: "text", text: "second" }] } })
  expect(kinds()).toEqual(["user", "markdown", "tool", "end", "user", "markdown"])
})

test("three or more tool rows in a row fold into one once their turn has ended", () => {
  const session = createSession()
  const receive = (message: object) => feed(session, "in", parse(JSON.stringify(message)), 0)
  let n = 0
  const assistant = (block: object) => receive({ type: "assistant", message: { id: `m${n++}`, content: [block] } })
  const call = (name: string, input: object, failed = false) => {
    const id = `t${n}`
    assistant({ type: "tool_use", id, name, input })
    receive({
      type: "user",
      message: { content: [{ type: "tool_result", tool_use_id: id, content: "out", is_error: failed }] },
    })
  }
  const kinds = () => foldRuns(session.state, buildRows(session.state)).map((row) => row.kind)
  feed(session, "out", parse(userMessage("fix it")), 0)
  call("Edit", { file_path: "/p/a.ts", old_string: "a", new_string: "b" })
  call("Edit", { file_path: "/p/a.ts", old_string: "b", new_string: "c" })
  call("Write", { file_path: "/p/b.ts", content: "x" })
  call("Edit", { file_path: "/p/c.ts", old_string: "a", new_string: "b" }, true)
  assistant({ type: "text", text: "halfway" })
  call("Edit", { file_path: "/p/a.ts", old_string: "c", new_string: "d" })
  call("Write", { file_path: "/p/d.ts", content: "x" })
  assistant({ type: "text", text: "done" })
  expect(kinds()).toEqual(["user", "tool", "tool", "tool", "tool", "markdown", "tool", "tool", "markdown"])
  receive(result)
  expect(kinds()).toEqual(["user", "run", "markdown", "tool", "tool", "markdown", "end"])

  const run = foldRuns(session.state, buildRows(session.state))[1]
  if (run?.kind !== "run") throw new Error("no run")
  expect(runLabel(session.state, run.rows)).toEqual({ tools: 4, files: 2, failed: 1 })

  // The next turn's calls keep their rows while it runs.
  feed(session, "out", parse(userMessage("more")), 0)
  for (const path of ["/p/e.ts", "/p/f.ts", "/p/g.ts"]) call("Write", { file_path: path, content: "x" })
  expect(kinds().slice(7)).toEqual(["user", "tool", "tool", "tool"])
  // A message the agent takes in mid-turn does not end the turn.
  feed(session, "out", parse(userMessage("and this", [], "u3")), 0)
  receive({ type: "command_lifecycle", command_uuid: "u3", state: "started" })
  expect(kinds().slice(7)).toEqual(["user", "tool", "tool", "tool", "user"])
})

test("a refused call is not counted as run, and Show tools splits a finished turn's groups", () => {
  const session = createSession()
  const receive = (message: object) => feed(session, "in", parse(JSON.stringify(message)), 0)
  feed(session, "out", parse(userMessage("run them")), 0)
  const commands = ["a", "b", "c"]
  receive({
    type: "assistant",
    message: { id: "m", content: commands.map((id) => ({ type: "tool_use", id, name: "Bash", input: {} })) },
  })
  receive({
    type: "user",
    message: {
      role: "user",
      content: commands.map((id) => ({ type: "tool_result", tool_use_id: id, content: "ok", is_error: id === "c" })),
    },
  })
  receive({ type: "assistant", message: { id: "n", content: [{ type: "text", text: "done" }] } })
  receive(result)
  const refused = session.state.byId.c
  if (refused?.kind !== "tool") throw new Error("no third call")
  const outcome = { status: "denied" as const, said: "", why: "declined" as const, note: "" }
  const state = { ...session.state, byId: { ...session.state.byId, c: { ...refused, outcome } } }
  const rows = buildRows(state)
  expect(rows.flatMap((row) => (row.kind === "group" ? [row.members] : []))).toEqual([["a", "b"]])
  expect(splitGroups(state, rows).map((row) => row.kind)).toEqual(["user", "brief", "brief", "tool", "markdown", "end"])
})
