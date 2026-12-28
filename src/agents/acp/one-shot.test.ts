import { afterAll, beforeEach, expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { OneShotOptions } from "../../agent/agent.ts"
import { isRecord } from "../../json.ts"
import { homePath } from "../../paths.ts"
import { createQueue } from "../shared/queue.ts"
import { type Exit, type Transport } from "../shared/stdio.ts"
import { acpKind } from "./agent.ts"
import { ownFolder } from "./connect.ts"
import { writeKept } from "./kept.ts"
import type { Launch, Profile } from "./profile.ts"
import { COPILOT } from "./profiles/copilot.ts"
import { GROK } from "./profiles/grok.ts"
import { at, listAt, stringAt } from "./wire.ts"

type Message = Record<string, unknown>

// Neither agent's real config is read.
for (const name of ["COPILOT_HOME", "GROK_HOME"]) process.env[name] = join(tmpdir(), "acp-no-home")

// A home of its own for each test, so nothing has to be cleared between them.
const temp = (name: string) => realpathSync(mkdtempSync(join(tmpdir(), name)))
const homeBefore = process.env["YELLOWCODE_HOME"]
beforeEach(() => {
  process.env["YELLOWCODE_HOME"] = temp("acp-one-home-")
})
afterAll(() => {
  if (homeBefore === undefined) delete process.env["YELLOWCODE_HOME"]
  else process.env["YELLOWCODE_HOME"] = homeBefore
})
const notes = () => {
  const folder = homePath("acp-prompts")
  return existsSync(folder) ? readdirSync(folder) : []
}

const project = () => {
  const cwd = temp("acp-one-")
  mkdirSync(join(cwd, ".git"))
  return cwd
}

const say = (sessionId: string, text: string): Message => ({
  method: "session/update",
  params: { sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } } },
})

type Push = (message: Message) => void

// An agent that makes the session "side", and answers a prompt in it with what `during` pushes.
function fake(profile: Profile, during: (push: Push, id: unknown) => void) {
  const sent: Message[] = []
  const spawned: { cwd: string; launch: Launch }[] = []
  let closed = 0
  const replies: Record<string, unknown> = {
    initialize: { protocolVersion: 1 },
    "session/new": { sessionId: "side" },
    "_x.ai/session/fork": { newSessionId: "side" },
    "_x.ai/session/delete": { success: true },
    "session/load": {},
    "session/set_mode": {},
    "session/list": { sessions: [{ sessionId: "side", title: "mine" }] },
  }
  const kind = acpKind(profile, {
    detect: () => Promise.resolve({ installed: true, version: profile.minimum, blocked: null, signedIn: null }),
    spawn(cwd, launch): Transport {
      spawned.push({ cwd, launch })
      const messages = createQueue<unknown>()
      const exit = Promise.withResolvers<Exit>()
      const push: Push = (message) => messages.push({ jsonrpc: "2.0", ...message })
      return {
        messages,
        send(message) {
          if (!isRecord(message)) return
          sent.push(message)
          const { id } = message
          const method = stringAt(message, "method") ?? ""
          const text = stringAt(listAt(message, "params", "prompt")[0], "text") ?? ""
          if (method === "session/prompt" && !text.startsWith("/")) during(push, id)
          else if (method === "session/prompt") push({ id, result: { stopReason: "end_turn" } })
          else if (method in replies) push({ id, result: replies[method] })
        },
        exited: exit.promise,
        close() {
          closed++
          messages.end()
          exit.resolve({ code: 0, signal: null })
          return Promise.resolve()
        },
      }
    },
  })
  return {
    kind,
    sent,
    spawned,
    ask: (options: OneShotOptions, cwd = project()) => kind.oneShot?.("why?", cwd, options),
    deleted: () =>
      sent.filter((one) => one["method"] === "_x.ai/session/delete").map((one) => stringAt(one, "params", "sessionId")),
    running: () => spawned.length - closed,
  }
}

const about = (profile: Profile): OneShotOptions => ({
  from: { agent: profile.id, id: "running" },
  copy: () => ({ textFor: () => "the conversation", images: [] }),
})

test.each([COPILOT, GROK])("nothing $name asks for gets a yes, and no project folder is opened", async (profile) => {
  const calls = [
    { title: "Edit a file", kind: "edit" },
    { title: "Run rm", kind: "execute", rawInput: { command: "rm x" } },
    { title: "yellowcode-agents-run", kind: "other", rawInput: { tool_name: "yellowcode-agents__run" } },
  ]
  const { ask, sent, spawned, running } = fake(profile, (push, id) => {
    for (const [index, call] of calls.entries())
      push({
        id: 100 + index,
        method: "session/request_permission",
        params: {
          sessionId: "side",
          toolCall: { toolCallId: `c${index}`, ...call },
          options: ["allow_once", "allow_always", "reject_once"].map((kind) => ({ optionId: kind, kind })),
        },
      })
    push({ id: 200, method: "_x.ai/exit_plan_mode", params: { planContent: "p" } })
    push({ id: 201, method: "elicitation/create", params: { mode: "form", message: "?", requestedSchema: {} } })
    push(say("side", "because"))
    push({ id, result: { stopReason: "end_turn" } })
  })
  expect(await ask(about(profile))).toBe("because")
  const answers = sent.filter((one) => !("method" in one))
  expect(answers.map((one) => stringAt(one, "result", "outcome", "optionId")).slice(0, 3)).toEqual(
    calls.map(() => "reject_once"),
  )
  expect(answers).toHaveLength(5)
  expect(JSON.stringify(answers)).not.toMatch(/accept|approved|allow/)
  expect(spawned.map((one) => one.cwd)).toEqual([ownFolder()])
  const opened = sent.flatMap((one) => [at(one, "params", "cwd"), at(one, "params", "newCwd")]).filter(Boolean)
  expect(new Set(opened)).toEqual(new Set([ownFolder()]))
  expect(running()).toBe(0)
})

test("each starts with no tool allowed", () => {
  const grok = GROK.oneShot?.launch(ownFolder())
  expect(grok?.args.join(" ")).toContain("--deny * agent")
  expect(grok?.env).toMatchObject({ GROK_FOLDER_TRUST: "1", GROK_WORKFLOWS: "0", GROK_CLAUDE_MCPS_ENABLED: "0" })
  const copilot = COPILOT.oneShot?.launch(ownFolder())
  for (const one of ["--available-tools=view", "--excluded-tools=view", "--deny-tool=shell", "--deny-tool=write"])
    expect(copilot?.args).toContain(one)
  expect(copilot?.env).toHaveProperty("COPILOT_ALLOW_ALL", undefined)
})

const ENDS: [string, OneShotOptions, (push: Push, id: unknown) => void][] = [
  ["an answer", {}, (push, id) => push({ id, result: { stopReason: "end_turn" } })],
  ["an error", {}, (push, id) => push({ id, error: { code: -1, message: "no" } })],
  ["the time limit", { timeoutMs: 30 }, () => {}],
  ["a quit", {}, () => {}],
]
test.each(ENDS)("Grok's copy goes after %s", async (name, options, during) => {
  const { kind, ask, sent, deleted, running } = fake(GROK, during)
  const answered = ask({ ...about(GROK), ...options })
  if (name === "a quit") {
    // oxlint-disable-next-line no-await-in-loop -- until it is asked
    while (!sent.some((one) => one["method"] === "session/prompt")) await Bun.sleep(1)
    await kind.stopOneShots?.()
  }
  expect(await answered).toBeNull()
  expect(deleted()).toEqual(["side"])
  expect(running()).toBe(0)
  expect(notes()).toEqual([])
})

test("a copy that a killed YellowCode left goes at the next start, one still in use stays", async () => {
  const { kind, deleted } = fake(GROK, () => {})
  const ours = { binds: null, prompts: [], hidden: true }
  const gone = Bun.spawn(["true"])
  await gone.exited
  writeKept("left", { ...ours, once: { agent: "grok", pid: gone.pid } })
  writeKept("used", { ...ours, once: { agent: "grok", pid: process.pid } })
  const agent = await kind.start({
    cwd: project(),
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
  })
  // oxlint-disable-next-line no-await-in-loop -- until the sweep is through
  while (notes().includes("left.json")) await Bun.sleep(1)
  await agent.close()
  expect(deleted()).toEqual(["left"])
  expect(notes()).toContain("used.json")
})

test("Copilot is asked in a new session with the conversation as text, which no list shows", async () => {
  const { ask, sent } = fake(COPILOT, (push, id) => {
    push(say("side", "plum"))
    push({ id, result: { stopReason: "end_turn" } })
  })
  expect(await ask(about(COPILOT))).toBe("plum")
  const texts = sent.flatMap((one) => stringAt(listAt(one, "params", "prompt")[0], "text") ?? [])
  expect(texts).toEqual(["/rename YellowCode side request", "the conversation\n\nwhy?"])
  // As another YellowCode sees it later.
  expect(await fake(COPILOT, () => {}).kind.sessions(project())).toEqual([])
  // Without the conversation there is nothing to ask about.
  expect(await ask({ from: { agent: "copilot", id: "running" } })).toBeNull()
})

test("a folder that waits for its answer gets no process", async () => {
  const cwd = project()
  mkdirSync(join(cwd, ".github/hooks"), { recursive: true })
  writeFileSync(join(cwd, ".github/hooks/x.json"), "{}")
  const { ask, spawned } = fake(COPILOT, () => {})
  expect(await ask(about(COPILOT), cwd)).toBeNull()
  expect(await ask({}, cwd)).toBeNull()
  expect(spawned).toEqual([])
})
