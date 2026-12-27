import { afterEach, beforeAll, expect, test } from "bun:test"
import { testRender } from "@opentui/solid"
import { createSignal, Show } from "solid-js"
import type { Agent, Prompt, StartOptions } from "../agent/agent.ts"
import type { AgentEvent } from "../agent/events.ts"
import { Crashed } from "../agents/shared/stdio.ts"
import type { Draft } from "../input/draft.ts"
import { withOwnCommands } from "../input/commands.ts"
import type { InputProvider } from "../input/provider.ts"
import { createSharedMcp } from "../mcp/handover.ts"
import type { ModeRow } from "../agent/lists.ts"
import { conversationMarkdown } from "../session/export.ts"
import { splitHandoff } from "../session/handoff.ts"
import { isFavorite, toggleFavorite, initSettings } from "../settings/settings.ts"
import { memoryCaps, memoryKind } from "../agent/memory-kind.ts"
import { follow } from "../session/follow.ts"
import { DEFAULT_SETTINGS } from "../settings/settings-file.ts"
import { createSession, type SessionStore } from "../session/session.ts"
import type { Subagents } from "../subagents/tool.ts"
import { startTheme } from "../theme/theme.ts"
import { agentColor } from "../ui/agent-color.ts"
import { App } from "../ui/app.tsx"
import type { Live, Runner } from "./live.ts"
import { createAppAsks } from "./app-asks.ts"
import { createKnobs } from "./knobs.ts"
import { createModelSource } from "./model-source.ts"
import { createSends } from "./send.ts"
import { createSwitch } from "./switch.ts"
import { addSender } from "../mods/registry.ts"
import type { ModelSource } from "../ui/models.ts"

const provider: InputProvider = {
  commands: () => withOwnCommands([]),
  blocked: () => false,
  setting: () => null,
  knob: () => null,
  models: () => [],
  modes: () => [],
  skills: () => null,
  settingSources: () => [],
  plan: () => null,
  files: () => Promise.resolve([]),
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 50))

type Fake = { name: string; sent: Prompt[]; closed: boolean; store: SessionStore }
type Start = { options: StartOptions; ok: () => Promise<unknown>; fail: (error?: Error) => Promise<unknown> }

const runner = (name: string): Runner => ({
  kind: { ...memoryKind(name, name).kind, history: () => Promise.resolve({ events: [], earlier: "more" }) },
  provider,
  start: () => Promise.reject(new Error("not used")),
  takesShells: false,
  takesCommands: false,
  clears: false,
})

const startOptions = (_: Runner, resume: StartOptions["resume"]) => ({
  cwd: "/",
  resume,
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

const subagents: Subagents = {
  call: () => Promise.reject(new Error("not used")),
  asksFirst: () => Promise.reject(new Error("not used")),
  answer: () => false,
  closeAll: () => Promise.resolve(),
  rewound: () => Promise.resolve([]),
  modeChanged: () => {},
  limitChanged: () => {},
  list: () => [],
  send: () => ({ ok: false, problem: "not used" }),
  stop: () => Promise.reject(new Error("not used")),
  close: () => Promise.reject(new Error("not used")),
}

let destroy = () => {}
afterEach(() => destroy())
// The test renderer cannot notify.
beforeAll(() => initSettings({ ...DEFAULT_SETTINGS, notifications: "off" }))

// The real App on fake agents, whose starts wait for the test.
async function app(modes: Record<string, ModeRow[]> = {}) {
  const agents: Fake[] = []
  const starts: Start[] = []
  const discarded: string[] = []
  const copied: string[] = []

  async function make(from: Runner, id: string, store: SessionStore): Promise<Live> {
    const fake: Fake = { name: from.kind.name, sent: [], closed: false, store }
    const memory = await memoryKind(from.kind.id, from.kind.name).kind.start(startOptions(from, null))
    const agent: Agent = {
      ...memory,
      session: { agent: from.kind.id, id },
      send(prompt) {
        fake.sent.push(prompt)
        return memory.send(prompt)
      },
      close() {
        fake.closed = true
        return memory.close()
      },
    }
    agents.push(fake)
    void follow(agent.events, store, from.kind.name)
    const mcp = createSharedMcp({
      launches: [],
      own: { on: true, project: [] },
      session: { servers: [], held: [], replaced: [] },
    })
    return { runner: from, agent, store, hooks: {}, startMode: null, subagents, mcp }
  }

  const one = runner("One")
  const two = runner("Two")
  let live = await make(one, "first", createSession())
  const [chat, setChat] = createSignal<SessionStore | null>(null)
  const switcher = createSwitch({
    live: () => live,
    runnerOf: ({ agent }) => (agent === "One" ? one : two),
    start(from, options, store) {
      const { promise, resolve, reject } = Promise.withResolvers<Live>()
      starts.push({
        options,
        ok: async () => {
          resolve(await make(from, `s${agents.length}`, store))
          await settle()
        },
        fail: (error = new Error("no")) => {
          reject(error)
          return settle()
        },
      })
      return promise
    },
    startOptions,
    startProblem: (error) => ({
      text: String(error),
      detail: error instanceof Crashed ? error.end.detail : [],
    }),
    modsFor: () => Promise.resolve(),
    capture: () => null,
    settled: () => sends.settled(),
    discard(_, ref) {
      discarded.push(ref.id)
      return Promise.resolve()
    },
    copied: (ref) => void copied.push(ref.id),
    show(next) {
      void sends.stopShells()
      void switcher.stop(live.agent)
      live = next
      setChat(next.store)
    },
  })
  const sends = createSends({
    cwd: "/",
    live: () => live,
    switcher,
    capture: () => null,
    releaseRewind: () => {},
    noticeRewind: () => {},
    restartOptions: () => ({ mode: null, defaultMode: null, thinking: false }),
  })
  const draft: { current: Draft | undefined } = { current: undefined }

  const big = { provider: null, id: "big" }
  const three = { ...runner("Three"), kind: { ...memoryKind("Three", "Three").kind } }
  const runners = [one, two, three]
  const asks = createAppAsks()
  const knobs = createKnobs({
    cwd: "/",
    live: () => live,
    switcher: () => switcher,
    named: false,
    modesOf: (id) => Promise.resolve(modes[id] ?? []),
  })
  const models: ModelSource = {
    ...createModelSource({
      cwd: "/",
      live: () => live,
      asks,
      switcher,
      sends,
      knobs,
      runnerById: (id) => runners.find(({ kind }) => kind.id === id),
      nameOf: (id) => id,
      added: () => runners.map(({ kind }) => ({ id: kind.id, name: kind.name })),
      ensure: () => Promise.resolve(),
      definitions: () => [],
      whole: () => Promise.resolve(),
    }),
    listed: (id) =>
      id === "Two"
        ? [{ ref: big, label: "Big", note: "", resolves: null, efforts: [], images: true, window: null }]
        : [],
  }
  const pending = () =>
    Object.values(live.store.state.byId).find((item) => item.kind === "ask" && item.status === "pending")
  const answer = async (option: string) => {
    const ask = pending()
    if (ask?.kind !== "ask") throw new Error("nothing is asked")
    asks.answer(ask.requestId, { type: "option", option, note: null })
    await settle()
  }
  // As /model does.
  const move = async (to: string, talked = true) => {
    const agreed = await models.agree(to, big, { sends: false, talked })
    if (agreed) models.start(to, big, null, agreed)
    await settle()
    await starts.at(-1)?.ok()
    return agreed
  }

  const setup = await testRender(
    () => (
      <Show when={chat()} keyed>
        {(store) => (
          <App
            session={store.state}
            lists={store.lists}
            agent={live.runner.kind}
            caps={memoryCaps}
            model={() => null}
            workspace={{ cwd: "~/work", branch: null, version: "0.0.0" }}
            replay={null}
            settingsProblem={null}
            provider={provider}
            sessions={{ list: () => Promise.resolve({ entries: [], names: null }), open: () => {} }}
            switching={switcher}
            draft={draft}
            models={models}
            onClear={(typed) => {
              void switcher.startNew(live.runner, { waits: "start a new session", cleared: true, typed })
              return true
            }}
            onSubmit={(message, giveBack) => !switcher.active() && sends.send(message, giveBack)}
            onShell={(command) => sends.runShellCommand(store, command, false)}
            onWithdraw={sends.withdraw}
            onAnswer={() => {}}
            onQuit={() => {}}
          />
        )}
      </Show>
    ),
    { width: 100, height: 40 },
  )
  destroy = () => setup.renderer.destroy()
  startTheme(setup.renderer.nativeScene, "terminal")
  setChat(live.store)
  await settle()

  const type = async (text: string) => {
    await setup.mockInput.typeText(text)
    await settle()
  }
  const enter = async (text: string) => {
    await type(text)
    setup.mockInput.pressEnter()
    await settle()
  }
  const screen = async () => {
    await setup.renderOnce()
    return setup.captureCharFrame()
  }
  const pickOther = async () => {
    if (!isFavorite("Two", big)) toggleFavorite("Two", big)
    setup.mockInput.pressArrow("right", { shift: true })
    await settle()
  }
  const texts = () => agents.map((agent) => agent.sent.map((prompt) => prompt.text))
  return {
    agents,
    starts,
    discarded,
    copied,
    switcher,
    sends,
    one,
    two,
    type,
    enter,
    screen,
    spans: () => setup.captureSpans().lines.flatMap((line) => line.spans),
    texts,
    pickOther,
    answer,
    move,
    models,
    live: () => live,
  }
}

const entry = {
  ref: { agent: "Two", id: "saved" },
  title: "Saved",
  firstPrompt: "",
  cwd: "/",
  branch: null,
  model: null,
  modified: 0,
}

test("a pending model of another provider has that provider's name and color in the prompt", async () => {
  const { pickOther, screen, spans } = await app()
  expect(await screen()).toContain("Message One")
  await pickOther()
  const switching = await screen()
  expect(switching).toContain("Message Two")
  expect(switching).toContain("big · Two")
  expect(agentColor("Two").equals(agentColor("One"))).toBe(false)
  expect(
    spans()
      .find((span) => span.text.trim() === "big")
      ?.fg.equals(agentColor("Two")),
  ).toBe(true)
})

test("what is sent right after /clear waits, and goes to the new session once and in order", async () => {
  const { agents, starts, enter, type, screen, texts } = await app()
  await enter("/clear")
  await enter("hello")
  expect(await screen()).toMatch(/hello +queued/)
  await enter("!echo shell-output")
  await enter("/note this")
  await enter("bye")
  await type("half a")
  expect(texts()).toEqual([[]])
  await starts[0]?.ok()
  // A command goes out once the agent has told which ones it has.
  expect(texts()).toEqual([[], ["hello"]])
  expect(await screen()).toContain("❯ half a")
  // The `!` command runs in a real shell, and only what it said by then goes along.
  const ran = () => Object.values(agents[1]?.store.state.byId ?? {}).some((item) => item.kind === "tool" && item.result)
  // oxlint-disable-next-line no-await-in-loop
  for (let tries = 0; tries < 60 && !ran(); tries++) await settle()
  agents[1]?.store.event({
    type: "lists",
    lists: {
      commands: [
        { name: "note", description: "", argumentHint: "", aliases: [], builtin: false, setting: null, knob: null },
      ],
    },
    at: 0,
  })
  // oxlint-disable-next-line no-await-in-loop
  for (let tries = 0; tries < 60 && (texts()[1]?.length ?? 0) < 3; tries++) await settle()
  expect(texts()).toEqual([[], ["hello", "/note this", "bye"]])
  expect(agents[1]?.sent[1]?.command).toEqual({ name: "note", args: "this" })
  expect(agents[1]?.sent[2]?.context).toContain("shell-output")
  expect(agents.map(({ closed }) => closed)).toEqual([true, false])
  expect((await screen()).match(/▌ (hello|\/note this|bye)/g)).toHaveLength(3)
})

test("a `!` command of the session left stops, and the next session's output still reaches its agent", async () => {
  const { agents, starts, sends, enter } = await app()
  await enter("!trap 'sleep 0.3; exit' TERM; echo pid $$; while :; do sleep 0.05; done")
  let pid = Number.NaN
  while (Number.isNaN(pid)) {
    // oxlint-disable-next-line no-await-in-loop -- until the shell has started, which a busy machine makes slow
    await settle()
    const row = Object.values(agents[0]?.store.state.byId ?? {}).find((item) => item.kind === "tool")
    pid = Number(/pid (\d+)/.exec(row?.kind === "tool" ? row.result : "")?.[1])
  }
  await enter("/clear")
  await starts[0]?.ok()
  await enter("!echo from-the-second")
  await sends.stopShells()
  expect(() => process.kill(pid, 0)).toThrow()
  await enter("hi")
  expect(agents[1]?.sent[0]?.context).toContain("from-the-second")
})

test("a message sent while a saved session opens goes to that one", async () => {
  const { starts, switcher, enter, texts } = await app()
  void switcher.open(entry)
  await enter("go on")
  await starts[0]?.ok()
  expect(texts()).toEqual([[], ["go on"]])
})

test("the message that switches the provider goes out before the ones typed since, images too", async () => {
  const { agents, starts, switcher, two, enter, texts } = await app()
  const images = [{ mediaType: "image/png" as const, base64: "" }]
  const first = { text: "[Image 1] first", images, draft: { text: "", chips: [] }, checked: true }
  void switcher.startNew(two, { waits: "switch", first })
  await enter("second")
  await starts[0]?.ok()
  expect(texts()).toEqual([[], ["[Image 1] first", "second"]])
  expect(agents[1]?.name).toBe("Two")
  expect(agents[1]?.sent[0]?.images).toEqual(images)
})

test("a message that moves the conversation leaves the prompt as it goes out", async () => {
  const { agents, starts, enter, screen, texts, pickOther, answer } = await app()
  await enter("one")
  await pickOther()
  await enter("two")
  expect(await screen()).toContain("Switch and send")
  await answer("switch")
  await starts[0]?.ok()
  expect(texts()).toEqual([["one"], ["two"]])
  expect(agents[1]?.sent[0]?.context).toContain("one")
  expect(await screen()).toContain("❯ Message Two")
})

test("a message on another provider's model stays in the prompt while the agent runs a turn of its own", async () => {
  const { agents, enter, screen, texts, pickOther } = await app()
  await pickOther()
  agents[0]?.store.event({ type: "turn.step", prompts: [], at: 0 })
  await enter("keep me")
  expect(await screen()).toContain("keep me")
  expect(texts()).toEqual([[]])
})

test("a message whose switch is called off stays in the chat when the prompt holds another by then", async () => {
  const { enter, type, screen, texts, pickOther, models } = await app()
  await enter("one")
  await pickOther()
  const { promise, resolve } = Promise.withResolvers<null>()
  models.agree = () => promise
  await enter("two")
  await type("typed meanwhile")
  resolve(null)
  await settle()
  const shown = await screen()
  expect(shown).toMatch(/two +not sent/)
  expect(shown).toContain("❯ typed meanwhile")
  expect(texts()).toEqual([["one"]])
})

test("a message a mod still checks goes to no other session, and one it stops is not lost", async () => {
  const { starts, switcher, two, enter, type, screen, texts } = await app()
  const answers: ((text: string | null) => void)[] = []
  const remove = addSender({ mod: "slow", change: () => new Promise((resolve) => answers.push(resolve)) })
  try {
    await enter("stopped")
    await type("typed meanwhile")
    answers[0]?.(null)
    await settle()
    const shown = await screen()
    expect(shown).toMatch(/stopped +not sent/)
    expect(shown).toContain("❯ typed meanwhile")

    await enter("")
    void switcher.startNew(two, { waits: "switch" })
    await settle()
    await starts[0]?.ok()
    answers[1]?.("typed meanwhile")
    await settle()
    expect(texts()).toEqual([[], []])
    expect(await screen()).toContain("typed meanwhile")
  } finally {
    remove()
  }
})

test("a message the provider refused is no chat to move", async () => {
  const { agents, starts, enter, screen, texts, pickOther, live } = await app()
  live().agent.send = () => Promise.resolve({ ok: false, problem: "not signed in" })
  await enter("hello")
  expect(await screen()).toMatch(/hello +not sent/)
  await pickOther()
  await enter("")
  await starts[0]?.ok()
  expect(texts()).toEqual([[], ["hello"]])
  expect(agents[1]?.sent[0]?.context).toBeNull()
  expect(await screen()).not.toContain("moved")
})

test("when the new session does not start, nothing typed is lost and the old session goes on", async () => {
  const { agents, starts, enter, screen, texts } = await app()
  await enter("/clear")
  await enter("one")
  await enter("two")
  await starts[0]?.fail()
  const shown = await screen()
  expect(shown).toContain("❯ /clear")
  expect(shown).toMatch(/one +not sent/)
  expect(shown).toMatch(/two +not sent/)
  expect(texts()).toEqual([[]])
  expect(agents[0]?.closed).toBe(false)
  await enter(" ")
  await starts[1]?.ok()
  expect(agents.map(({ closed }) => closed)).toEqual([true, false])
})

test("a provider that dies at its start leaves the old session, which shows its last lines", async () => {
  const { agents, starts, enter, screen } = await app()
  await enter("/clear")
  await starts[0]?.fail(new Crashed({ text: "Pi exited with code 1", detail: ["cannot load extension"] }))
  const shown = await screen()
  expect(shown).toContain("cannot load extension")
  expect(shown).toContain("Pi exited with code 1")
  expect(agents[0]?.closed).toBe(false)
  expect(agents[0]?.store.state.status).toBe("idle")
})

test("a second switch and a quit leave no agent of an unfinished one running", async () => {
  const { agents, starts, switcher, two, enter, texts } = await app()
  void switcher.startNew(two, { waits: "switch" })
  await settle()
  void switcher.open(entry)
  await enter("hello")
  await starts[1]?.ok()
  await starts[0]?.ok()
  expect(texts()).toEqual([[], ["hello"], []])
  expect(agents.map(({ closed }) => closed)).toEqual([true, false, true])
  await enter("/clear")
  let quit = false
  void switcher.quit().then(() => (quit = true))
  await settle()
  expect(quit).toBe(false)
  await starts[2]?.ok()
  expect(quit).toBe(true)
  expect(agents[3]?.closed).toBe(true)
})

test("a mode picked while a session starts goes to the new one before what waits, and holds it back if refused", async () => {
  const { starts, switcher, enter, texts, screen } = await app()
  const taken: number[] = []
  await enter("/clear")
  await enter("hello")
  switcher.picked("mode", () => {
    taken.push(texts()[1]?.length ?? -1)
    return Promise.resolve({ ok: true, note: null })
  })
  await starts[0]?.ok()
  expect(taken).toEqual([0])
  expect(texts()).toEqual([[], ["hello"]])

  await enter("/clear")
  await enter("careful")
  switcher.picked("mode", () => Promise.resolve({ ok: false, problem: "no plan mode here" }))
  await starts[1]?.ok()
  expect(texts()).toEqual([[], ["hello"], []])
  const shown = await screen()
  expect(shown).toContain("no plan mode here")
  expect(shown).toContain("careful")
})

test("what a session keeps of the old one's mode is on the new one before anything waiting goes out", async () => {
  const { starts, switcher, two, enter, texts, screen } = await app()
  const first = { text: "read only, please", images: [], draft: { text: "", chips: [] }, checked: true }
  const seen: number[] = []
  const inherit = () => {
    seen.push(texts()[1]?.length ?? -1)
    return Promise.resolve({ ok: false as const, problem: "cannot start Two in plan mode" })
  }
  void switcher.startNew(two, { waits: "switch", first, inherit })
  await settle()
  await starts[0]?.ok()
  expect(seen).toEqual([0])
  expect(texts()).toEqual([[], []])
  const shown = await screen()
  expect(shown).toContain("cannot start Two in plan mode")
  expect(shown).toContain("read only, please")
  await enter(" ")
})

const said = (prompt: string): AgentEvent[] => [
  { type: "turn.open", prompts: [], endedTasks: [], at: 0 },
  { type: "user", prompt, text: prompt, images: [], to: null, history: true, cutPoint: true, at: 0 },
]

test("a copy from an earlier prompt has only what came before it, and the original stays as it was", async () => {
  const { agents, starts, discarded, copied, switcher, one, enter } = await app()
  // The prompt is on the page before the latest, which starts with the one after it.
  one.kind.history = (_, cursor) =>
    Promise.resolve(
      cursor === null
        ? { events: said("three"), earlier: "older" }
        : { events: [...said("one"), ...said("two")], earlier: null },
    )
  await enter("still here")
  const original = JSON.stringify(agents[0]?.store.state.items)
  const ref = { agent: "One", id: "first" }
  const prompts = (at: number) =>
    Object.values(agents[at]?.store.state.byId ?? {}).flatMap((item) => (item.kind === "user" ? [item.uuid] : []))

  const opened = switcher.copy({ ...entry, ref }, "two", {})
  await settle()
  await starts[0]?.ok()
  expect(await opened).toBe(true)
  expect(starts[0]?.options.resume).toEqual({ ref, fork: true, at: "two" })
  expect(prompts(1)).toEqual(["one"])
  expect(JSON.stringify(agents[0]?.store.state.items)).toBe(original)
  expect(agents[0]?.closed).toBe(true)

  // Left without a message the copy goes; with one it stays. The original is never deleted.
  void switcher.copy({ ...entry, ref: { agent: "One", id: "s1" } }, null, {})
  await settle()
  await starts[1]?.ok()
  await settle()
  expect(discarded).toEqual(["s1"])
  await enter("go on")
  void switcher.open(entry)
  await settle()
  await starts[2]?.ok()
  await settle()
  expect(discarded).toEqual(["s1"])
  // The session opened again is no copy, but one another process holds opens as one.
  one.kind.heldElsewhere = () => Promise.resolve(true)
  void switcher.open({ ...entry, ref })
  await settle()
  await starts[3]?.ok()
  await settle()
  expect(copied).toEqual(["s1", "s2", "s4"])
})

test("over several switches the whole chat goes along once, and shows above the session it moved to", async () => {
  const { agents, enter, move, screen, live } = await app()
  await enter("the cat is Tekir")
  await move("Two")
  await enter("the dog is Boncuk")
  await move("Three")
  // Nothing is said here, so it leaves no mark.
  await move("One", false)
  await enter("who are they")
  const context = agents[3]?.sent[0]?.context ?? ""
  for (const part of ["the cat is Tekir", "the dog is Boncuk", "One → Two · 2 messages moved"])
    expect(context.split(part)).toHaveLength(2)
  expect(context).not.toContain("Three → One")
  const shown = await screen()
  for (const part of ["the cat is Tekir", "One → Two · 2 messages moved", "the dog is Boncuk", "who are they"])
    expect(shown).toContain(part)
  const { state } = live().store
  expect(state.items.filter((id) => state.byId[id]?.kind === "user")).toHaveLength(1)
  const file = conversationMarkdown(state, { title: "T", model: "", cwd: "/", date: new Date(), agent: "One" })
  expect(file.indexOf("Tekir")).toBeLessThan(file.indexOf("## Two"))
  expect(file.indexOf("## Two")).toBeLessThan(file.indexOf("who are they"))

  // Read back from the provider's file.
  const again = createSession()
  const text = `${context}\n\nwho are they`
  again.event({ type: "user", prompt: "p", text, images: [], to: null, history: true, cutPoint: true, at: 0 })
  const read = (again.state.moved ?? []).flatMap((id) => {
    const item = again.state.byId[id]
    return item?.kind === "user" || item?.kind === "system" ? [item.text] : []
  })
  expect(read).toEqual([
    "the cat is Tekir",
    "One → Two · 2 messages moved",
    "the dog is Boncuk",
    "Two → One · 4 messages moved",
  ])
  expect(again.state.items).toHaveLength(1)
  expect(splitHandoff(text).text).toBe("who are they")
})

const mode = (id: string, kind: ModeRow["kind"]): ModeRow => ({
  id,
  label: id,
  description: "",
  kind,
  cycle: true,
  available: true,
  group: null,
})

test("a provider that would ask less gets the chat only on a yes, and staying keeps the message", async () => {
  const { agents, starts, enter, screen, pickOther, answer, models, live } = await app({
    Two: [mode("no-approvals", "bypass")],
  })
  live().store.event({ type: "lists", lists: { modes: [mode("plan", "plan")] }, at: 0 })
  live().store.event({ type: "mode", mode: "plan", at: 0 })
  const picked = models.agree("Two", { provider: null, id: "big" }, { sends: false, talked: false })
  await settle()
  const shown = await screen()
  expect(shown).toContain("Two runs every tool without asking. You are in")
  expect(shown.indexOf("Stay on One")).toBeLessThan(shown.indexOf("Switch anyway"))
  await answer("cancel")
  expect(await picked).toBeNull()
  await pickOther()
  await enter("change the files")
  await answer("cancel")
  expect(await screen()).toMatch(/❯ change the files/)
  expect(starts).toHaveLength(0)
  // Even when nobody asked, one that cannot keep the mode never takes the screen.
  models.start("Two", { provider: null, id: "big" }, null, { wider: false })
  await settle()
  await starts[0]?.ok()
  expect(live().runner.kind.name).toBe("One")
  expect(agents[1]?.closed).toBe(true)
  expect(await screen()).toContain("can't start Two in plan mode")
})

test("a switch says which `!` command it stops, and one during a turn is refused before any question", async () => {
  const { agents, starts, sends, enter, screen, answer, models } = await app()
  await enter("!sleep 30")
  const big = { provider: null, id: "big" }
  const agreed = models.agree("Two", big, { sends: false, talked: false })
  await settle()
  expect(await screen()).toContain("This stops the running ! command.")
  await answer("cancel")
  expect(await agreed).toBeNull()
  await sends.stopShells()
  agents[0]?.store.event({ type: "turn.step", prompts: [], at: 0 })
  expect(models.busy("Two")).toBe(true)
  expect(starts).toHaveLength(0)
})
