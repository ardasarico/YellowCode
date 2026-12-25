import { expect, test } from "bun:test"
import { z } from "zod"
import type { StartOptions } from "../../agent/agent.ts"
import type { AgentEvent } from "../../agent/events.ts"
import { opencodeKind, startOpencode, type Deps } from "./agent.ts"
import { OPENCODE } from "./caps.ts"
import type { Clock } from "./sse.ts"
import type { Reply, Request, Transport } from "./transport.ts"

const OPTIONS: StartOptions = {
  cwd: "/work",
  resume: null,
  mode: null,
  defaultMode: null,
  model: null,
  effort: null,
  extraEffort: false,
  ephemeral: false,
  plain: false,
  thinking: false,
  instructions: [],
  skills: [],
  clientTools: [],
  mcpServers: [],
}

const SESSION = {
  id: "ses_1",
  projectID: "p",
  cost: 0,
  tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
  time: { created: 1, updated: 1 },
  location: { directory: "/work" },
}

const ANSWERS: Record<string, unknown> = {
  "POST /api/session": { data: SESSION },
  "GET /api/session/ses_1": { data: SESSION },
  "GET /api/session/ses_1/message": { data: [], cursor: {} },
  "GET /api/session/active": { data: {} },
  "GET /api/session/ses_1/permission": { data: [] },
  "GET /api/session/ses_1/form": { data: [] },
  "DELETE /api/session/ses_1": {},
}

// A service whose stream stays connected until `stop`, giving the frames `send` puts on it; after `stop`, nothing
// answers.
// An answer that is a function is asked each time.
const isAsked = (answer: unknown): answer is (body: unknown) => unknown => typeof answer === "function"

function service(answers = ANSWERS): Transport & { asked: string[]; send(...frames: unknown[]): void; stop(): void } {
  const asked: string[] = []
  const stopped = Promise.withResolvers<void>()
  const queued: unknown[] = []
  let wake = Promise.withResolvers<void>()
  let gone = false
  return {
    asked,
    send(...frames) {
      queued.push(...frames)
      wake.resolve()
    },
    stop() {
      gone = true
      stopped.resolve()
    },
    request(req: Request): Promise<Reply> {
      asked.push(`${req.method} ${req.path}`)
      const found = answers[`${req.method} ${req.path}`]
      const body = isAsked(found) ? found(req.body) : found
      if (gone || body === undefined) return Promise.reject(new Error("opencode: it failed to connect"))
      return Promise.resolve({ status: 200, body })
    },
    async *events() {
      if (gone) throw new Error("opencode: the event stream failed to connect")
      yield { id: "evt_1", type: "server.connected", data: {} }
      for (;;) {
        // oxlint-disable-next-line no-await-in-loop -- waits for the next frames or the end
        await Promise.race([wake.promise, stopped.promise])
        if (gone) return
        wake = Promise.withResolvers<void>()
        yield* queued.splice(0)
      }
    },
    socket: () => Promise.reject(new Error("no socket")),
  }
}

// Time moves only by what the stream waits.
function fakeClock(): Clock {
  let now = 0
  return {
    now: () => now,
    sleep(ms) {
      now += ms
      return Promise.resolve()
    },
  }
}

const deps = (
  transports: Transport[],
  found: Deps["detect"] = () => Promise.resolve({ installed: true, version: "2.2.0", blocked: null, signedIn: null }),
) => {
  const services: string[] = []
  return {
    services,
    deps: {
      detect: found,
      binary: () => "/bin/opencode",
      service(binary: string) {
        services.push(binary)
        return Promise.resolve({ url: "http://127.0.0.1:1" })
      },
      running: () => Promise.resolve(null),
      transport: () => {
        const next = transports.shift()
        if (!next) throw new Error("no transport left")
        return next
      },
      clock: fakeClock(),
      appVersion: "0.0.0",
      readFile: () => Promise.resolve(null),
      mcpRecords: "/nonexistent/yc-records",
      livePids: () => new Set(),
    } satisfies Deps,
  }
}

async function until(events: AsyncIterator<AgentEvent>, type: AgentEvent["type"]): Promise<AgentEvent[]> {
  const seen: AgentEvent[] = []
  for (;;) {
    // oxlint-disable-next-line no-await-in-loop -- reads in order
    const next = await events.next()
    if (next.done) throw new Error(`the events ended before ${type}`)
    seen.push(next.value)
    if (next.value.type === type) return seen
  }
}

test("lists share one look for a service that cannot start, and do not look again until the next detection", async () => {
  const { deps: base } = deps([])
  const failing = Promise.withResolvers<never>()
  let looks = 0
  const kind = opencodeKind({
    ...base,
    service: () => {
      looks++
      return failing.promise
    },
  })
  const recent = kind.sessions("/work").catch(String)
  const resume = kind.sessions("/work").catch(String)
  await Bun.sleep(0)
  failing.reject(new Error("opencode's service did not start"))
  expect(await Promise.all([recent, resume])).toEqual([
    "Error: opencode's service did not start",
    "Error: opencode's service did not start",
  ])
  await kind.sessions("/work").catch(String)
  expect(looks).toBe(1)
  await kind.detect()
  await kind.sessions("/work").catch(String)
  expect(looks).toBe(2)
})

test("a list that may start nothing reads the running service, and is empty without one", async () => {
  const session = { ...SESSION, title: "Reading" }
  const running = service({
    "GET /api/session": { data: [session], cursor: {} },
    "GET /api/session/ses_1/message": { data: [], cursor: {} },
  })
  const { deps: base, services } = deps([running])
  expect(await opencodeKind(base).sessions("/work", { start: false })).toEqual([])
  const found = { ...base, running: () => Promise.resolve({ url: "http://127.0.0.1:1" }) }
  await opencodeKind(found).sessions("/work", { start: false })
  expect(running.asked).toContain("GET /api/session")
  expect(services).toEqual([])
})

test("a service that goes away ends the session with a problem, and a restart connects again", async () => {
  const first = service()
  const { deps: running, services } = deps([first, service()])
  const agent = await startOpencode(OPTIONS, running)
  const events = agent.events[Symbol.asyncIterator]()
  first.stop()
  const ended = (await until(events, "ended")).at(-1)
  expect(ended).toMatchObject({ type: "ended", problem: { text: "opencode stopped responding" } })
  expect(first.asked).toContain("GET /api/info")

  expect(await agent.restart({ mode: null, defaultMode: null, thinking: false })).toEqual({ ok: true, note: null })
  const again = (await until(events, "ready")).map((event) => event.type)
  expect(again).toEqual(["starting", "ready"])
  expect(services).toEqual(["/bin/opencode", "/bin/opencode"])
  await agent.close()
})

test("a session deleted in another client is not connected again by a restart", async () => {
  const shared = service()
  const { deps: running, services } = deps([shared, service()])
  const agent = await startOpencode(OPTIONS, running)
  const events = agent.events[Symbol.asyncIterator]()
  shared.send({ id: "evt_2", created: 2, type: "session.deleted", data: { sessionID: "ses_1" } })
  await until(events, "ended")
  expect(await agent.restart({ mode: null, defaultMode: null, thinking: false })).toEqual({
    ok: false,
    problem: "This session was deleted in opencode",
  })
  expect(services).toEqual(["/bin/opencode"])
  await agent.close()
})

test("opencode 1 is refused before any service is looked for", async () => {
  const { deps: old, services } = deps([], () =>
    Promise.resolve({ installed: true, version: "1.4.3", blocked: "needs opencode 2", signedIn: null }),
  )
  const refused = await startOpencode(OPTIONS, old).then(
    () => "",
    (error: unknown) => String(error),
  )
  expect(refused).toContain("needs opencode 2")
  expect(services).toEqual([])
})

test("a missing opencode is refused with a plain reason before any service is looked for", async () => {
  const { deps: missing, services } = deps([], () => Promise.resolve({ installed: false }))
  const refused = await startOpencode(OPTIONS, missing).then(
    () => "",
    (error: unknown) => String(error),
  )
  expect(refused).toBe("Error: opencode is not installed")
  expect(services).toEqual([])
})

const textStarted = (sessionID: string, n: number) => ({
  id: `evt_${n}`,
  created: n,
  type: "session.text.started",
  data: { sessionID, assistantMessageID: `msg_${n}`, ordinal: 0 },
})

test("events of other sessions on the shared service never reach this one", async () => {
  const shared = service()
  const agent = await startOpencode(OPTIONS, deps([shared]).deps)
  const events = agent.events[Symbol.asyncIterator]()
  shared.send(textStarted("ses_other", 2), textStarted("ses_1", 3))
  const seen = await until(events, "text.start")
  expect(seen.map((event) => event.type)).toEqual([
    "ready",
    "info",
    "seen",
    "turn.open",
    "reply",
    "turn.step",
    "text.start",
  ])
  expect(seen.at(-1)).toMatchObject({ part: "msg_3:text:0" })
  await agent.close()
})

const durable = (frame: object, seq: number) => ({ ...frame, durable: { aggregateID: "ses_1", seq, version: 1 } })

test("a durable event of a type not read keeps the sequence, so only a real gap resyncs", async () => {
  const shared = service()
  const agent = await startOpencode(OPTIONS, deps([shared]).deps)
  const events = agent.events[Symbol.asyncIterator]()
  const unknown = { id: "evt_x", created: 2, type: "session.viewed", data: { sessionID: "ses_1" } }
  shared.send(durable(textStarted("ses_1", 1), 1), durable(unknown, 2), durable(textStarted("ses_1", 3), 3))
  await until(events, "text.start")
  await until(events, "text.start")
  expect(shared.asked).not.toContain("GET /api/session/ses_1/message")
  shared.send(durable(textStarted("ses_1", 5), 5))
  await until(events, "text.start")
  expect(shared.asked).toContain("GET /api/session/ses_1/message")
  await agent.close()
})

test("a session opencode does not keep is deleted on close", async () => {
  const shared = service()
  const agent = await startOpencode({ ...OPTIONS, ephemeral: true }, deps([shared]).deps)
  await agent.close()
  expect(shared.asked).toContain("DELETE /api/session/ses_1")
})

test("a session opened again mid-turn tells its running turn and the permission it waits on", async () => {
  const waiting = service({
    ...ANSWERS,
    "GET /api/session/active": { data: { ses_1: { type: "running" } } },
    "GET /api/session/ses_1/permission": {
      data: [{ id: "per_1", sessionID: "ses_1", action: "shell", resources: ["ls"] }],
    },
  })
  const resume = { ref: { agent: OPENCODE, id: "ses_1" }, fork: false, at: null }
  const agent = await startOpencode({ ...OPTIONS, resume }, deps([waiting]).deps)
  await agent.close()
  const told: string[] = []
  for await (const event of agent.events) {
    if (event.type === "ask.open") told.push(event.ask.id)
    if (event.type === "turn.open") told.push(event.type)
  }
  expect(told).toEqual(["per_1", "turn.open"])
})

const prompted = (id: string) => ({
  id,
  text: id,
  images: [],
  command: null,
  to: null,
  delivery: "steer" as const,
  kept: [],
  context: null,
  shells: [],
})

test("a message sent right after a model pick goes out after the switch", async () => {
  const shared = service({
    ...ANSWERS,
    "GET /api/model": { data: [{ id: "m", modelID: "m", providerID: "lab", name: "M" }] },
    "GET /api/provider": { data: [] },
    "GET /api/model/default": { data: null },
    "POST /api/session/ses_1/model": {},
    "POST /api/session/ses_1/prompt": { data: { id: "msg_p1", time: { created: 1 } } },
  })
  const agent = await startOpencode(OPTIONS, deps([shared]).deps)
  const picked = agent.setModel({ provider: "lab", id: "m" })
  const sent = agent.send(prompted("p1"))
  expect(await Promise.all([picked, sent])).toEqual([
    { ok: true, note: null },
    { ok: true, note: null },
  ])
  const posts = shared.asked.filter((one) => /^POST .*\/(model|prompt)$/.test(one))
  expect(posts).toEqual(["POST /api/session/ses_1/model", "POST /api/session/ses_1/prompt"])
  await agent.close()
})

const agentRows = (...ids: string[]) => ({ data: ids.map((id) => ({ id, name: id, mode: "primary" })) })

test("a saved start mode waits for a folder the service is still loading, and one it lacks is said", async () => {
  let reads = 0
  const loading = service({ ...ANSWERS, "GET /api/agent": () => agentRows(...(++reads < 3 ? [] : ["build", "plan"])) })
  const agent = await startOpencode({ ...OPTIONS, defaultMode: "plan" }, deps([loading]).deps)
  const events = agent.events[Symbol.asyncIterator]()
  expect((await until(events, "info")).at(-1)).toMatchObject({ info: { mode: "plan" } })
  await agent.close()

  const without = service({ ...ANSWERS, "GET /api/agent": agentRows("build") })
  const other = await startOpencode({ ...OPTIONS, defaultMode: "plan" }, deps([without]).deps)
  const told = await until(other.events[Symbol.asyncIterator](), "notice")
  expect(told.at(-1)).toMatchObject({
    level: "warning",
    text: "opencode has no plan agent here, so this session runs build",
  })
  await other.close()
})

const asked = (id: string, sessionID: string) => ({ id, sessionID, action: "shell", resources: ["ls"] })

test("a subagent's ask made while the stream was down opens at the reconnect, and its reply closes it", async () => {
  const shared = service({
    ...ANSWERS,
    "GET /api/permission/request": { data: [asked("per_2", "ses_child"), asked("per_3", "ses_other")] },
    "GET /api/form": { data: [] },
    "GET /api/session/ses_child": { data: { ...SESSION, id: "ses_child", parentID: "ses_1" } },
    "GET /api/session/ses_other": { data: { ...SESSION, id: "ses_other" } },
  })
  const agent = await startOpencode(OPTIONS, deps([shared]).deps)
  const events = agent.events[Symbol.asyncIterator]()
  shared.send(durable(textStarted("ses_1", 1), 1), durable(textStarted("ses_1", 3), 3))
  expect((await until(events, "ask.open")).at(-1)).toMatchObject({ ask: { id: "per_2" } })
  const replied = { sessionID: "ses_child", requestID: "per_2", reply: "once" }
  shared.send({ id: "evt_r", created: 4, type: "permission.replied", data: replied })
  expect((await until(events, "ask.close")).at(-1)).toMatchObject({ id: "per_2", outcome: { status: "allowed" } })
  await agent.close()
})

test("a permission reply that did not go through asks again, and the next answer reaches the same request", async () => {
  const answers: Record<string, unknown> = {
    ...ANSWERS,
    "GET /api/session/ses_1/permission": { data: [asked("per_1", "ses_1")] },
  }
  const shared = service(answers)
  const agent = await startOpencode(OPTIONS, deps([shared]).deps)
  const events = agent.events[Symbol.asyncIterator]()
  shared.send({ id: "evt_a", created: 2, type: "permission.asked", data: asked("per_1", "ses_1") })
  await until(events, "ask.open")
  const yes = { type: "option" as const, option: "once", note: null }
  await agent.answer("per_1", yes)
  const again = await until(events, "ask.open")
  expect(again.find((event) => event.type === "ask.close")).toMatchObject({ id: "per_1" })
  const next = again.at(-1)
  if (next?.type !== "ask.open") throw new Error("no ask")
  expect(next.ask.id).not.toBe("per_1")
  expect((await until(events, "notice")).at(-1)).toMatchObject({ level: "warning" })
  answers["POST /api/session/ses_1/permission/per_1/reply"] = {}
  await agent.answer(next.ask.id, yes)
  expect(shared.asked.filter((one) => one.endsWith("/reply"))).toHaveLength(2)
  shared.send({
    id: "evt_b",
    created: 3,
    type: "permission.replied",
    data: { sessionID: "ses_1", requestID: "per_1", reply: "once" },
  })
  expect((await until(events, "ask.close")).at(-1)).toMatchObject({ id: next.ask.id, outcome: { status: "allowed" } })
  await agent.close()
})

const rule = (action: string, resource: string, effect: string) => ({ action, resource, effect })
const primary = (id: string, ...permissions: object[]) => ({ id, name: id, mode: "primary", permissions })

test("asks switched on an open session keep what the mode denies, and never leave it wider on the way", async () => {
  let rules: object[] = []
  const written = (body: unknown) =>
    (rules = z.object({ permissions: z.array(z.looseObject({})) }).parse(body).permissions)
  const shared = service({
    ...ANSWERS,
    "GET /api/agent": {
      data: [
        primary("build", rule("*", "*", "allow"), rule("shell", "rm *", "deny")),
        primary("plan", rule("*", "*", "allow"), rule("edit", "*", "deny")),
      ],
    },
    // A deny of the config that a folder still loading has not given its modes yet.
    "GET /api/config": [{ type: "document", info: { permissions: [rule("shell", "sudo *", "deny")] } }],
    "GET /api/location": { directory: "/work", project: { id: "p", directory: "/work", canonical: "/work" } },
    "POST /api/session": (body: unknown) => (written(body), { data: SESSION }),
    "GET /api/session/ses_1": () => ({ data: { ...SESSION, permissions: rules } }),
    "PATCH /api/session/ses_1": (body: unknown) => (written(body), {}),
    "POST /api/session/ses_1/agent": {},
  })
  const agent = await startOpencode({ ...OPTIONS, mode: "build", asks: true }, deps([shared]).deps)
  const said = () => rules.map((one) => Object.values(one).join(" "))
  const edits = ["question * deny", "edit * ask", "edit * ask"]
  const shell = ["shell * ask", "shell * ask", "shell rm * deny", "shell sudo * deny"]
  expect(said()).toEqual([...edits, ...shell])

  const order = () => shared.asked.splice(0).filter((one) => /^PATCH|agent$/.test(one))
  order()
  expect(await agent.setMode("plan", true)).toEqual({ ok: true, note: null })
  expect(order()).toEqual(["PATCH /api/session/ses_1", "POST /api/session/ses_1/agent"])
  expect(said()).toEqual([...edits, "edit * deny", "shell * ask", "shell * ask", "shell sudo * deny"])
  expect(await agent.setMode("build", false)).toEqual({ ok: true, note: null })
  expect(order()).toEqual(["POST /api/session/ses_1/agent", "PATCH /api/session/ses_1"])
  expect(said()).toEqual(["question * deny"])
  await agent.close()
})

test("a subagent's switch puts the mode's rules on the sessions its own subagents ran in", async () => {
  let rules: object[] = []
  let lists = 0
  const shared = service({
    ...ANSWERS,
    "GET /api/agent": {
      data: [
        primary("build", rule("*", "*", "allow")),
        primary("plan", rule("*", "*", "allow"), rule("edit", "*", "deny")),
      ],
    },
    // One nested session, which has none of its own.
    "GET /api/session": () => ({ data: lists++ % 2 === 0 ? [{ id: "ses_2" }] : [] }),
    "GET /api/session/ses_2": () => ({ data: { ...SESSION, id: "ses_2", permissions: rules } }),
    "PATCH /api/session/ses_2": (body: unknown) => {
      rules = z.object({ permissions: z.array(z.looseObject({})) }).parse(body).permissions
      return {}
    },
    "POST /api/session/ses_1/agent": {},
  })
  const agent = await startOpencode({ ...OPTIONS, mode: "build", ephemeral: true }, deps([shared]).deps)
  expect(await agent.setMode("plan")).toEqual({ ok: true, note: null })
  expect(rules).toEqual([rule("edit", "*", "deny")])
  expect(await agent.setMode("build")).toEqual({ ok: true, note: null })
  expect(rules).toEqual([])
  await agent.close()
})

test("agents are read again when opencode says they changed", async () => {
  let reads = 0
  const shared = service({
    ...ANSWERS,
    "GET /api/agent": () => agentRows(...(++reads === 1 ? ["build"] : ["build", "reviewer"])),
  })
  const agent = await startOpencode(OPTIONS, deps([shared]).deps)
  const events = agent.events[Symbol.asyncIterator]()
  await until(events, "info")
  shared.send({ id: "evt_2", created: 2, type: "agent.updated", location: { directory: "/work" }, data: {} })
  expect((await until(events, "lists")).at(-1)).toMatchObject({
    lists: { modes: [{ id: "build" }, { id: "reviewer" }] },
  })
  await agent.close()
})

test("a close while a restart looks for the service opens no new stream", async () => {
  const first = service()
  const second = service()
  const fake = deps([first, second])
  const agent = await startOpencode(OPTIONS, fake.deps)
  const events = agent.events[Symbol.asyncIterator]()
  first.stop()
  await until(events, "ended")
  const found = Promise.withResolvers<{ url: string }>()
  fake.deps.service = () => found.promise
  const restarting = agent.restart({ mode: null, defaultMode: null, thinking: false })
  await agent.close()
  found.resolve({ url: "http://127.0.0.1:1" })
  expect(await restarting).toMatchObject({ ok: false })
  expect(second.asked).toEqual([])
})

test("a side question runs the session's model, and takes no tool socket or server of the session's", async () => {
  const shared = service({
    ...ANSWERS,
    "POST /api/session/ses_1/fork": () => {
      shared.send({ id: "evt_fork", type: "session.forked", data: { sessionID: "ses_2", parentID: "ses_1" } })
      return { data: { ...SESSION, id: "ses_2" } }
    },
    "GET /api/session/ses_2/message": { data: [], cursor: {} },
    "GET /api/model": { data: [{ id: "m", modelID: "m", providerID: "lab", name: "M" }] },
    "GET /api/provider": { data: [] },
    "GET /api/model/default": { data: null },
    "POST /api/session/ses_2/model": {},
    "DELETE /api/session/ses_2": {},
  })
  let sockets = 0
  const socket = () => {
    sockets += 1
    return Promise.reject(new Error("no socket"))
  }
  const kind = opencodeKind(deps([shared, { ...shared, socket }]).deps)
  const from = { agent: OPENCODE, id: "ses_1" }
  // Nothing answers the rules here, so the question stops before it is asked.
  expect(await kind.oneShot?.("why?", "/work", { from, model: { provider: "lab", id: "m" } })).toBeNull()
  expect(shared.asked).toContain("POST /api/session/ses_2/model")
  expect(sockets).toBe(0)
  expect(shared.asked.filter((one) => one.includes("/api/mcp") || one.includes("ses_1/model"))).toEqual([])
})

test("a model the folder lists late is picked once it is there, and one it never lists is said", async () => {
  let reads = 0
  const loading = service({
    ...ANSWERS,
    "GET /api/model": () => ({ data: ++reads < 3 ? [] : [{ id: "m", modelID: "m", providerID: "lab", name: "M" }] }),
    "GET /api/provider": { data: [] },
    "GET /api/model/default": { data: null },
    "POST /api/session/ses_1/model": {},
  })
  const agent = await startOpencode(OPTIONS, deps([loading]).deps)
  expect(await agent.setModel({ provider: "lab", id: "m" })).toEqual({ ok: true, note: null })
  expect(await agent.setModel({ provider: "lab", id: "gone" })).toEqual({
    ok: false,
    problem: "opencode has no model gone",
  })
  await agent.close()
})
