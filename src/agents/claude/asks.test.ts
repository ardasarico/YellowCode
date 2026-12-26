import { expect, test } from "bun:test"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { AskReply } from "../../agent/ask.ts"
import { OWN_ASK } from "../../own-tools/names.ts"
import { answerElicitation, mcpToolError } from "./wire/outgoing.ts"
import { NOT_SHOWN } from "../../own-tools/ask-answer.ts"
import { parse } from "./wire/parse.ts"
import { createSession } from "../../session/session.ts"
import { recordFolder, trustRoot } from "../../trust/folder.ts"
import type { Ask } from "../../session/types.ts"
import { ownAskProblem } from "../../own-tools/ask-input.ts"
import { answerLine } from "./answers.ts"
import { createAsks, subjectOf } from "./asks.ts"
import { resultOutcome } from "../../own-tools/ask-result.ts"
import { createRelay } from "./relay.ts"
import { createTools } from "./tools.ts"
import { feed } from "./translate.ts"

const numbered = (count: number) => Array.from({ length: count }, (_, i) => ({ label: `Option ${i + 1}` }))

test("our own ask goes back to Claude with what to fix", () => {
  const five = { questions: [{ question: "Which?", header: "Pick", options: numbered(5) }] }
  expect(ownAskProblem(five)).toBe("at most 4 options per question")
  const twice = { questions: [0, 1].map(() => ({ question: "Same?", header: "Pick", options: numbered(2) })) }
  expect(ownAskProblem(twice)).toBe("questions must be unique")
  const rows = [{ label: "A" }, { label: "A" }]
  const matrix = { matrix: { question: "Keep?", header: "File", rows, scale: ["Yes", "No"] } }
  expect(ownAskProblem(matrix)).toBe("row labels must be unique")
  const fine = { questions: [{ question: "Which?", header: "Pick", options: numbered(4) }] }
  expect(ownAskProblem(fine)).toBeNull()
  expect(ownAskProblem({})).toBe("give exactly one of questions or matrix")
  expect(ownAskProblem({ ...fine, ...matrix })).toBe("give exactly one of questions or matrix")
  expect(ownAskProblem({ questions: [{ question: "Which?", options: numbered(2) }] })).toStartWith(
    "questions.0.header:",
  )
})

test("a broken own ask never opens", () => {
  const session = createSession()
  const line = (dir: "in" | "out", message: object | string) =>
    feed(session, dir, parse(typeof message === "string" ? message : JSON.stringify(message)), 0)
  const input = { questions: [] }
  const toolUse = { type: "tool_use", id: "t1", name: OWN_ASK, input }
  line("in", { type: "assistant", message: { id: "a", content: [toolUse] } })
  const params = { name: "ask", arguments: input, _meta: { "claudecode/toolUseId": "t1" } }
  const message = { jsonrpc: "2.0", id: 3, method: "tools/call", params }
  const request = { subtype: "mcp_message", server_name: "yellowcode", message }
  line("in", { type: "control_request", request_id: "r1", request })
  line("out", mcpToolError("r1", 3, `${NOT_SHOWN}at least 1 question.`))
  const kinds = session.state.items.map((id) => session.state.byId[id]?.kind)
  expect(kinds).toEqual(["tool"])
})

const ruleFor = (toolName: string) => subjectOf({ type: "addRules", rules: [{ toolName }] }, "Bash")

test("what a lasting yes covers reads as words and never comes out empty", () => {
  expect(subjectOf({ type: "setMode", mode: "acceptEdits" }, "Write")).toBe("edits")
  expect(subjectOf({ type: "setMode", mode: "bypassPermissions" }, "Write")).toBe("bypass permissions")
  expect(subjectOf({ type: "addRules", rules: [{ toolName: "Bash", ruleContent: "" }] }, "Bash")).toBe("Bash")
  expect(subjectOf({ type: "addDirectories", directories: [] }, "Read")).toBe("Read")
  expect(["mcp__docs__find", "mcp__my_db__run__query", "mcp__echo__"].map(ruleFor)).toEqual([
    "docs/find",
    "my_db/run__query",
    "mcp__echo__",
  ])
  expect(subjectOf({ type: "addRules", rules: [{ toolName: "Read", ruleContent: "//tmp/x/**" }] }, "Read")).toBe(
    "/tmp/x/**",
  )
})

const asked = (tool_name: string, input: unknown, permission_suggestions: object[] = []) => {
  const request = { subtype: "can_use_tool", tool_name, tool_use_id: "t1", input, permission_suggestions }
  const session = createSession()
  feed(session, "in", parse(JSON.stringify({ type: "control_request", request_id: "r1", request })), 0)
  const ask = Object.values(session.state.byId).find((item) => item.kind === "ask")
  if (!ask) throw new Error("no ask")
  return ask
}

test("a call that starts a subagent asks in words and keeps the lasting yes", () => {
  const run = "mcp__yellowcode-agents__run"
  const rule = { type: "addRules", rules: [{ toolName: run }], behavior: "allow", destination: "localSettings" }
  const ask = asked(run, { agent: "reviewer", task: "Read the diff" }, [rule])
  expect(ask.displayName).toBe("Start the subagent reviewer?")
  expect(ask.options.map((option) => option.subject)).toEqual([null, "starting subagents", null])
})

test("an always-allow of several rules or folders names them all", () => {
  const rules = [
    { toolName: "Bash", ruleContent: "npm test" },
    { toolName: "Read", ruleContent: "//etc/**" },
  ]
  const update = { type: "addRules", rules, destination: "localSettings" }
  const ask = asked("Bash", { command: "npm test && cat /etc/hosts" }, [update])
  expect(ask.options[1]?.subject).toBe("2 rules: npm test, Read /etc/**")
  expect(subjectOf({ type: "addDirectories", directories: ["/a", "//b"] }, "Read")).toBe("2 folders: /a, /b")
})

const rows = (ask: Ask) => ask.diff?.flatMap(({ hunks }) => hunks.flatMap((hunk) => [hunk.newStart, ...hunk.lines]))

test("an Edit or Write asks with its diff against the file, and says when it cannot", () => {
  const dir = mkdtempSync(join(tmpdir(), "yc-ask-"))
  const file = join(dir, "a.ts")
  writeFileSync(file, "one\ntwo\nthree\ntwo\n")
  const edit = asked("Edit", { file_path: file, old_string: "two", new_string: "2", replace_all: true })
  expect(rows(edit)).toEqual([1, " one", "-two", "+2", " three", "-two", "+2"])
  expect(edit.target).toBe(`${file}\nreplaces every match (2)`)
  const unfound = asked("Edit", { file_path: file, old_string: "four", new_string: "4" })
  expect(rows(unfound)).toEqual([1, "-four", "+4"])
  expect(unfound.target).toContain("the text is not found once in the file")
  const over = asked("Write", { file_path: file, content: "one\ntwo\n3\ntwo\n" })
  expect(rows(over)).toEqual([1, " one", " two", "-three", "+3", " two"])
  expect(over.target).toBe(`${file}\nreplaces the whole file`)
  writeFileSync(file, "a\0b")
  const binary = asked("Write", { file_path: file, content: "text\n" })
  expect(rows(binary)).toEqual([1, "+text"])
  expect(binary.target).toBe(`${file}\nreplaces the whole file; the old one is binary`)
  const huge = asked("Write", { file_path: file, content: "x".repeat(300_000) })
  expect([huge.diff, huge.target]).toEqual([
    undefined,
    `${file}\nreplaces the whole file\nno diff: the new content is too large`,
  ])
  rmSync(dir, { recursive: true })
})

test("an ask holds the whole input, not the row's short form", () => {
  const url = `https://example.com/${"a".repeat(200)}`
  expect(asked("WebFetch", { url, prompt: "Read it\ntwice" }).target).toBe(`${url}\nprompt: Read it\ntwice`)
  expect(asked("Grep", { pattern: "key", path: "/etc" }).target).toBe("key\npath: /etc")
})

test("in a folder without a yes a lasting yes is for the session, and goes to claude as that", () => {
  const dir = mkdtempSync(join(tmpdir(), "yc-refused-"))
  const rules = [{ toolName: "Bash", ruleContent: "npm test" }]
  const update = { type: "addRules", rules, destination: "localSettings" }
  const request = { subtype: "can_use_tool", tool_name: "Bash", tool_use_id: "t1", input: { command: "npm test" } }
  const line = { type: "control_request", request_id: "r1", request: { ...request, permission_suggestions: [update] } }
  const parsed = parse(JSON.stringify(line))
  if (parsed.kind !== "message" || parsed.message.type !== "control_request") throw new Error("unreadable")
  const message = parsed.message
  const lasting = () => {
    const [opened] = createAsks(createTools(createRelay()), () => dir).request(message)
    const option = opened?.type === "ask.open" ? opened.ask.options[1] : undefined
    return [option?.lasts, option?.grant]
  }
  expect(lasting()).toEqual(["session", { ...update, destination: "session" }])
  recordFolder(trustRoot(dir), true)
  expect(lasting()).toEqual(["project", update])
  rmSync(dir, { recursive: true })
})

test("an MCP server's question is a form; no and leaving it stay apart, and a secret is never shown", () => {
  const session = createSession()
  const feedLine = (dir: "in" | "out", line: string) => feed(session, dir, parse(line), 0)
  const elicit = (id: string, requested_schema: object) => {
    const request = { subtype: "elicitation", mcp_server_name: "db", message: "Which port?", requested_schema }
    feedLine("in", JSON.stringify({ type: "control_request", request_id: id, request }))
  }
  const asks = () => Object.values(session.state.byId).flatMap((item) => (item.kind === "ask" ? [item] : []))
  const replies: AskReply[] = [
    { type: "option", option: "decline", note: null },
    { type: "declined", chat: false },
    { type: "answers", answers: { values: {}, fields: { port: 80 }, notes: {}, note: "" } },
  ]
  const sent = replies.map((reply, index) => {
    elicit(`r${index}`, { properties: { port: { type: "number" } } })
    const ask = asks()[index]
    if (!ask) throw new Error("no ask")
    const line = answerLine(ask, reply)
    feedLine("out", line)
    return line
  })
  const results = [{ action: "decline" }, { action: "cancel" }, { action: "accept", content: { port: 80 } }] as const
  expect(sent).toEqual(results.map((result, index) => answerElicitation(`r${index}`, result)))
  expect(asks().map((ask) => ask.status)).toEqual(["denied", "cancelled", "answered"])
  elicit("secret", { properties: { key: { type: "string", format: "password", default: "hunter2" } } })
  expect(asks()).toHaveLength(3)
  expect(JSON.stringify(session.state)).not.toContain("hunter2")
})

test("a stock question's answers read back from its result, and a failed call is no answer", () => {
  const input = {
    questions: ["Which storage?", "Which formats?"].map((question) => ({ question, header: "", options: [] })),
  }
  expect(
    resultOutcome(
      input,
      "done",
      'The user answered: "Which storage?"="User config file" notes: keep it in ~/.config, "Which formats?"="JSON, ' +
        'TOML". Read the answers carefully.',
    ),
  ).toEqual({
    status: "answered",
    answers: { "Which storage?": "User config file", "Which formats?": "JSON, TOML" },
    notes: { "Which storage?": "keep it in ~/.config" },
  })
  expect(
    resultOutcome(
      input,
      "done",
      'The user answered: "Which storage?"="User config file", "Which formats?"="JSON" notes: json note\nAdditional ' +
        "note: two envs. Read the answers carefully.",
    ),
  ).toEqual({
    status: "answered",
    answers: { "Which storage?": "User config file", "Which formats?": "JSON" },
    notes: { "Which formats?": "json note\nAdditional note: two envs" },
  })
  expect(resultOutcome(input, "error", "InputValidationError: questions is required")).toBeNull()
  expect(resultOutcome(input, "error", `${NOT_SHOWN}at least 1 question.`)).toEqual({
    status: "denied",
    said: `${NOT_SHOWN}at least 1 question.`,
    why: "unshown",
    note: "at least 1 question",
  })
})
