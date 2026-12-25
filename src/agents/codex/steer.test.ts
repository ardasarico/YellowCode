import { afterAll, beforeAll, expect, spyOn, test } from "bun:test"
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { z } from "zod"
import { createAgentDriver, replayAgent } from "../../../tools/codex/agent-driver.ts"
import type { AgentScenario } from "../../../tools/codex/scenario.ts"
import {
  bgShell,
  cut,
  cutElsewhere,
  cutLegacy,
  interrupt,
  queued,
  steer,
  stopAgent,
} from "../../../tools/codex/scenarios/steer.ts"
import type { Prompt } from "../../agent/agent.ts"
import type { AgentEvent } from "../../agent/events.ts"
import { createSession } from "../../session/session.ts"
import { readFixture } from "./fixture.ts"
import { startCodex } from "./agent.ts"
import { replayTransport } from "./replay-transport.ts"
import { createDelivery } from "./steer.ts"
import { type Rpc } from "./transport.ts"
import { RpcError } from "../shared/json-rpc.ts"
import { type Transport } from "../shared/stdio.ts"
import { createQueue } from "../shared/queue.ts"

const ROOT = join(import.meta.dir, "..", "..", "..")
const fixture = (name: string) => readFixture(readFileSync(join(ROOT, "fixtures", "codex", `${name}.jsonl`), "utf8"))

let clock: { mockRestore(): void } | null = null
beforeAll(() => {
  clock = spyOn(Date, "now").mockReturnValue(1_800_000_000_000)
})
afterAll(() => clock?.mockRestore())

const told = <T extends AgentEvent["type"]>(events: AgentEvent[], type: T) =>
  events.filter((event): event is Extract<AgentEvent, { type: T }> => event.type === type)

// The replay checks every request we sent against the recorded one, so a wrong revert or steer fails here.
async function replayed(scenario: AgentScenario) {
  const store = createSession({ starting: true })
  const run = await replayAgent((driver) => scenario.run(driver), fixture(scenario.name), { store })
  expect(run.transports.map((transport) => transport.unused())).toEqual(run.transports.map(() => []))
  const events = run.events.filter((event) => event.type !== "seen")
  const got = `${JSON.stringify({ events, outputs: run.outputs, state: store.state }, null, 2)}\n`
  const golden = join(ROOT, "fixtures", "goldens", "codex", `${scenario.name}.json`)
  if (process.env["UPDATE_CODEX_GOLDENS"] === "1") {
    mkdirSync(join(golden, ".."), { recursive: true })
    writeFileSync(golden, got)
  }
  expect(got).toBe(readFileSync(golden, "utf8"))
  return { events, store, outputs: run.outputs }
}

const queueOf = (store: ReturnType<typeof createSession>) =>
  Object.values(store.state.byId).flatMap((item) => (item.kind === "user" ? [[item.uuid, item.queue]] : []))

test("a steered prompt is taken into the running turn and waits no more", async () => {
  const { events, store } = await replayed(steer)
  expect(told(events, "user.taken").map((event) => event.prompts)).toEqual([["prompt-2"]])
  expect(queueOf(store)).toEqual([
    ["prompt-1", null],
    ["prompt-2", null],
  ])
})

test("a queued prompt runs as a turn of its own once the turn ends", async () => {
  const { events, store } = await replayed(queued)
  expect(told(events, "user.taken").map((event) => event.prompts)).toEqual([["prompt-2"]])
  expect(told(events, "turn.open")).toHaveLength(2)
  expect(queueOf(store).map(([, queue]) => queue)).toEqual([null, null])
})

test("an interrupt stops the turn, its command goes on in the background, and the steered prompt runs next", async () => {
  const { events, store } = await replayed(interrupt)
  expect(told(events, "interrupt").map((event) => event.state)).toEqual(["asked", "answered"])
  expect(told(events, "turn.end").map((event) => event.interrupted)).toEqual([true, false])
  expect(told(events, "task.start").map((event) => [event.kind, event.background])).toEqual([["shell", true]])
  expect(told(events, "user.taken").map((event) => event.prompts)).toEqual([["prompt-2"]])
  expect(told(events, "user.dropped")).toEqual([])
  expect(queueOf(store).map(([, queue]) => queue)).toEqual([null, null])
})

test("our own cuts and reverts tell no cut back, and the reverted thread is listed once by its first prompt", async () => {
  const { events, outputs } = await replayed(cut)
  expect(told(events, "cut")).toEqual([])
  const listed = outputs.flatMap((output) => ("sessions" in output ? output.sessions : []))
  expect(listed.map((entry) => entry.firstPrompt)).toEqual(["VICTOR one"])
})

test("a legacy thread's cut goes on in a copy, and the session names the copy", async () => {
  const { events, outputs } = await replayed(cutLegacy)
  const ids = told(events, "info").map((event) => event.info.id)
  expect(ids).toHaveLength(2)
  expect(ids[0]).not.toBe(ids[1])
  const listed = outputs.flatMap((output) => ("sessions" in output ? output.sessions : []))
  expect(listed.map((entry) => entry.ref.id)).toContain(ids[1] ?? "")
})

test("the copy of a legacy thread is opened with the same config as the thread", async () => {
  const saved = fixture(cutLegacy.name)
  const opened: unknown[] = []
  let spawned = 0
  const driver = createAgentDriver({
    directory: "<root>/project",
    detect: () => Promise.resolve({ installed: true, version: saved.meta.codex, blocked: null, signedIn: null }),
    spawn() {
      const replay = replayTransport(saved, spawned++)
      return {
        ...replay,
        send(message) {
          const parsed = z
            .looseObject({ method: z.string().optional(), params: z.looseObject({}).optional() })
            .parse(message)
          const { method, params } = parsed
          if (method !== "thread/resume" && method !== "thread/fork") return replay.send(message)
          const { config, ...recorded } = params ?? {}
          opened.push([method, config])
          return replay.send({ ...parsed, params: recorded })
        },
      }
    },
  })
  await cutLegacy.run({ ...driver, start: (resume) => driver.start(resume, { ownPlugins: false }) })
  const config = { "features.plugins": false }
  expect(opened).toEqual([
    ["thread/resume", config],
    ["thread/fork", config],
  ])
})

test("another client's cut names the first prompt it took out", async () => {
  const { events } = await replayed(cutElsewhere)
  expect(told(events, "cut").map((event) => event.before)).toEqual(["prompt-2"])
})

test("a command left running is a background shell the user can stop", async () => {
  const { events } = await replayed(bgShell)
  const [start] = told(events, "task.start")
  expect([start?.kind, start?.background]).toEqual(["shell", true])
  expect(told(events, "task.stopping").map((event) => event.id)).toEqual([start?.id ?? ""])
  expect(told(events, "task.end").map((event) => [event.state, event.report?.stoppedByUser])).toEqual([
    ["stopped", true],
  ])
})

test("a stopped subagent ends stopped by the user", async () => {
  const { events } = await replayed(stopAgent)
  expect(told(events, "task.end").map((event) => [event.state, event.report?.stoppedByUser])).toEqual([
    ["stopped", true],
  ])
})

const prompt = (id: string): Prompt => ({
  id,
  text: "more",
  images: [],
  command: null,
  to: null,
  delivery: "steer",
  kept: [],
  context: null,
  shells: [],
})

// A turn that ends while the steer is on its way leaves nothing to steer; the prompt starts a turn of its own.
test("a steer refused because the turn ended starts a turn", async () => {
  const sent: string[] = []
  const rpc: Rpc = {
    request(method) {
      sent.push(method)
      if (method === "turn/steer") return Promise.reject(new RpcError(method, -32600, "no active turn to steer"))
      return Promise.resolve({})
    },
    notify() {},
    respond() {},
    fail() {},
    incoming: (async function* () {})(),
    exited: new Promise(() => {}),
    close: () => Promise.resolve(),
  }
  const delivery = createDelivery({ rpc: () => rpc, thread: () => "thread", running: () => "turn" })
  await delivery.send(prompt("p1"), [], "none")
  expect(sent).toEqual(["turn/steer", "turn/start"])
})

test("a turn's end that comes before the steer's refusal does not drop the prompt", async () => {
  const sent: string[] = []
  const refuse = Promise.withResolvers<never>()
  const rpc: Rpc = {
    request(method) {
      sent.push(method)
      return method === "turn/steer" ? refuse.promise : Promise.resolve({})
    },
    notify() {},
    respond() {},
    fail() {},
    incoming: (async function* () {})(),
    exited: new Promise(() => {}),
    close: () => Promise.resolve(),
  }
  const delivery = createDelivery({ rpc: () => rpc, thread: () => "thread", running: () => "turn" })
  const sending = delivery.send(prompt("p1"), [], "none")
  expect(await delivery.turnEnded(false, 0)).toEqual([])
  refuse.reject(new RpcError("turn/steer", -32600, "no active turn to steer"))
  await sending
  expect(sent).toEqual(["turn/steer", "turn/start"])
})

const model = (id: string) => ({
  id,
  displayName: id,
  description: "",
  hidden: false,
  supportedReasoningEfforts: [],
  defaultReasoningEffort: "medium",
  inputModalities: ["text"],
  isDefault: false,
})

// An app-server whose answers come a tick later, keeping the methods asked in order.
function server(
  access: object = { approvalPolicy: "on-request", sandbox: { type: "readOnly" } },
): Transport & { asked: string[]; say(message: unknown): void } {
  const messages = createQueue<unknown>()
  const asked: string[] = []
  const thread = { id: "t1", preview: "", createdAt: 0, updatedAt: 0, status: { type: "idle" }, cwd: "/w", turns: [] }
  const results: Record<string, unknown> = {
    initialize: { userAgent: "yellowcode/0.165.0", codexHome: "/h" },
    "account/read": { account: null, requiresOpenaiAuth: false },
    "thread/start": {
      thread,
      model: "old",
      modelProvider: "mock",
      cwd: "/w",
      ...access,
    },
    "model/list": { data: [model("old"), model("new")], nextCursor: null },
    "turn/start": { turn: { id: "turn-1", items: [], status: "inProgress" } },
  }
  return {
    asked,
    say: (message) => messages.push(message),
    messages: messages,
    send(message) {
      const { id, method } = z.looseObject({ id: z.number().optional(), method: z.string().optional() }).parse(message)
      if (id === undefined || method === undefined) return
      asked.push(method)
      setTimeout(() => messages.push({ id, result: results[method] ?? {} }), 1)
    },
    exited: new Promise(() => undefined),
    close: () => Promise.resolve(messages.end()),
  }
}

test("a message sent right after a model or effort pick goes out after the change", async () => {
  const transport = server()
  const agent = await startCodex(
    {
      cwd: "/w",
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
    },
    {
      detect: () => Promise.resolve({ installed: true, version: "0.165.0", blocked: null, signedIn: null }),
      spawn: () => transport,
      appVersion: "0.0.0",
      trusted: () => true,
    },
  )
  const picked = agent.setModel({ provider: "mock", id: "new" })
  const sent = agent.send({
    id: "p1",
    text: "hi",
    images: [],
    command: null,
    to: null,
    delivery: "steer",
    kept: [],
    context: null,
    shells: [],
  })
  await Promise.all([picked, sent])
  const order = transport.asked.filter((method) => method === "thread/settings/update" || method === "turn/start")
  expect(order).toEqual(["thread/settings/update", "turn/start"])
  await agent.close()
})

// Codex keeps the access with the thread, so what Plan takes away has to come back just as it was, and no wider.
test("Plan reads only and gives back the access from before it, on the way out and on closing", async () => {
  const roots = { type: "workspaceWrite", writableRoots: ["/more"], networkAccess: false }
  const transport = server({ approvalPolicy: "untrusted", sandbox: roots })
  const sent: unknown[] = []
  const agent = await startCodex(
    {
      cwd: "/w",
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
    },
    {
      detect: () => Promise.resolve({ installed: true, version: "0.165.0", blocked: null, signedIn: null }),
      spawn: () => ({
        ...transport,
        send: (message) => {
          sent.push(message)
          transport.send(message)
        },
      }),
      appVersion: "0.0.0",
      trusted: () => true,
    },
  )
  const change = z.looseObject({
    method: z.literal("thread/settings/update"),
    params: z.looseObject({
      approvalPolicy: z.unknown(),
      sandboxPolicy: z.looseObject({ type: z.string() }),
      collaborationMode: z.looseObject({ mode: z.string() }).optional(),
    }),
  })
  const changes = () =>
    sent.splice(0).flatMap((message) => {
      const { data } = change.safeParse(message)
      return data ? [[data.params.collaborationMode?.mode, data.params.approvalPolicy, data.params.sandboxPolicy]] : []
    })
  const readOnly = { type: "readOnly", networkAccess: false }
  const before = agent.modeBeneath?.() ?? ""
  expect(before).toBe("Default, asks first")

  // The second goes out before Codex has said what the first changed.
  await Promise.all([agent.setMode("plan"), agent.setMode(before)])
  expect(changes()).toEqual([
    ["plan", "on-request", readOnly],
    ["default", "untrusted", roots],
  ])

  // A copy goes on in Plan over the access of the session it was made from.
  await agent.setMode("plan", undefined, "read-only")
  expect(agent.modeBeneath?.()).toBe("read-only")
  await agent.setMode("plan", undefined, before)
  await agent.setMode("read-only")
  expect(changes().map(([mode, , sandbox]) => [mode, sandbox])).toEqual([
    ["plan", readOnly],
    ["default", readOnly],
  ])

  await agent.setMode("auto")
  await agent.setMode("plan")
  changes()
  await agent.close()
  expect(changes()).toMatchObject([[undefined, "on-request", { type: "workspaceWrite", writableRoots: [] }]])
})

const turnNotice = (method: string, id: string, status: string) => ({
  method,
  params: { threadId: "t1", turn: { id, items: [], status } },
})

// Codex answers turn/start before it sends turn/started, so an Esc can come before there is a turn to stop.
test("an Esc before the turn has started stops that turn once it does, and no later one", async () => {
  const transport = server()
  const agent = await startCodex(
    {
      cwd: "/w",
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
    },
    {
      detect: () => Promise.resolve({ installed: true, version: "0.165.0", blocked: null, signedIn: null }),
      spawn: () => transport,
      appVersion: "0.0.0",
      trusted: () => true,
    },
  )
  const events: AgentEvent[] = []
  void (async () => {
    for await (const event of agent.events) events.push(event)
  })()
  const interrupts = () => transport.asked.filter((method) => method === "turn/interrupt")

  await agent.send(prompt("p1"))
  await agent.interrupt()
  expect(interrupts()).toEqual([])
  transport.say(turnNotice("turn/started", "turn-1", "inProgress"))
  await Bun.sleep(10)
  expect(interrupts()).toHaveLength(1)
  transport.say(turnNotice("turn/completed", "turn-1", "interrupted"))
  await Bun.sleep(10)

  await agent.send(prompt("p2"))
  transport.say(turnNotice("turn/started", "turn-2", "inProgress"))
  transport.say(turnNotice("turn/completed", "turn-2", "completed"))
  await Bun.sleep(10)
  expect(interrupts()).toHaveLength(1)
  // With nothing to stop, the chat hears that too.
  await agent.interrupt()
  await Bun.sleep(5)
  expect(events.findLast((event) => event.type === "interrupt")).toMatchObject({ state: "refused" })
  await agent.close()
})
