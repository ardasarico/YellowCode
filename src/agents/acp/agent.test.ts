import { expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { type Agent, type Prompt, SignInNeeded, type StartOptions } from "../../agent/agent.ts"
import type { AgentEvent } from "../../agent/events.ts"
import { recordTrust } from "../../mcp/trust.ts"
import { findProjectFile, readMcpFile } from "../../mcp/servers.ts"
import { recordFolder } from "../../trust/folder.ts"
import { type Exit, queue, type Transport } from "../codex/transport.ts"
import { acpKind } from "./agent.ts"
import type { Launch, Profile } from "./profile.ts"
import { COPILOT } from "./profiles/copilot.ts"
import { GROK } from "./profiles/grok.ts"
import { isRecord, listAt, stringAt } from "./wire.ts"

type Message = Record<string, unknown>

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
  let messages = queue<unknown>()
  let exit = Promise.withResolvers<Exit>()
  const kind = acpKind(profile, {
    detect: () => Promise.resolve({ installed: true, version: profile.minimum, blocked: null, signedIn: null }),
    spawn(_, launch): Transport {
      launches.push(launch)
      messages = queue<unknown>()
      exit = Promise.withResolvers<Exit>()
      const standard: Record<string, Message> = {
        initialize: { result: { protocolVersion: 1 } },
        "session/new": { result: { sessionId: "s1", modes: { currentModeId: "default" } } },
        ...replies,
      }
      return {
        messages: messages.items,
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
  const kindsOf = events.flatMap((one) =>
    one.type === "lists" ? (one.lists.modes ?? []).map((mode) => mode.kind) : [],
  )
  expect(kindsOf).toEqual(["auto", "bypass"])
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
  const trust = () => GROK.launch(cwd, "").env["GROK_FOLDER_TRUST"]
  expect([GROK.launch(cwd, "").env["GROK_AUTO_PERMISSION_MODE"], trust()]).toEqual(["0", "1"])
  expect(GROK.launch(cwd, "").args.slice(0, 2)).toEqual(["--permission-mode", "default"])
  recordFolder(cwd, false)
  expect(trust()).toBe("1")
  recordFolder(cwd, true)
  expect(trust()).toBe("0")
  // Grok would start its servers unasked, so a file without a yes keeps the project's things off.
  writeFileSync(join(cwd, ".mcp.json"), JSON.stringify({ mcpServers: { docs: { command: "npx" } } }))
  expect(trust()).toBe("1")
  recordTrust(readMcpFile(findProjectFile(cwd) ?? ""), true)
  expect(trust()).toBe("0")
  const copilot = COPILOT.launch(cwd, "")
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
