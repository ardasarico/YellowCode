import { expect, test } from "bun:test"
import type { Agent, StartOptions } from "../agent/agent.ts"
import type { AgentEvent } from "../agent/events.ts"
import type { ModeRow } from "../agent/lists.ts"
import { memoryCaps, memoryKind } from "../agent/memory-kind.ts"
import type { SessionStore } from "../session/session.ts"
import { confirmAsk } from "./asks.ts"
import { type ChildResult, createChildren, type Launcher, type SpawnRequest, UNDONE } from "./children.ts"

const at = 1000
const ok = { ok: true as const, note: null }

// Each started agent opens a turn per prompt and ends it only when the test says, after a write of `file`.
function fakeLauncher() {
  const started: {
    options: StartOptions
    prompts: string[]
    modes: string[]
    end(file?: string): void
    die(): void
  }[] = []
  const launcher: Launcher = {
    id: "fake",
    name: "Fake",
    caps: { ...memoryCaps, instructions: true },
    async start(options, store) {
      const memory = memoryKind()
      const base: Agent = await memory.kind.start(options)
      const prompts: string[] = []
      const modes: string[] = []
      if (options.mode) store.event({ type: "mode", mode: options.mode, at })
      const entry = {
        options,
        prompts,
        modes,
        end(file?: string) {
          const events: AgentEvent[] = [
            { type: "text.start", part: "t", parent: null, text: "done", local: false, quiet: false, at },
            { type: "text.end", part: "t", text: null, at },
          ]
          if (file)
            events.unshift(
              {
                type: "tool.start",
                id: "w",
                parent: null,
                name: "Write",
                kind: "write",
                title: "Write",
                mcp: null,
                quiet: false,
                at,
              },
              {
                type: "tool.end",
                id: "w",
                status: "done",
                result: "",
                images: [],
                patch: null,
                created: true,
                content: null,
                unchanged: false,
                exitCode: null,
                count: null,
                outcome: null,
                background: false,
                task: null,
                files: [{ path: file, change: "create", movedTo: null, patch: null, after: null }],
                at,
              },
            )
          memory.push(...events, {
            type: "turn.end",
            error: null,
            interrupted: false,
            local: false,
            durationMs: 1,
            inputTokens: 1,
            outputTokens: 1,
            tokens: 2,
            sessionCostUsd: null,
            prompts: [],
            at,
          })
        },
        die: () => memory.push({ type: "ended", problem: { text: "gone", detail: [] }, at }),
      }
      started.push(entry)
      return {
        ...base,
        interrupt() {
          entry.end()
          return Promise.resolve(ok)
        },
        setMode(mode, asks) {
          modes.push(asks === undefined ? mode : `${mode} ${asks ? "asking" : "free"}`)
          store.event({ type: "mode", mode, at })
          return Promise.resolve(ok)
        },
        send(prompt) {
          entry.prompts.push(prompt.text)
          memory.push({ type: "turn.open", prompts: [prompt.id], endedTasks: [], at })
          return Promise.resolve(ok)
        },
      }
    },
  }
  return { launcher, started }
}

const row = (kind: ModeRow["kind"]): ModeRow => ({
  id: kind,
  label: kind,
  description: "",
  kind,
  cycle: true,
  available: true,
  group: null,
})

function setup(limit: number) {
  const fake = fakeLauncher()
  const results: ChildResult[] = []
  let clock = 0
  const parent: { mode: ModeRow["kind"] } = { mode: "edits" }
  const children = createChildren({
    limit: () => limit,
    parentMode: () => parent.mode,
    confirm: () => Promise.resolve(false),
    onResult: (_, result) => results.push(result),
    now: () => (clock += 10),
  })
  const request = (task: string): SpawnRequest => ({
    launcher: fake.launcher,
    definition: { name: "worker", permissions: "edits", plugins: false, instructions: "Be brief." },
    model: { provider: null, id: "m" },
    task,
    prompt: task,
    cwd: "/work",
    modes: [row("default"), row("edits")],
  })
  return { ...fake, children, parent, results, request }
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0))
const states = (children: ReturnType<typeof setup>["children"]) => children.list().map((child) => child.state)

test("children past the limit wait, and an idle child does not count", async () => {
  const { children, started, request, results } = setup(1)
  await children.spawn(request("a"))
  await children.spawn(request("b"))
  await tick()
  expect(states(children)).toEqual(["running", "queued"])
  expect(started[0]?.options).toMatchObject({
    ephemeral: true,
    plain: true,
    mode: "edits",
    instructions: ["Be brief."],
  })

  started[0]?.end("/work/a.ts")
  await tick()
  await tick()
  expect(states(children)).toEqual(["idle", "running"])
  expect(results[0]).toEqual({ text: "done", files: ["/work/a.ts"], durationMs: 10, error: null })

  expect(children.send("c1", "more").ok).toBe(true)
  expect(states(children)).toEqual(["queued", "running"])
  await children.close("c2")
  await tick()
  expect(states(children)).toEqual(["running", "closed"])
  expect(started[0]?.prompts).toEqual(["a", "more"])
})

test("a stopped queued child never starts", async () => {
  const { children, started, request } = setup(1)
  await children.spawn(request("a"))
  await children.spawn(request("b"))
  await tick()
  expect((await children.stop("c2")).ok).toBe(true)
  started[0]?.end()
  await tick()
  await tick()
  expect(states(children)).toEqual(["idle", "stopped"])
  expect(started).toHaveLength(1)
  await children.closeAll()
  expect(states(children)).toEqual(["closed", "closed"])
})

test("a mode wider than allowed runs only on the user's yes", async () => {
  const { children, request } = setup(1)
  const spawned = await children.spawn({ ...request("a"), modes: [row("bypass")] })
  expect(spawned.ok).toBe(false)
  expect(children.list()).toHaveLength(0)
})

test("a child that fails before its first turn reports its own time, and a rejected send frees its slot", async () => {
  const { children, request, results, launcher } = setup(1)
  const broken: Launcher = { ...launcher, start: () => Promise.reject(new Error("no binary")) }
  await children.spawn({ ...request("a"), launcher: broken })
  await tick()
  expect(results[0]).toMatchObject({ error: "Fake did not start: no binary", durationMs: 10 })

  const rejecting: Launcher = {
    ...launcher,
    start: async (options, store) => ({
      ...(await launcher.start(options, store)),
      send: () => Promise.reject(new Error("gone")),
    }),
  }
  await children.spawn({ ...request("b"), launcher: rejecting })
  await children.spawn(request("c"))
  await tick()
  await tick()
  expect(states(children)).toEqual(["failed", "failed", "running"])
})

test("an idle child that dies with a message waiting says so", async () => {
  const { children, started, request, results } = setup(1)
  await children.spawn(request("a"))
  await children.spawn(request("b"))
  await tick()
  started[0]?.end()
  await tick()
  await tick()
  children.send("c1", "more")
  started[0]?.die()
  await tick()
  expect(results[1]).toEqual({ text: "", files: [], durationMs: 0, error: "gone, so the message was not sent" })
})

test("a spawn waiting for the user's yes is refused once the session closes", async () => {
  const { request } = setup(1)
  const yes = Promise.withResolvers<boolean>()
  const waiting = createChildren({
    limit: () => 1,
    parentMode: () => "edits",
    confirm: () => yes.promise,
    onResult: () => {},
  })
  const spawned = waiting.spawn({ ...request("a"), modes: [row("bypass")] })
  await waiting.closeAll()
  yes.resolve(true)
  expect(await spawned).toEqual({ ok: false, problem: "the session closed" })
  expect(waiting.list()).toHaveLength(0)
})

test("each prompt runs in the parent's mode of the moment, never past the one the child started in", async () => {
  const { children, parent, started, request } = setup(1)
  await children.spawn(request("a"))
  await children.spawn(request("b"))
  await tick()
  parent.mode = "default"
  children.send("c1", "narrowed")
  started[0]?.end()
  await tick()
  await tick()
  expect(started[0]?.modes).toEqual(["default"])
  started[0]?.end()
  await tick()
  await tick()
  // c2 waited for the slot, so it starts in the parent's mode of now.
  expect(started[1]?.options.mode).toBe("default")
  started[1]?.end()
  await tick()

  parent.mode = "bypass"
  children.send("c1", "widened")
  await tick()
  expect(started[0]?.modes).toEqual(["default", "edits"])
  expect(started[0]?.prompts).toEqual(["a", "narrowed", "widened"])
})

test("a prompt is not sent when the child cannot be switched to the parent's mode", async () => {
  const { children, parent, started, request, results, launcher } = setup(1)
  const stuck: Launcher = {
    ...launcher,
    start: async (options, store) => ({
      ...(await launcher.start(options, store)),
      setMode: () => Promise.resolve({ ok: false, problem: "no" }),
    }),
  }
  await children.spawn({ ...request("a"), launcher: stuck })
  await tick()
  started[0]?.end()
  await tick()
  parent.mode = "default"
  children.send("c1", "more")
  await tick()
  expect(results[1]?.error).toBe("Fake did not switch to default: no, so the message was not sent")
  parent.mode = "plan"
  expect(children.send("c1", "again")).toEqual({
    ok: false,
    problem: "Fake has no mode as narrow as your session's, so the message was not sent",
  })
  expect(states(children)).toEqual(["idle"])
  expect(started[0]?.prompts).toEqual(["a"])
})

test("Plan goes on over read-only access, and a child whose asks are fixed cannot move to it", async () => {
  const { children, parent, started, request, launcher } = setup(2)
  await children.spawn({ ...request("a"), modes: [row("readonly"), row("plan"), row("edits")] })
  parent.mode = "default"
  await children.spawn({
    ...request("b"),
    launcher: { ...launcher, asking: "auto" },
    modes: [row("plan"), row("auto")],
  })
  await tick()
  started[0]?.end()
  started[1]?.end()
  await tick()
  parent.mode = "plan"
  children.send("c1", "more")
  await tick()
  // Read-only is also what it got under the manual mode.
  expect(started[0]?.modes).toEqual(["readonly", "readonly", "plan"])
  expect(children.send("c2", "more").ok).toBe(false)
})

test("an open child whose asks can change follows the parent into asking, plan and back", async () => {
  const { children, parent, started, request, launcher } = setup(1)
  parent.mode = "bypass"
  await children.spawn({
    ...request("a"),
    definition: null,
    launcher: { ...launcher, asking: "auto", caps: { ...launcher.caps, switchesAsks: true } },
    modes: [row("plan"), row("auto")],
  })
  await tick()
  for (const mode of ["default", "plan", "bypass"] as const) {
    started[0]?.end()
    // oxlint-disable-next-line no-await-in-loop -- one prompt at a time
    await tick()
    parent.mode = mode
    expect(children.send("c1", mode).ok).toBe(true)
    // oxlint-disable-next-line no-await-in-loop -- one prompt at a time
    await tick()
  }
  expect(started[0]?.options.asks).toBe(false)
  expect(started[0]?.modes).toEqual(["auto asking", "plan asking", "auto free"])
  expect(started[0]?.prompts).toEqual(["a", "default", "plan", "bypass"])
})

test("narrowing the parent stops a running child that is now too wide, and its waiting message goes on", async () => {
  const { children, parent, started, request, results } = setup(2)
  await children.spawn(request("a"))
  await tick()
  // c2 starts narrow enough to go on.
  parent.mode = "default"
  await children.spawn(request("b"))
  await tick()
  children.send("c1", "next")
  children.modeChanged()
  await tick()
  expect(results).toMatchObject([{ error: null, stopped: "the session moved to manual mode" }])
  expect(started[0]?.modes).toEqual(["default"])
  expect(started[0]?.prompts).toEqual(["a", "next"])
  expect(states(children)).toEqual(["running", "running"])
})

test("a narrowed idle child has its background work stopped, and a turn it starts after that is interrupted", async () => {
  const { children, parent, started, request, results, launcher } = setup(1)
  const stoppedTasks: string[] = []
  let interrupted = 0
  let store: SessionStore | null = null
  const busy: Launcher = {
    ...launcher,
    start: async (options, own) => {
      store = own
      const agent = await launcher.start(options, own)
      return {
        ...agent,
        interrupt: () => {
          interrupted++
          return agent.interrupt()
        },
        tasks: {
          ...agent.tasks,
          stop: (task) => {
            stoppedTasks.push(task)
            own.event({ type: "tasks.background", tasks: [], at })
            return Promise.resolve(ok)
          },
        },
      }
    },
  }
  await children.spawn({ ...request("a"), launcher: busy })
  await tick()
  started[0]?.end()
  await tick()
  const shell = { id: "sh", kind: "shell" as const, taskType: "", description: "watch", parent: null }
  store!.event({ type: "tasks.background", tasks: [shell], at })
  parent.mode = "default"
  children.modeChanged()
  await tick()
  expect(stoppedTasks).toEqual(["sh"])
  expect(started[0]?.modes).toEqual(["default"])
  expect(results[1]).toMatchObject({ stopped: "the session moved to manual mode", ended: ["watch"] })

  // It was stopped, so a turn it begins itself, as on the shell's end, is interrupted.
  store!.event({ type: "turn.open", prompts: [], endedTasks: [], at })
  await tick()
  expect(interrupted).toBe(1)
  expect(started[0]?.modes).toEqual(["default"])
  expect(states(children)).toEqual(["idle"])
})

test("a child whose work was rewound has its turn and background work stopped, and stays open", async () => {
  const { children, started, request, results, launcher } = setup(1)
  const stoppedTasks: string[] = []
  let store: SessionStore | null = null
  const busy: Launcher = {
    ...launcher,
    start: async (options, own) => {
      store = own
      const agent = await launcher.start(options, own)
      const stop = (task: string) => {
        stoppedTasks.push(task)
        own.event({ type: "tasks.background", tasks: [], at })
        return Promise.resolve(ok)
      }
      return { ...agent, tasks: { ...agent.tasks, stop } }
    },
  }
  await children.spawn({ ...request("a"), launcher: busy })
  await tick()
  const shell = { id: "sh", kind: "shell" as const, taskType: "", description: "watch", parent: null }
  store!.event({ type: "tasks.background", tasks: [shell], at })
  const undone = children.undo("c1")
  await tick()
  started[0]?.end()
  expect(await undone).toBe(true)
  await tick()
  expect(stoppedTasks).toEqual(["sh"])
  expect(results).toMatchObject([{ stopped: UNDONE, ended: ["watch"] }])
  expect(states(children)).toEqual(["idle"])
  expect(await children.undo("c1")).toBe(false)
})

test("a turn an idle child starts itself in a wider mode than the parent's is interrupted and narrowed", async () => {
  const { children, parent, started, request, launcher } = setup(1)
  let store: SessionStore | null = null
  const own: Launcher = {
    ...launcher,
    start: (options, given) => {
      store = given
      return launcher.start(options, given)
    },
  }
  await children.spawn({ ...request("a"), launcher: own })
  await tick()
  started[0]?.end()
  await tick()
  // No word of the change reaches the children, so only the turn's start can catch it.
  parent.mode = "default"
  store!.event({ type: "turn.open", prompts: [], endedTasks: [], at })
  await tick()
  expect(started[0]?.modes).toEqual(["default"])
  expect(states(children)).toEqual(["idle"])
})

// A child that has answered its first prompt, with the store its provider talks to.
async function idleChild(modes: ModeRow[]) {
  const made = setup(1)
  made.parent.mode = "bypass"
  let store: SessionStore | null = null
  const launcher: Launcher = {
    ...made.launcher,
    start: (options, own) => {
      store = own
      return made.launcher.start(options, own)
    },
  }
  await made.children.spawn({ ...made.request("a"), definition: null, launcher, modes })
  await tick()
  made.started[0]?.end()
  await tick()
  return { ...made, store: store! }
}
const turnEnd: AgentEvent = {
  type: "turn.end",
  error: null,
  interrupted: false,
  local: false,
  durationMs: 1,
  inputTokens: 0,
  outputTokens: 0,
  tokens: 0,
  sessionCostUsd: null,
  prompts: [],
  at,
}

test("a child whose approved plan takes it past the parent's mode is stopped and put back", async () => {
  const { children, parent, started, results, store } = await idleChild([row("plan"), row("bypass")])
  parent.mode = "plan"
  children.modeChanged()
  children.send("c1", "plan it")
  await tick()
  // claude goes back to the mode it had before it planned, and says so apart from its events.
  store.setPermissionMode("bypass")
  await tick()
  expect(started[0]?.modes).toEqual(["plan", "plan"])
  expect(results[1]).toMatchObject({ error: null, stopped: "it went past the session's plan mode" })
  expect(states(children)).toEqual(["idle"])
})

test("a turn the child began itself does not answer a message sent meanwhile, and a local command does", async () => {
  const { children, results, store } = await idleChild([row("bypass")])
  // Its own turn opened first, though the child had not heard of it.
  const agent = children.get("c1")!.agent!
  agent.send = (prompt) => {
    store.event({ type: "turn.open", prompts: [], endedTasks: [], at })
    store.event({ ...turnEnd })
    void Bun.sleep(1).then(() => {
      store.event({ type: "turn.open", prompts: [prompt.id], endedTasks: [], at })
      store.event({ ...turnEnd, local: true })
    })
    return Promise.resolve(ok)
  }
  children.send("c1", "/clear")
  await tick()
  expect(states(children)).toEqual(["running"])
  await Bun.sleep(5)
  expect(states(children)).toEqual(["idle"])
  expect(results).toHaveLength(2)
})

test("a child that starts while the parent is narrower gets its first prompt in the mode it was given", async () => {
  const { children, parent, started, request, launcher } = setup(1)
  parent.mode = "bypass"
  const gate = Promise.withResolvers<void>()
  const slow: Launcher = { ...launcher, start: (...args) => gate.promise.then(() => launcher.start(...args)) }
  const spawned = children.spawn({
    ...request("a"),
    definition: null,
    launcher: slow,
    modes: [row("plan"), row("bypass")],
  })
  parent.mode = "plan"
  await spawned
  parent.mode = "bypass"
  children.modeChanged()
  gate.resolve()
  await tick()
  expect(started[0]?.options).toMatchObject({ mode: "plan", defaultMode: "bypass" })
  expect(started[0]?.modes).toEqual(["bypass"])
  expect(started[0]?.prompts).toEqual(["a"])
})

test("a stop by the user says so to the agent, and what waited for the child is shown as not sent", async () => {
  const { children, started, request, results } = setup(1)
  await children.spawn(request("a"))
  await children.spawn(request("b"))
  await tick()
  children.send("c1", "and this")
  expect((await children.stop("c1", "user")).ok).toBe(true)
  await tick()
  expect((await children.stop("c2", "user")).ok).toBe(true)
  await tick()
  const lost = "the message waiting for it was not sent"
  expect(results).toMatchObject([
    { error: null, stopped: `the user stopped it, and ${lost}`, by: "user" },
    { error: null, by: "user" },
  ])
  expect(started[0]?.prompts).toEqual(["a"])
  const notices = Object.values(children.get("c1")?.store.state.byId ?? {}).flatMap((item) =>
    item.kind === "system" ? [item.text] : [],
  )
  expect(notices).toEqual(["Stopped, so this message was not sent:\nand this"])
})

test("an answer says what of its message the user wrote to the child, and only that one does", async () => {
  const { children, started, request, results } = setup(1)
  await children.spawn(request("a"))
  await tick()
  children.send("c1", "and tests", "user")
  children.send("c1", "and docs")
  started[0]?.end()
  await tick()
  started[0]?.end()
  await tick()
  children.send("c1", "more")
  await tick()
  started[0]?.end()
  await tick()
  expect(started[0]?.prompts).toEqual(["a", "and tests\n\nand docs", "more"])
  expect(results.map((result) => result.wrote)).toEqual([undefined, ["and tests"], undefined])
})

const nothing = () => {}

test("a mode the session only passes through stops nothing", async () => {
  const fake = fakeLauncher()
  const { request } = setup(1)
  const parent: { mode: ModeRow["kind"] } = { mode: "auto" }
  let held = nothing
  const results: ChildResult[] = []
  const children = createChildren({
    limit: () => 1,
    parentMode: () => parent.mode,
    confirm: () => Promise.resolve(false),
    onResult: (_, result) => results.push(result),
    held: (then) => {
      held = then
      return () => (held = nothing)
    },
  })
  const to = async (mode: ModeRow["kind"]) => {
    parent.mode = mode
    children.modeChanged()
    await tick()
  }
  await children.spawn({ ...request("a"), launcher: fake.launcher })
  await tick()
  await to("default")
  await to("auto")
  held()
  await tick()
  expect(states(children)).toEqual(["running"])
  await to("default")
  expect(results).toEqual([])
  held()
  await tick()
  expect(results).toMatchObject([{ stopped: "the session moved to manual mode" }])
  expect(fake.started[0]?.modes).toEqual(["default"])
})

// A session whose narrower mode counts for the work that runs once the test calls `held`.
function holding(mode: ModeRow["kind"]) {
  const fake = fakeLauncher()
  const parent: { mode: ModeRow["kind"] } = { mode }
  const results: ChildResult[] = []
  const events: AgentEvent[] = []
  const stores: SessionStore[] = []
  let held = nothing
  const children = createChildren({
    limit: () => 1,
    parentMode: () => parent.mode,
    confirm: () => Promise.resolve(false),
    onResult: (_, result) => results.push(result),
    take: (_, event) => event.type.startsWith("ask.") && events.push(event) > 0,
    held: (then) => {
      held = then
      return () => (held = nothing)
    },
  })
  const launcher: Launcher = {
    ...fake.launcher,
    start: (options, store) => {
      stores.push(store)
      return fake.launcher.start(options, store)
    },
  }
  const request = { ...setup(1).request("a"), definition: null, launcher, modes: [row("plan"), row("auto")] }
  const to = async (next: ModeRow["kind"]) => {
    parent.mode = next
    children.modeChanged()
    await tick()
  }
  return { ...fake, children, results, events, stores, request, to, hold: () => held() }
}
const watching = { id: "sh", kind: "shell" as const, taskType: "", description: "watch", parent: null }

test("a turn a child begins while its switch is on its way does not run on in the mode before", async () => {
  const { children, started, stores, results, request, to, hold } = holding("auto")
  await children.spawn(request)
  await tick()
  started[0]?.end()
  await tick()
  const [store] = stores
  store!.event({ type: "tasks.background", tasks: [watching], at })
  const switched = Promise.withResolvers<{ ok: true; note: null }>()
  children.get("c1")!.agent!.setMode = () => switched.promise
  await to("plan")
  // The shell ends within the moment, so the child is switched, and answers its end in the old mode.
  store!.event({ type: "tasks.background", tasks: [], at })
  await tick()
  store!.event({ type: "turn.open", prompts: [], endedTasks: [], at })
  await tick()
  store!.event({ type: "mode", mode: "plan", at })
  switched.resolve(ok)
  await tick()
  hold()
  await tick()
  expect(results.slice(1)).toMatchObject([{ stopped: "the session moved to plan mode" }])
})

test("a stop by the user stays the reason when the session's mode changes before the child has stopped", async () => {
  const { children, started, results, request, to } = holding("auto")
  await children.spawn(request)
  await tick()
  const agent = children.get("c1")!.agent!
  const gate = Promise.withResolvers<void>()
  agent.interrupt = () => gate.promise.then(() => started[0]?.end()).then(() => ok)
  const stopping = children.stop("c1", "user")
  await to("plan")
  gate.resolve()
  expect((await stopping).ok).toBe(true)
  expect(results).toMatchObject([{ stopped: "the user stopped it", by: "user" }])
})

test("a child that waits with a message when its work is rewound gets no empty one, and the agent hears of it", async () => {
  const { children, started, stores, results, request } = holding("auto")
  await children.spawn(request)
  await tick()
  started[0]?.end()
  await tick()
  await children.spawn(request)
  await tick()
  await children.spawn(request)
  stores[0]!.event({ type: "tasks.background", tasks: [watching], at })
  children.get("c1")!.agent!.tasks.stop = () => {
    stores[0]!.event({ type: "tasks.background", tasks: [], at })
    return Promise.resolve(ok)
  }
  children.send("c1", "more")
  expect(await Promise.all([children.undo("c1"), children.undo("c3")])).toEqual([true, true])
  started[1]?.end()
  await tick()
  await tick()
  expect(states(children)).toEqual(["idle", "idle", "stopped"])
  expect(started.map(({ prompts }) => prompts)).toEqual([["a"], ["a"]])
  expect(results.filter(({ stopped }) => stopped === UNDONE)).toHaveLength(2)
})

test("a message of the user's that its child can't take any more is shown in its view and told to the agent", async () => {
  const { children, started, request, results } = setup(1)
  await children.spawn(request("a"))
  await children.spawn(request("b"))
  await tick()
  started[0]?.end()
  await tick()
  children.send("c1", "and tests", "user")
  started[0]?.die()
  await tick()
  expect(results[1]).toMatchObject({ error: "gone, so the message was not sent", wrote: ["and tests"] })
  const notices = Object.values(children.get("c1")?.store.state.byId ?? {}).flatMap((item) =>
    item.kind === "system" ? [item.text] : [],
  )
  expect(notices.at(-1)).toBe("gone, so this message was not sent:\nand tests")
})

test("what a child asks while it closes does not open, as nobody can answer it", async () => {
  const { children, events, stores, request } = holding("auto")
  await children.spawn(request)
  await tick()
  const gone = Promise.withResolvers<void>()
  children.get("c1")!.agent!.close = () => gone.promise
  const closing = children.close("c1")
  const ask = confirmAsk("x", "Run it?", "a")
  stores[0]!.event({ type: "ask.open", ask, at })
  gone.resolve()
  await closing
  expect(events).toEqual([])
})
