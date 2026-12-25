import { expect, test } from "bun:test"
import { agentClientTools } from "../../../subagents/tool.ts"
import { parse } from "../wire/parse.ts"
import { createOwnQuestions, type ToolAsk } from "./own-questions.ts"

const RUN = "mcp__yellowcode-agents__run"

// As Claude Code 2.1.354 sends it in its default mode.
function ask(change: Record<string, unknown> = {}): ToolAsk {
  const line = parse(
    JSON.stringify({
      type: "control_request",
      request_id: "r1",
      request: {
        subtype: "can_use_tool",
        tool_name: RUN,
        mcp_server: { name: "yellowcode-agents", source: "sdk" },
        display_name: "Run",
        server_policy_ask_only: true,
        tool_use_id: "t1",
        input: { model: "gpt-5", task: "review" },
        ...change,
      },
    }),
  )
  const request = line.kind === "message" && line.message.type === "control_request" ? line.message.request : null
  if (request?.subtype !== "can_use_tool") throw new Error("not read")
  return request
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0))
const callOf = (id?: string) => ({ name: "run", arguments: {}, _meta: id ? { "claudecode/toolUseId": id } : {} })

function setup(asks: () => Promise<boolean>) {
  const tools = agentClientTools(() => Promise.resolve({ text: "", error: false }), asks)
  const sent: string[] = []
  const shown: string[] = []
  const questions = createOwnQuestions(
    (line) => sent.push(line),
    () => tools,
  )
  return { sent, shown, questions, take: (request: ToolAsk) => questions.take("r1", request, () => shown.push("r1")) }
}

const server = (name: string, source: string) => ({ mcp_server: { name, source } })

test("only YellowCode's own run gives way to its question, never one that only looks like it or that the user wants asked", () => {
  const { take, sent } = setup(() => Promise.resolve(true))
  for (const change of [
    server("yellowcode-agents", "user"),
    server("yellowcode-agents", "project"),
    server("yellowcode-agents", "plugin"),
    server("yellowcode-agents", "dynamic"),
    { mcp_server: undefined },
    { ...server("yellowcode_agents", "sdk"), tool_name: "mcp__yellowcode_agents__run" },
    { ...server("mod-yellowcode-agents", "sdk"), tool_name: "mcp__mod-yellowcode-agents__run" },
    { ...server("yellowcode-sessions", "sdk"), tool_name: "mcp__yellowcode-sessions__run" },
    { tool_name: "mcp__yellowcode-agents__send" },
    { tool_name: "mcp__yellowcode-agents__close" },
    { tool_name: "Bash" },
    { decision_reason_type: "rule" },
    { decision_reason_type: "hook" },
    { decision_reason_type: "classifier" },
    { decision_reason_type: "safetyCheck" },
    { matched_ask_rule: { source: "userSettings", tool_name: RUN } },
    { auto_mode_unchecked: true },
    { requires_user_interaction: true },
    { server_policy_ask_only: false },
    { plan_floor_ask_only: false },
    { input: null },
  ])
    expect([change, take(ask(change))]).toEqual([change, false])
  expect(sent).toEqual([])
  expect(take(ask())).toBe(true)
  // Plan mode names the mode as its reason.
  expect(take(ask({ decision_reason_type: "mode" }))).toBe(true)
})

test("a call let through is held to its question; without one claude's ask shows, and one taken back does neither", async () => {
  const yes = setup(() => Promise.resolve(true))
  yes.take(ask())
  await settle()
  expect(yes.sent.join()).toContain('"behavior":"allow"')
  expect(yes.shown).toEqual([])
  expect(["t1", "t1", "t2", undefined].map((id) => yes.questions.mustAsk(callOf(id)))).toEqual([
    true,
    true,
    false,
    true,
  ])

  for (const asks of [() => Promise.resolve(false), () => Promise.reject(new Error("no list"))]) {
    const no = setup(asks)
    no.take(ask())
    // oxlint-disable-next-line no-await-in-loop -- one after the other
    await settle()
    expect([no.sent, no.shown, no.questions.mustAsk(callOf("t1"))]).toEqual([[], ["r1"], false])
  }

  const back = setup(() => Promise.resolve(true))
  back.take(ask())
  back.questions.cancel("r1")
  await settle()
  expect([back.sent, back.shown]).toEqual([[], []])
})
