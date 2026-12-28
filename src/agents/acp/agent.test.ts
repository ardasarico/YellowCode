import { expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { type Agent, type Prompt, SignInNeeded, type StartOptions } from "../../agent/agent.ts"
import type { AgentEvent } from "../../agent/events.ts"
import { recordTrust } from "../../mcp/trust.ts"
import { findProjectFile, readMcpFile } from "../../mcp/servers.ts"
import { recordFolder } from "../../trust/folder.ts"
import { type Exit, type Transport } from "../shared/stdio.ts"
import { acpKind } from "./agent.ts"
import { BARE, type Launch, type Profile } from "./profile.ts"
import { COPILOT } from "./profiles/copilot.ts"
import { FX } from "./profiles/fx.ts"
import { GROK } from "./profiles/grok.ts"
import { at, listAt, stringAt } from "./wire.ts"
import { isRecord } from "../../json.ts"
import { createQueue } from "../shared/queue.ts"

type Message = Record<string, unknown>

// No agent's real config is read.
for (const name of ["COPILOT_HOME", "GROK_HOME", "FX_HOME"]) process.env[name] = join(tmpdir(), "acp-no-home")

const OFF_HERE = "Copilot runs this project's hooks whatever you answer, so it stays off here · /trust changes it"

const project = () => {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), "acp-")))
  mkdirSync(join(cwd, ".git"))
  return cwd
}
const addHooks = (cwd: string) => {
  mkdirSync(join(cwd, ".github/hooks"), { recursive: true })
  writeFileSync(join(cwd, ".github/hooks/x.json"), "{}")
}

const optionsIn = (cwd: string, more: Partial<StartOptions> = {}): StartOptions => ({
  cwd,
  resume: null,
  mode: null,
  defaultMode: null,
  model: null,
  effort: null,
  extraEffort: false,
  thinking: false,
  instructions: [],
  skills: [],
  clientTools: [],
  mcpServers: [],
  ephemeral: false,
  plain: false,
  ...more,
})

const promptOf = (id: string): Prompt => ({
  id,
  text: id,
  images: [],
  command: null,
  to: null,
  delivery: "queue",
  kept: [],
  context: null,
  shells: [],
})

// An agent that shakes hands and opens a session; prompts wait for `reply`.
function fake(profile: Profile, replies: Record<string, Message> = {}) {
  const sent: Message[] = []
  const launches: Launch[] = []
  let messages = createQueue<unknown>()
  let exit = Promise.withResolvers<Exit>()
  const kind = acpKind(profile, {
    detect: () => Promise.resolve({ installed: true, version: profile.minimum, blocked: null, signedIn: null }),
    spawn(_, launch): Transport {
      launches.push(launch)
      messages = createQueue<unknown>()
      exit = Promise.withResolvers<Exit>()
      const standard: Record<string, Message> = {
        initialize: { result: { protocolVersion: 1 } },
        "session/new": { result: { sessionId: "s1", modes: { currentModeId: "default" } } },
        ...replies,
      }
      return {
        messages: messages,
        send(message) {
          if (!isRecord(message)) return
          const one: Message = { ...message }
          sent.push(one)
          const reply = standard[stringAt(one, "method") ?? ""]
          if (reply) messages.push({ jsonrpc: "2.0", id: one["id"], ...reply })
        },
        exited: exit.promise,
        close() {
          messages.end()
          exit.resolve({ code: 0, signal: null })
          return Promise.resolve()
        },
      }
    },
  })
  const prompts = () => sent.filter((one) => one["method"] === "session/prompt")
  const texts = () => prompts().map((one) => stringAt(listAt(one, "params", "prompt")[0], "text"))
  return {
    kind,
    sent,
    launches,
    texts,
    push: (message: Message) => messages.push({ jsonrpc: "2.0", ...message }),
    end: (index: number, stopReason = "end_turn") =>
      messages.push({ jsonrpc: "2.0", id: prompts()[index]?.["id"], result: { stopReason } }),
    die() {
      exit.resolve({ code: 7, signal: null })
      messages.end()
    },
  }
}

function eventsOf(agent: Agent): AgentEvent[] {
  const seen: AgentEvent[] = []
  void (async () => {
    for await (const event of agent.events) seen.push(event)
  })()
  return seen
}
const notices = (events: AgentEvent[]) => events.flatMap((one) => (one.type === "notice" ? [one.text] : []))
const settle = () => Bun.sleep(5)

test("signed out, the start names the command that signs in", async () => {
  const error = { error: { code: -32000, message: "Authentication required" } }
  for (const [profile, command] of [
    [COPILOT, "copilot login"],
    [GROK, "grok login"],
  ] as const) {
    const { kind, sent } = fake(profile, { "session/new": error })
    // oxlint-disable-next-line no-await-in-loop -- one after the other
    const failure: unknown = await kind.start(optionsIn(project())).catch((caught: unknown) => caught)
    expect(failure).toBeInstanceOf(SignInNeeded)
    expect(failure).toMatchObject({ command, message: `Sign in with \`${command}\`` })
    expect(sent.some((one) => one["method"] === "authenticate")).toBe(false)
  }
  // Something to pick in /model, which then says so.
  const listed = await fake(COPILOT, { "session/new": error }).kind.listModels?.("/")
  expect(listed?.flatMap(({ models }) => models.map(({ ref }) => ref.id))).toEqual(["auto"])
})

test("a message sent while a turn runs waits for it and goes out next, also after an Esc", async () => {
  const { kind, texts, end, sent } = fake(COPILOT)
  const agent = await kind.start(optionsIn(project()))
  const events = eventsOf(agent)
  // Those that ask to wait, as those the agent does not take into its turn.
  for (const id of ["one", "two", "three", "four"]) void agent.send(promptOf(id))
  await settle()
  expect(texts()).toEqual(["one"])
  expect(await agent.withdraw?.("three")).toBe(true)
  await agent.interrupt()
  expect(sent.at(-1)).toMatchObject({ method: "session/cancel", params: { sessionId: "s1" } })
  expect(sent.at(-1)).not.toHaveProperty("id")
  end(0, "cancelled")
  await settle()
  expect(texts()).toEqual(["one", "two"])
  end(1)
  await settle()
  expect(texts()).toEqual(["one", "two", "four"])
  expect(events.flatMap((one) => (one.type === "turn.end" ? [one.interrupted] : []))).toEqual([true, false])
  await agent.close()
})

test("an ask that is open when the turn is stopped is answered as cancelled", async () => {
  const { kind, push, sent } = fake(COPILOT)
  const agent = await kind.start(optionsIn(project()))
  const events = eventsOf(agent)
  await agent.send(promptOf("one"))
  const toolCall = { toolCallId: "c1", title: "rm x", kind: "execute", rawInput: { command: "rm x" } }
  const options = [
    { optionId: "a", kind: "allow_once" },
    { optionId: "n", kind: "reject_once" },
  ]
  push({ id: 9, method: "session/request_permission", params: { sessionId: "s1", toolCall, options } })
  push({ id: 10, method: "fs/read_text_file", params: { path: "/etc/passwd" } })
  await settle()
  expect(sent.at(-1)).toMatchObject({ id: 10, error: { code: -32601 } })
  await agent.interrupt()
  expect(sent.find((one) => one["id"] === 9)).toMatchObject({ result: { outcome: { outcome: "cancelled" } } })
  await settle()
  expect(events.findLast((one) => one.type === "ask.close")).toMatchObject({ outcome: { status: "cancelled" } })
  await agent.close()
})

test("an ask without a yes for this once gets a no, not the wider yes", async () => {
  const { kind, push, sent } = fake(COPILOT)
  const agent = await kind.start(optionsIn(project()))
  await agent.send(promptOf("one"))
  const toolCall = { toolCallId: "c1", title: "rm x", kind: "execute", rawInput: { command: "rm x" } }
  const options = [
    { optionId: "all", kind: "allow_always" },
    { optionId: "n", kind: "reject_once" },
  ]
  push({ id: 9, method: "session/request_permission", params: { sessionId: "s1", toolCall, options } })
  await settle()
  expect(sent.at(-1)).toMatchObject({ id: 9, result: { outcome: { optionId: "n" } } })
  await agent.close()
})

test("an agent that goes away ends its turn and the session with how it went", async () => {
  const run = fake(GROK)
  const agent = await run.kind.start(optionsIn(project()))
  const events = eventsOf(agent)
  await agent.send(promptOf("one"))
  run.die()
  await settle()
  expect(events.filter((one) => one.type === "turn.end")).toHaveLength(1)
  expect(events.at(-1)).toMatchObject({ type: "ended", problem: { text: "Grok Build exited with code 7" } })
  expect(await agent.send(promptOf("two"))).toMatchObject({ ok: false })
})

test("the mode shown is the one that holds", async () => {
  const { kind, push } = fake(GROK)
  const agent = await kind.start(optionsIn(project()))
  const events = eventsOf(agent)
  push({ method: "_x.ai/sessions/changed", params: { upserted: [{ sessionId: "s1", yolo: true }] } })
  push({ method: "_x.ai/sessions/changed", params: { upserted: [{ sessionId: "other", yolo: false }] } })
  await settle()
  expect(events.flatMap((one) => (one.type === "mode" ? [one.mode] : []))).toEqual(["agent", "allow-all"])
  await agent.close()
})

test("Copilot's first message waits for the folder's answer where the project has hooks", async () => {
  const cwd = project()
  const { kind, texts } = fake(COPILOT)
  let ask = Promise.withResolvers<void>()
  const agent = await kind.start(optionsIn(cwd, { askFolder: () => ask.promise }))
  await agent.send(promptOf("before the hooks"))
  expect(texts()).toEqual(["before the hooks"])
  await agent.close()

  addHooks(cwd)
  const second = fake(COPILOT)
  const held = await second.kind.start(optionsIn(cwd, { askFolder: () => ask.promise }))
  expect(second.launches).toHaveLength(1)
  // Closed without an answer: the message comes back.
  let sending = held.send(promptOf("one"))
  await settle()
  expect(second.texts()).toEqual([])
  ask.resolve()
  expect(await sending).toEqual({
    ok: false,
    problem: "Copilot waits for your answer about this folder · /trust asks it",
  })
  ask = Promise.withResolvers<void>()
  sending = held.send(promptOf("two"))
  recordFolder(cwd, true)
  ask.resolve()
  expect(await sending).toEqual({ ok: true, note: null })
  expect(second.texts()).toEqual(["two"])
  await held.close()
})

test("after a no Copilot takes no message where the project has hooks, those of a later pull too", async () => {
  const cwd = project()
  recordFolder(cwd, false)
  const { kind, texts, end } = fake(COPILOT)
  const agent = await kind.start(optionsIn(cwd, { askFolder: () => Promise.reject(new Error("asked again")) }))
  const events = eventsOf(agent)
  await agent.send(promptOf("one"))
  void agent.send(promptOf("two"))
  addHooks(cwd)
  end(0)
  await settle()
  expect(texts()).toEqual(["one"])
  expect(events.flatMap((one) => (one.type === "user.dropped" ? [one.prompt] : []))).toEqual(["two"])
  expect(await agent.send(promptOf("three"))).toEqual({ ok: false, problem: OFF_HERE })
  await agent.close()
  const next = await fake(COPILOT).kind.start(optionsIn(cwd))
  const told = eventsOf(next)
  await settle()
  expect(notices(told)).toEqual([OFF_HERE])
  await next.close()
})

test("an agent whose own list trusts the folder is not started before a yes", async () => {
  const cwd = project()
  let trust: "new" | "refused" | "trusted" = "new"
  const profile: Profile = {
    ...GROK,
    gate: () => (trust === "trusted" ? null : { holds: "start", trust, refusal: "off here" }),
  }
  const { kind, launches, texts } = fake(profile)
  const agent = await kind.start(optionsIn(cwd, { askFolder: () => Promise.resolve() }))
  expect(await agent.send(promptOf("one"))).toMatchObject({ ok: false })
  trust = "refused"
  expect(await agent.send(promptOf("two"))).toEqual({ ok: false, problem: "off here" })
  expect(launches).toHaveLength(0)
  trust = "trusted"
  expect(await agent.send(promptOf("three"))).toEqual({ ok: true, note: null })
  expect(launches).toHaveLength(1)
  expect(texts()).toEqual(["three"])
  await agent.close()
})

test("each start gets the user's answer about the folder, and Copilot none of its own yes", () => {
  const cwd = project()
  const trust = () => GROK.launch(cwd, BARE).env["GROK_FOLDER_TRUST"]
  expect([GROK.launch(cwd, BARE).env["GROK_AUTO_PERMISSION_MODE"], trust()]).toEqual(["0", "1"])
  expect(GROK.launch(cwd, BARE).args.slice(0, 2)).toEqual(["--permission-mode", "default"])
  recordFolder(cwd, false)
  expect(trust()).toBe("1")
  recordFolder(cwd, true)
  expect(trust()).toBe("0")
  // Grok would start its servers unasked, so a file without a yes keeps the project's things off.
  writeFileSync(join(cwd, ".mcp.json"), JSON.stringify({ mcpServers: { docs: { command: "npx" } } }))
  expect(trust()).toBe("1")
  recordTrust(readMcpFile(findProjectFile(cwd) ?? ""), true)
  expect(trust()).toBe("0")
  // It starts those of every .mcp.json up to the git root, and the question was about the nearest alone.
  const inner = join(cwd, "inner")
  mkdirSync(inner)
  writeFileSync(join(inner, ".mcp.json"), JSON.stringify({ mcpServers: { near: { command: "npx" } } }))
  recordTrust(readMcpFile(join(inner, ".mcp.json")), true)
  expect(GROK.launch(inner, BARE).env["GROK_FOLDER_TRUST"]).toBe("1")
  // Nor was it about a server YellowCode does not take.
  writeFileSync(join(cwd, ".mcp.json"), JSON.stringify({ mcpServers: { yellowcode: { command: "npx" } } }))
  recordTrust(readMcpFile(join(cwd, ".mcp.json")), true)
  expect(trust()).toBe("1")
  writeFileSync(join(cwd, ".mcp.json"), "{}")
  expect(trust()).toBe("0")
  const copilot = COPILOT.launch(cwd, BARE)
  expect(Object.hasOwn(copilot.env, "COPILOT_ALLOW_ALL")).toBe(true)
  expect(copilot.env["COPILOT_ALLOW_ALL"]).toBeUndefined()
})

test("our instructions go in each agent's own place and leave with the process", async () => {
  const { kind, launches, sent } = fake(COPILOT)
  const agent = await kind.start(optionsIn(project(), { instructions: ["A NOTE"] }))
  await agent.send(promptOf("one"))
  const folder = launches[0]?.env["COPILOT_CUSTOM_INSTRUCTIONS_DIRS"] ?? ""
  const file = join(folder, ".github/instructions/yellowcode.instructions.md")
  expect(readFileSync(file, "utf8")).toStartWith('---\napplyTo: "**"\n---\n')
  expect(readFileSync(file, "utf8")).toContain("A NOTE")
  expect(JSON.stringify(sent)).not.toContain("A NOTE")
  await agent.close()
  await settle()
  expect(existsSync(folder)).toBe(false)

  const grok = fake(GROK)
  const other = await grok.kind.start(optionsIn(project(), { instructions: ["A NOTE"] }))
  const opened = grok.sent.find((one) => one["method"] === "session/new")
  expect(stringAt(opened, "params", "_meta", "rules")).toContain("A NOTE")
  await other.close()
})

const steering = (id: string): Prompt => ({ ...promptOf(id), delivery: "steer" })

test("a message goes into the running turn where the agent takes it, and waits where it does not", async () => {
  for (const [profile, method, yes, no] of [
    [COPILOT, "_session/steering", { outcome: "injected" }, { outcome: "promptRequired" }],
    [GROK, "_x.ai/interject", { result: { status: "queued" } }, {}],
  ] as const) {
    const taken = fake(profile, { [method]: { result: yes } })
    // oxlint-disable-next-line no-await-in-loop -- one agent after the other
    const agent = await taken.kind.start(optionsIn(project()))
    const events = eventsOf(agent)
    // oxlint-disable-next-line no-await-in-loop
    await agent.send(promptOf("one"))
    void agent.send(steering("two"))
    // oxlint-disable-next-line no-await-in-loop
    await settle()
    expect(taken.sent.at(-1)).toMatchObject({ method })
    expect(taken.texts()).toEqual(["one"])
    expect(events.flatMap((one) => (one.type === "turn.step" ? one.prompts : []))).toEqual(["two"])
    void agent.send(steering("/compact"))
    taken.end(0)
    // oxlint-disable-next-line no-await-in-loop
    await settle()
    expect(taken.texts()).toEqual(["one", "/compact"])
    // oxlint-disable-next-line no-await-in-loop
    await agent.close()

    const refused = fake(profile, { [method]: { result: no } })
    // oxlint-disable-next-line no-await-in-loop
    const other = await refused.kind.start(optionsIn(project()))
    // oxlint-disable-next-line no-await-in-loop
    await other.send(promptOf("one"))
    void other.send(steering("two"))
    // oxlint-disable-next-line no-await-in-loop
    await settle()
    refused.end(0)
    // oxlint-disable-next-line no-await-in-loop
    await settle()
    expect(refused.texts()).toEqual(["one", "two"])
    // oxlint-disable-next-line no-await-in-loop
    await other.close()
  }
})

test("a turn Grok starts by itself can be stopped, and messages wait for its end", async () => {
  const { kind, push, sent, texts } = fake(GROK)
  const agent = await kind.start(optionsIn(project()))
  const events = eventsOf(agent)
  push({ method: "_x.ai/queue/changed", params: { sessionId: "s1", entries: [], runningPromptId: "wake" } })
  const chunk = { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "the build is done" } }
  push({ method: "session/update", params: { sessionId: "s1", update: chunk } })
  await settle()
  void agent.send(promptOf("one"))
  expect(await agent.interrupt()).toEqual({ ok: true, note: null })
  expect(sent.at(-1)).toMatchObject({ method: "session/cancel" })
  const update = { sessionUpdate: "turn_completed", stop_reason: "cancelled" }
  push({ method: "_x.ai/session_notification", params: { sessionId: "s1", update } })
  await settle()
  expect(events.flatMap((one) => (one.type === "turn.end" ? [one.interrupted] : []))).toEqual([true])
  expect(texts()).toEqual(["one"])
  await agent.close()
})

test("a name Copilot takes only as a command waits for the turn, and its answer is no part of the chat", async () => {
  const { kind, push, texts, end } = fake(COPILOT)
  const agent = await kind.start(optionsIn(project()))
  const events = eventsOf(agent)
  await agent.send(promptOf("one"))
  expect(await agent.rename("My name")).toEqual({ ok: true, note: null })
  expect(texts()).toEqual(["one"])
  end(0)
  await settle()
  expect(texts()).toEqual(["one", "/rename My name"])
  const chunk = { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Session renamed" } }
  push({ method: "session/update", params: { sessionId: "s1", update: chunk } })
  void agent.send(promptOf("two"))
  await settle()
  expect(texts()).toHaveLength(2)
  end(1)
  await settle()
  expect(texts()).toEqual(["one", "/rename My name", "two"])
  expect(events.some((one) => one.type === "text.start")).toBe(false)
  await agent.close()
})

test("the start goes on in the mode it was asked for, and fails rather than run in a wider one", async () => {
  const modes = { currentModeId: "default", availableModes: [{ id: "default" }, { id: "plan" }] }
  const session = { result: { sessionId: "s1", modes } }
  const good = fake(GROK, { "session/new": session, "session/set_mode": { result: {} } })
  const agent = await good.kind.start(optionsIn(project(), { mode: "plan" }))
  expect(good.sent.at(-1)).not.toMatchObject({ method: "session/prompt" })
  const asked = good.sent.find((one) => one["method"] === "session/set_mode")
  expect(asked).toMatchObject({ params: { modeId: "plan" } })
  await agent.close()
  const error = { error: { code: -32602, message: "no" } }
  const bad = fake(GROK, { "session/new": session, "session/set_mode": error })
  expect(await bad.kind.start(optionsIn(project(), { mode: "plan" })).then(() => "started", String)).toContain("no")
})

const methods = (sent: Message[]) => sent.map((one) => stringAt(one, "method") ?? "")

const copy = () => ({ textFor: () => "THE CONVERSATION", images: [] })

test("a rewind on Grok goes back in the session itself, right before the next message", async () => {
  const points = [
    { prompt_index: 0, prompt_preview: "one" },
    { prompt_index: 1, prompt_preview: "two" },
  ]
  const run = fake(GROK, {
    "_x.ai/rewind/points": { result: { rewind_points: points } },
    "_x.ai/rewind/execute": { result: { success: true } },
  })
  const agent = await run.kind.start(optionsIn(project()))
  for (const [index, id] of ["one", "two"].entries()) {
    // oxlint-disable-next-line no-await-in-loop -- one turn after the other
    await agent.send(promptOf(id))
    run.end(index)
    // oxlint-disable-next-line no-await-in-loop
    await settle()
  }
  expect(await agent.cut("two")).toEqual({ ok: true, note: null })
  await agent.undoCut()
  expect(await agent.goBack(copy)).toEqual({ ok: true, note: null })
  expect(methods(run.sent)).not.toContain("_x.ai/rewind/execute")
  await agent.cut("two")
  expect(await agent.goBack(copy)).toEqual({ ok: true, note: null })
  const asked = run.sent.find((one) => one["method"] === "_x.ai/rewind/execute")
  expect(asked).toMatchObject({ params: { sessionId: "s1", targetPromptIndex: 1, force: true } })
  expect(await agent.cut("two")).toMatchObject({ ok: false })
  await agent.send(promptOf("three"))
  expect(run.texts()).toEqual(["one", "two", "three"])
  await agent.close()
})

test("a rewind Grok refuses keeps the message back", async () => {
  const points = { result: { rewind_points: [{ prompt_index: 0, prompt_preview: "one" }] } }
  const run = fake(GROK, { "_x.ai/rewind/points": points, "_x.ai/rewind/execute": { result: { success: false } } })
  const agent = await run.kind.start(optionsIn(project()))
  await agent.send(promptOf("one"))
  run.end(0)
  await settle()
  await agent.cut("one")
  expect(await agent.send(promptOf("two"))).toEqual({ ok: false, problem: "Grok did not go back" })
  expect(run.texts()).toEqual(["one"])
  await agent.close()
})

test("a rewind on Copilot goes on in a new session, with the conversation as text ahead of the message", async () => {
  const run = fake(COPILOT)
  const agent = await run.kind.start(optionsIn(project()))
  const events = eventsOf(agent)
  for (const [index, id] of ["one", "two"].entries()) {
    // oxlint-disable-next-line no-await-in-loop -- one turn after the other
    await agent.send(promptOf(id))
    run.end(index)
    // oxlint-disable-next-line no-await-in-loop
    await settle()
  }
  await agent.cut("two")
  expect(await agent.goBack(copy)).toMatchObject({ ok: true })
  expect(methods(run.sent).filter((method) => method === "session/new")).toHaveLength(2)
  await agent.send(promptOf("three"))
  await settle()
  expect(run.texts().at(-1)).toBe("THE CONVERSATION\n\nthree")
  expect(events.flatMap((one) => (one.type === "user" ? [one.text] : [])).at(-1)).toBe("three")
  expect(notices(events).join()).toContain("this chat continues in a new one")
  // The text has all that came before, so nothing of the message it went ahead of goes along again.
  run.end(2)
  await settle()
  await agent.cut("three")
  expect(await agent.goBack(copy)).toMatchObject({ ok: true })
  await agent.send(promptOf("four"))
  expect(run.texts().at(-1)).toBe("THE CONVERSATION\n\nfour")
  await agent.close()
})

test("after a crash the same session goes on in a new process, in the mode it was in", async () => {
  const modes = { currentModeId: "default", availableModes: [{ id: "default" }, { id: "plan" }] }
  const run = fake(GROK, {
    "session/new": { result: { sessionId: "s1", modes } },
    "session/load": { result: { modes } },
    "session/set_mode": { result: {} },
  })
  const agent = await run.kind.start(optionsIn(project()))
  const events = eventsOf(agent)
  expect(await agent.restart({ mode: null, defaultMode: null, thinking: false })).toMatchObject({ ok: false })
  await agent.send(promptOf("one"))
  await agent.setMode("plan")
  run.die()
  await settle()
  const from = run.sent.length
  expect(await agent.restart({ mode: null, defaultMode: null, thinking: false })).toEqual({ ok: true, note: null })
  await settle()
  const again = run.sent.slice(from)
  expect(again.find((one) => one["method"] === "session/load")).toMatchObject({ params: { sessionId: "s1" } })
  expect(again.find((one) => one["method"] === "session/set_mode")).toMatchObject({ params: { modeId: "plan" } })
  expect(events.findLast((one) => one.type === "mode")).toMatchObject({ mode: "plan" })
  expect(await agent.send(promptOf("two"))).toEqual({ ok: true, note: null })
  await agent.close()
})

test("a session without our hook shows the mode that holds in it, and a copy that would lose the hook goes as text", async () => {
  const mode = { id: "accept-edits", label: "accept edits", description: "", kind: "edits" as const }
  const profile: Profile = { ...GROK, unbound: () => ({ mode, notice: "not asked here" }) }
  const run = fake(profile, { "session/load": { result: {} } })
  const resume = { ref: { agent: "grok", id: "elsewhere" }, fork: false, at: null }
  const agent = await run.kind.start(optionsIn(project(), { resume }))
  const events = eventsOf(agent)
  await settle()
  expect(events.findLast((one) => one.type === "mode")).toMatchObject({ mode: "accept-edits" })
  expect(notices(events)).toEqual(["not asked here"])
  await agent.close()

  const copied = fake(profile)
  const options = { ...optionsIn(project(), { resume: { ...resume, fork: true } }) }
  const other = await copied.kind.start({ ...options, copy })
  await other.send(promptOf("one"))
  expect(copied.texts()).toEqual(["THE CONVERSATION\n\none"])
  expect(methods(copied.sent)).not.toContain("_x.ai/session/fork")
  await other.close()
})

const withHome = async (name: "COPILOT_HOME" | "GROK_HOME", files: Record<string, string>, run: () => unknown) => {
  const before = process.env[name]
  const home = realpathSync(mkdtempSync(join(tmpdir(), "acp-home-")))
  for (const [file, text] of Object.entries(files)) writeFileSync(join(home, file), text)
  process.env[name] = home
  try {
    await run()
  } finally {
    if (before === undefined) delete process.env[name]
    else process.env[name] = before
  }
}

test("the user's own servers that start a program do not run in a folder without a yes", async () => {
  const mcpServers = { local: { command: "npx", args: ["docs"] }, remote: { type: "http", url: "https://x.invalid" } }
  await withHome("COPILOT_HOME", { "mcp-config.json": JSON.stringify({ mcpServers }) }, () => {
    const cwd = project()
    const on = { ...BARE, ownServers: true, ownPlugins: true }
    const off = () => COPILOT.launch(cwd, on).args.filter((arg) => arg.startsWith("--disable-mcp-server"))
    expect(off()).toEqual(["--disable-mcp-server=local"])
    recordFolder(cwd, true)
    expect(off()).toEqual([])
    // One of Copilot's own wins over ours of the same name, so it goes and ours gets another.
    const shared = { ...on, servers: [{ name: "Local", command: "other", args: [], env: {} }] }
    expect(COPILOT.launch(cwd, shared)).toMatchObject({
      args: ["--acp", "--stdio", "--disable-mcp-server=local"],
      servers: [{ name: "Local-shared" }],
      replaced: [{ name: "Local", different: true }],
    })
  })
  // Grok has no switch for its own, so it does not start.
  await withHome("GROK_HOME", { "config.toml": '[mcp_servers.local]\ncommand = "npx"\n' }, () => {
    const cwd = project()
    expect(GROK.gate(cwd)).toMatchObject({ holds: "start", trust: "new" })
    recordFolder(cwd, false)
    expect(GROK.gate(cwd)).toMatchObject({ holds: "start", trust: "refused" })
    recordFolder(cwd, true)
    expect(GROK.gate(cwd)).toBeNull()
  })
  await withHome("GROK_HOME", { "config.toml": '[mcp_servers.remote]\nurl = "https://x.invalid"\n' }, () => {
    expect(GROK.gate(project())).toBeNull()
  })
})

const nothing = () => Promise.resolve({ text: "", error: false })

test("a call is let through unasked only when the agent says it is of a server of ours", async () => {
  const { kind, push, sent } = fake(COPILOT)
  const remember = { server: "yellowcode-memory", name: "remember", description: "", inputSchema: {} }
  const agent = await kind.start(
    optionsIn(project(), { clientTools: [{ ...remember, annotations: null, run: nothing }] }),
  )
  const events = eventsOf(agent)
  await agent.send(promptOf("one"))
  const asks = (id: number, toolCallId: string, title: string, asked = title) => {
    const call = { toolCallId, title: asked, kind: "other", rawInput: { description: title } }
    const update = { ...call, title, sessionUpdate: "tool_call" }
    push({ method: "session/update", params: { sessionId: "s1", update } })
    const options = [
      { optionId: "a", kind: "allow_once" },
      { optionId: "n", kind: "reject_once" },
    ]
    push({ id, method: "session/request_permission", params: { sessionId: "s1", toolCall: call, options } })
  }
  const data = { toolCallId: "c1", mcpServerName: "yellowcode-memory", mcpToolName: "remember" }
  push({
    method: "github.com/copilot/sessionEvent",
    params: { sessionId: "s1", type: "tool.execution_start", data },
  })
  asks(9, "c1", "What the user likes")
  // Copilot shows a call's own description as its title, and the model writes that.
  asks(10, "c2", "yellowcode-memory-remember")
  asks(11, "c3", "yellowcode-memory-remember", "remember")
  asks(12, "c4", "yellowcode-ask", "ask")
  await settle()
  expect(sent.find((one) => one["id"] === 9)).toMatchObject({ result: { outcome: { optionId: "a" } } })
  for (const id of [10, 11, 12]) expect(sent.find((one) => one["id"] === id)).toBeUndefined()
  expect(events.filter((one) => one.type === "ask.open")).toHaveLength(3)
  await agent.close()
})

test("while Grok may not start in the project, nothing opens one of its sessions", async () => {
  let held = false
  const gate: Profile["gate"] = () => (held ? { holds: "start", trust: "refused", refusal: "off here" } : null)
  const run = fake({ ...GROK, gate }, { "session/load": { result: {} } })
  const { kind } = run
  const agent = await kind.start(optionsIn(project()))
  await agent.send(promptOf("one"))
  held = true
  run.die()
  await settle()
  run.sent.length = 0
  const ref = { agent: "grok", id: "s1" }
  expect(await kind.history(ref, null).then(() => "read", String)).toContain("Grok stays off here · /trust changes it")
  const told: string[] = []
  const found = {
    hit: () => told.push("hit"),
    done: () => told.push("done"),
    skipped: (why: string) => told.push(why),
  }
  await kind.search?.("word", [ref], new AbortController().signal, found)
  expect(told).toEqual(["Grok's sessions were not searched, as it stays off here · /trust changes it", "done"])
  // As after a crash, with a no since.
  expect(await agent.restart({ mode: null, defaultMode: null, thinking: false })).toMatchObject({
    ok: false,
    problem: "off here",
  })
  const opens = new Set(["session/new", "session/load", "session/resume", "_x.ai/session/fork"])
  expect(methods(run.sent).filter((method) => opens.has(method))).toEqual([])
  held = false
  await kind.history(ref, null)
  expect(methods(run.sent)).toContain("session/load")
})

test("a Grok ask says where its command runs, and a lasting yes holds for that folder alone", async () => {
  const cwd = project()
  const other = project()
  const home = realpathSync(mkdtempSync(join(tmpdir(), "acp-grok-")))
  const record = join(home, "agent-host/projects/p/agent-transcripts/s1")
  mkdirSync(record, { recursive: true })
  const { kind, push, sent } = fake(GROK)
  const agent = await kind.start(optionsIn(cwd))
  const events = eventsOf(agent)
  await agent.send(promptOf("one"))
  const update = (more: object) =>
    push({
      method: "session/update",
      params: { sessionId: "s1", update: { sessionUpdate: "tool_call_update", ...more } },
    })
  let made = 0
  // Asks about the command, answers with a lasting yes where there is one, and runs it in `ran`.
  async function asked(command: string, ran: string, named?: object) {
    const toolCallId = `c${++made}`
    const meta = { "x.ai/tool": { name: "run_terminal_command" } }
    const call = { toolCallId, title: "run", kind: "execute", rawInput: { command }, _meta: meta }
    if (named) {
      const content = [{ type: "tool_use", id: toolCallId, name: "Shell", input: { command, ...named } }]
      writeFileSync(join(record, "s1.jsonl"), `${JSON.stringify({ role: "assistant", message: { content } })}\n`)
    }
    const options = ["allow_always", "allow_once", "reject_once"].map((one) => ({ optionId: one, kind: one }))
    const before = events.length
    push({ id: 100 + made, method: "session/request_permission", params: { sessionId: "s1", toolCall: call, options } })
    await settle()
    const open = events.slice(before).find((one) => one.type === "ask.open")
    const lasting = open?.ask.options.some(({ id }) => id === "always") === true
    if (open) await agent.answer(open.ask.id, { type: "option", option: lasting ? "always" : "yes", note: null })
    // Grok's own lasting yes would hold in every folder.
    expect(sent.find((one) => one["id"] === 100 + made)).toMatchObject({
      result: { outcome: { optionId: "allow_once" } },
    })
    const rawOutput = { current_dir: ran, exit_code: 0 }
    update({ toolCallId, status: "in_progress", rawOutput })
    update({ toolCallId, status: "completed", rawOutput })
    await settle()
    return open ? [open.ask.folder ?? "here", lasting] : "not asked"
  }
  const unknown = ["a folder Grok does not tell", false]
  await withHome("GROK_HOME", {}, async () => {
    process.env["GROK_HOME"] = home
    expect(await asked("rm -f ./*", cwd)).toEqual(unknown)
    expect(await asked("rm -f ./*", cwd, {})).toEqual(["here", true])
    expect(await asked("rm -f ./*", cwd, { working_directory: cwd })).toBe("not asked")
    expect(await asked("rm -f ./*", other, { working_directory: other })).toEqual([other, false])
    // The shell stays there.
    expect(await asked("rm -f ./*", other, {})).toEqual([other, false])
    expect(await asked("rm -f ./*", other, { cwd })).toEqual(unknown)
    expect(await asked(`cd ${cwd}`, other, {})).toEqual([other, false])
    expect(await asked("rm -f ./*", cwd, {})).toEqual(unknown)
    expect(await asked("rm -f ./*", cwd, {})).toBe("not asked")
  })
  await agent.close()
})

const FX_MODES = {
  currentModeId: "ask",
  availableModes: [{ id: "auto" }, { id: "ask" }, { id: "full-access" }],
}
const fxUpdate = (update: object) => ({ method: "session/update", params: { sessionId: "s1", update } })
const fxTook = (text: string) =>
  fxUpdate({
    sessionUpdate: "user_message_chunk",
    content: { type: "text", text },
    _meta: { fx: { steering: { requestId: 3 } } },
  })

test("another fx, which views JSON, is not taken for the agent", () => {
  expect(["0.0.21\n", "40.0.2\n", "v1.0.0"].map((printed) => FX.version(printed))).toEqual(["0.0.21", null, null])
})

// fx keeps a mode switched to in a session for the user's own sessions too, one that asks nothing among them.
test("fx gets another mode by a new start alone, once the turn is over", async () => {
  const run = fake(FX, {
    "session/new": { result: { sessionId: "s1", modes: FX_MODES } },
    "session/load": { result: { modes: { ...FX_MODES, currentModeId: "full-access" } } },
  })
  const agent = await run.kind.start(optionsIn(project()))
  const events = eventsOf(agent)
  await agent.send(promptOf("one"))
  const switched = agent.setMode("allow-all")
  void agent.send(promptOf("two"))
  await settle()
  expect(run.launches).toHaveLength(1)
  run.end(0)
  expect(await switched).toEqual({ ok: true, note: null })
  await settle()
  expect(run.launches.map(({ args }) => args.at(-1))).toEqual(["ask", "full-access"])
  expect(events.findLast((one) => one.type === "mode")).toMatchObject({ mode: "allow-all" })
  expect(methods(run.sent)).toContain("session/load")
  expect(methods(run.sent)).not.toContain("session/set_mode")
  expect(run.texts()).toEqual(["one", "two"])
  await agent.close()
})

test("a message for fx's running turn goes into it, waits, or gets a turn of its own", async () => {
  const run = fake(FX)
  const agent = await run.kind.start(optionsIn(project()))
  const events = eventsOf(agent)
  const steps = () => events.flatMap((one) => (one.type === "turn.step" ? one.prompts : []))
  const opened = () => events.flatMap((one) => (one.type === "turn.open" ? one.prompts : []))
  await agent.send(promptOf("one"))
  void agent.send(steering("two"))
  await settle()
  expect(steps()).toEqual([])
  run.push(fxTook("two"))
  await settle()
  expect(steps()).toEqual(["two"])
  run.end(0)
  run.end(1)

  // Dropped: it goes out after the turn.
  await settle()
  await agent.send(promptOf("three"))
  void agent.send(steering("four"))
  await settle()
  run.end(2)
  run.end(3)
  await settle()
  expect(run.texts()).toEqual(["one", "two", "three", "four", "four"])

  // The turn was over by the time it came, so fx runs it as a prompt, and nothing else goes out until its end.
  void agent.send(steering("five"))
  await settle()
  run.end(4)
  void agent.send(promptOf("six"))
  await settle()
  expect(run.texts()).toHaveLength(6)
  run.push(fxUpdate({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "5" } }))
  await settle()
  expect(opened()).toEqual(["one", "three", "four", "five"])
  run.end(5)
  await settle()
  expect(opened().at(-1)).toBe("six")
  await agent.close()
})

test("a saved fx session is read in the project, as fx moves it to the folder it opens in", async () => {
  const run = fake(FX, { "session/load": { result: {} } })
  await run.kind.history({ agent: "fx", id: "s1" }, null)
  expect(run.sent.find((one) => one["method"] === "session/load")).toMatchObject({ params: { cwd: process.cwd() } })
})

test("a lasting yes for fx's edits leaves out what sets up tools", async () => {
  const run = fake(FX)
  const agent = await run.kind.start(optionsIn(project()))
  const events = eventsOf(agent)
  await agent.send(promptOf("one"))
  const asks = () => events.flatMap((one) => (one.type === "ask.open" ? [one.ask] : []))
  const options = ["allow_once", "allow_always", "reject_once"].map((one) => ({ optionId: one, kind: one }))
  let made = 0
  const writes = async (path: string) => {
    const toolCall = { toolCallId: `c${++made}`, name: "write_file", kind: "edit", rawInput: { path, content: "x" } }
    run.push({ id: 100 + made, method: "session/request_permission", params: { sessionId: "s1", toolCall, options } })
    await settle()
  }
  await writes("a.txt")
  await agent.answer(asks()[0]?.id ?? "", { type: "option", option: "always", note: null })
  await writes("b.txt")
  await writes(".git/hooks/pre-commit")
  expect(asks().map(({ writes: [path = ""] }) => path.split("/").at(-1))).toEqual(["a.txt", "pre-commit"])
  // fx's own would hold for the hooks as well.
  expect(run.sent.filter((one) => "result" in one).map((one) => at(one, "result", "outcome", "optionId"))).toEqual([
    "allow_once",
    "allow_once",
  ])
  await agent.close()
})

// fx opens no session with a server it refuses, and it refuses a program without its full path.
test("a shared server fx would refuse does not keep the session from opening", () => {
  const command = { command: "npx", args: ["docs"], env: {} }
  const servers = [
    { name: "docs", ...command },
    { name: "own", ...command, command: "/bin/docs" },
    { name: "far", url: "http://example.com/mcp", headers: {} },
    { name: "near", url: "http://localhost:1/mcp", headers: {} },
    { name: "old", url: "https://example.com/sse", headers: {}, type: "sse" as const },
  ]
  const launch = FX.launch(project(), { ...BARE, servers })
  expect(launch.servers.map((one) => [one.name, "url" in one ? null : (one.cwd ?? null)])).toEqual([
    ["docs", "."],
    ["own", null],
    ["near", null],
  ])
  expect(launch.held?.map(({ name }) => name)).toEqual(["far", "old"])
})
