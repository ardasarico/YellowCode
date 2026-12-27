import { expect, test } from "bun:test"
import type { Agent, StartOptions } from "../agent/agent.ts"
import type { AgentEvent } from "../agent/events.ts"
import type { Outcome } from "../agent/ids.ts"
import type { ModeKind, ModeRow } from "../agent/lists.ts"
import { memoryCaps, memoryKind } from "../agent/memory-kind.ts"
import type { SessionStore } from "../session/session.ts"
import { type Child, type ChildResult, createChildren, type Launcher } from "./children.ts"

// Random sequences on a clock of their own, against a provider that is slow, says things out of order, refuses,
// ignores, works on by itself and dies. CHILDREN_RUNS and CHILDREN_SEED run more of them, or one again.
const RUNS = Number(process.env["CHILDREN_RUNS"] ?? 3000)
const SEED = Number(process.env["CHILDREN_SEED"] ?? 1)

const HELD_MS = 1500

const PARENT: ModeKind[] = ["plan", "default", "edits", "auto", "bypass"]
const width = (kind: ModeKind) => ["readonly", ...PARENT].indexOf(kind)

// How each provider's modes, answers and events behave, after the real ones.
type Style = "claude" | "codex" | "opencode" | "pi"
const MODES: Record<Style, ModeKind[]> = {
  claude: PARENT,
  codex: ["readonly", "plan", "edits", "bypass"],
  opencode: ["plan", "auto"],
  pi: ["bypass"],
}
const row = (kind: ModeKind): ModeRow => ({
  id: kind,
  label: kind,
  description: "",
  kind,
  cycle: true,
  available: true,
  group: null,
})

// The odds of what the provider does in one sequence.
type Plan = {
  delay: number
  refuses: number
  ignores: number
  dies: boolean
  // It never says that it took a prompt in.
  mute: boolean
  // It starts background tasks, a turn of its own on their end, and changes its mode itself.
  works: number
  reports: number
  moves: number
}

function randomFrom(seed: number) {
  let state = (seed * 2654435761) >>> 0
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state)
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296
  }
  return {
    upTo: (most: number) => next() * most,
    chance: (odds: number) => next() < odds,
    pick: <T>(...from: [T, ...T[]]): T => from[Math.floor(next() * from.length)] ?? from[0],
  }
}
type Random = ReturnType<typeof randomFrom>

function clockOf() {
  const queue: { at: number; run: () => void }[] = []
  let now = 0
  let waits = 0
  const after = (ms: number, run: () => void) => {
    const entry = { at: now + ms, run }
    queue.splice(queue.findLastIndex((other) => other.at <= entry.at) + 1, 0, entry)
    return () => {
      const index = queue.indexOf(entry)
      if (index !== -1) queue.splice(index, 1)
    }
  }
  return {
    now: () => now,
    waits: () => waits,
    after,
    every(beat: () => void) {
      waits++
      let cancel: (() => void) | null = null
      const again = () => {
        cancel = after(1000, () => {
          again()
          beat()
        })
      }
      again()
      return () => {
        waits--
        cancel?.()
      }
    },
    // Runs what is due in the next `ms`, and lets the promises settle after each step.
    async pass(ms: number, check: () => void) {
      const until = now + ms
      for (;;) {
        // oxlint-disable-next-line no-await-in-loop -- one step at a time
        for (let tick = 0; tick < 14; tick++) await Promise.resolve()
        check()
        const [first] = queue
        if (!first || first.at > until) break
        queue.shift()
        now = first.at
        first.run()
      }
      now = until
    },
  }
}
type Clock = ReturnType<typeof clockOf>

const at = 1
const done: Outcome = { ok: true, note: null }
const no: Outcome = { ok: false, problem: "no" }

// What runs keeps the rights it began with.
type Turn = { prompts: string[]; itself: boolean; began: ModeKind }
type Real = {
  mode: ModeKind
  // The access codex has, in its plan mode too.
  access: ModeKind
  asks: boolean
  turn: Turn | null
  tasks: Map<string, ModeKind>
  runs: boolean
  // Its own changes of mode still on their way to the child, and the calls not answered.
  unheard: number
  switches: number
  interrupts: number
  texts: Map<string, string>
  problems: string[]
  // How wide it runs.
  kind(): ModeKind
}

// What the provider really does, which the child only hears of later.
function provider(style: Style, plan: Plan, random: Random, clock: Clock, options: StartOptions, store: SessionStore) {
  const { chance, upTo, pick } = random
  const mode: ModeKind =
    (["readonly", ...PARENT] as const).find((kind) => kind === options.mode) ?? pick("edits", "readonly")
  const real: Real = {
    mode,
    access: mode,
    asks: options.asks ?? false,
    turn: null,
    tasks: new Map(),
    runs: true,
    unheard: 0,
    switches: 0,
    interrupts: 0,
    texts: new Map(),
    problems: [],
    kind() {
      if (style === "opencode" && real.mode === "auto" && real.asks) return "default"
      return style === "codex" && real.mode === "plan" && real.access !== "readonly" ? real.access : real.mode
    },
  }
  const inbox: string[] = []
  // When each prompt went out, against the interrupts.
  const order = new Map<string, number>()
  let ordered = 0
  let count = 0
  let reports = 0
  let stopNext = false

  // Requests and events each keep their order; replies come between the events on claude alone.
  const lanes = { up: 0, down: 0, reply: 0 }
  function over(lane: keyof typeof lanes, run: () => void) {
    lanes[lane] = Math.max(lanes[lane], clock.now() + upTo(plan.delay))
    clock.after(lanes[lane] - clock.now(), run)
  }
  const tell = (event: AgentEvent, then = () => {}) =>
    over("down", () => {
      store.event(event)
      then()
    })
  const request = (work: () => Outcome) =>
    new Promise<Outcome>((resolve) => {
      over("up", () => {
        const outcome = real.runs ? work() : no
        over(style === "claude" ? "down" : "reply", () => resolve(outcome))
      })
    })

  const user = (prompt: string): AgentEvent => ({
    type: "user",
    prompt,
    text: real.texts.get(prompt) ?? "",
    images: [],
    to: null,
    history: false,
    cutPoint: true,
    at,
  })
  function took(prompts: string[], later: boolean) {
    if (plan.mute || prompts.length === 0) return
    if (style === "codex" || style === "pi") for (const prompt of prompts) tell(user(prompt))
    if (style === "claude" || style === "opencode" || later) tell({ type: "user.taken", prompts, at })
  }

  function begin(prompts: string[], later: boolean) {
    const turn: Turn = { prompts, itself: prompts.length === 0, began: real.kind() }
    real.turn = turn
    if (style === "claude") took(prompts, later)
    tell({ type: "turn.open", prompts: [], endedTasks: [], at })
    if (style === "claude") tell({ type: "mode", mode: real.mode, at })
    else took(prompts, later)
    const lasts = stopNext ? 1 : chance(0.1) ? 20_000 : upTo(3000)
    if (chance(plan.works)) clock.after(upTo(lasts), () => real.turn === turn && startTask())
    if (chance(plan.moves)) clock.after(upTo(lasts), () => real.turn === turn && move())
    clock.after(lasts, () => end(turn, stopNext))
  }

  function end(turn: Turn, interrupted: boolean) {
    if (real.turn !== turn || !real.runs) return
    real.turn = null
    stopNext = false
    const said = turn.itself ? "itself" : `did ${turn.prompts.map((prompt) => real.texts.get(prompt)).join(" ")}`
    const local = said.includes("/local")
    if (!interrupted && !local) {
      const part = `t${++count}`
      tell({ type: "text.start", part, parent: null, text: said, local: false, quiet: false, at })
      tell({ type: "text.end", part, text: null, at })
    }
    tell({
      type: "turn.end",
      error: null,
      interrupted,
      local,
      durationMs: 1,
      inputTokens: 0,
      outputTokens: 0,
      tokens: 0,
      sessionCostUsd: null,
      prompts: style === "claude" && !plan.mute ? turn.prompts : [],
      at,
    })
    next(true)
  }

  function next(later: boolean) {
    clock.after(upTo(pick(20, 600)), () => {
      if (!real.runs || real.turn || inbox.length + reports === 0) return
      const prompts = inbox.splice(0)
      if (prompts.length === 0) reports = 0
      begin(prompts, later)
    })
  }

  const tellTasks = () =>
    tell({
      type: "tasks.background",
      tasks: [...real.tasks.keys()].map((id) => ({ id, kind: "shell", taskType: "", description: id, parent: null })),
      at,
    })
  function startTask() {
    const id = `task${++count}`
    real.tasks.set(id, real.kind())
    tellTasks()
    if (chance(0.5)) clock.after(upTo(10_000), () => endTask(id))
  }
  function endTask(id: string) {
    if (!real.runs || !real.tasks.delete(id)) return
    tellTasks()
    if (!chance(plan.reports)) return
    reports++
    next(true)
  }

  function move() {
    real.mode = pick("plan", ...MODES[style])
    real.unheard++
    tell({ type: "mode", mode: real.mode, at }, () => real.unheard--)
  }

  if (plan.dies)
    clock.after(upTo(20_000), () => {
      real.runs = false
      tell({ type: "ended", problem: { text: "gone", detail: [] }, at })
    })

  if (style !== "codex") tell({ type: "mode", mode: real.mode, at })

  // claude takes a switch at once and makes it later, and a newer one replaces it.
  let held: { go: () => void; cancel: () => void; changes: boolean } | null = null
  function claudeMode(to: ModeKind): Promise<Outcome> {
    held?.cancel()
    const changes = to !== real.mode
    const go = () => {
      held = null
      if (changes) real.switches++
      const asked = request(() => {
        if (chance(plan.refuses)) return no
        real.mode = to
        return done
      })
      void asked.then((outcome) => {
        if (changes) real.switches--
        if (outcome.ok) store.setPermissionMode(to)
      })
    }
    held = { go, cancel: clock.after(300, go), changes }
    return Promise.resolve(done)
  }

  const agent: Pick<Agent, "events" | "setMode" | "send" | "interrupt" | "tasks" | "close"> = {
    events: { [Symbol.asyncIterator]: () => ({ next: () => new Promise(() => {}) }) },
    setMode(id, asks) {
      const to = MODES[style].find((kind) => kind === id) ?? "bypass"
      // One to the mode it is in changes nothing, and one it made itself may pass for the one asked for.
      if ((real.switches > 0 || held?.changes) && plan.moves === 0) real.problems.push("switched twice at once")
      if (style === "claude") return claudeMode(to)
      real.switches++
      return request(() => {
        if (chance(plan.refuses) || style === "pi") return no
        // opencode puts the asks on before the switch and takes them off after it, and each can be refused.
        if (asks) real.asks = true
        if (asks !== undefined && chance(plan.refuses)) return no
        if (real.mode !== to) tell({ type: "mode", mode: to, at })
        real.mode = to
        if (to !== "plan") real.access = to
        if (asks === false && chance(plan.refuses)) return no
        if (asks === false) real.asks = false
        // Its rules hold for the calls of a turn that has begun too.
        if (asks && real.turn) real.turn.began = real.kind()
        return done
      }).finally(() => real.switches--)
    },
    send(prompt) {
      held?.cancel()
      held?.go()
      real.texts.set(prompt.id, prompt.text)
      order.set(prompt.id, ++ordered)
      if (style === "claude") store.event(user(prompt.id))
      return request(() => {
        const { turn } = real
        inbox.push(prompt.id)
        if (style === "opencode") tell(user(prompt.id))
        if (!turn) next(false)
        // These two take a prompt into the turn that runs.
        else if (style === "claude" || style === "opencode")
          clock.after(upTo(1000), () => {
            if (real.turn !== turn) return
            const prompts = inbox.splice(0)
            Object.assign(turn, { prompts: [...turn.prompts, ...prompts], itself: false })
            took(prompts, true)
          })
        return done
      })
    },
    interrupt() {
      const asked = ++ordered
      real.interrupts++
      return request(() => {
        const { turn } = real
        if (!turn && style === "codex" && inbox.length > 0) stopNext = true
        if (!turn) return style === "claude" || stopNext ? done : no
        if (chance(plan.ignores)) return done
        if (turn.prompts.some((prompt) => (order.get(prompt) ?? 0) > asked)) real.problems.push("interrupted late")
        end(turn, true)
        return done
      }).finally(() => real.interrupts--)
    },
    tasks: {
      stop: (id) =>
        request(() => {
          if (!chance(plan.ignores)) endTask(id)
          return done
        }),
      background: () => Promise.resolve(no),
    },
    close() {
      real.runs = false
      return Promise.resolve()
    },
  }
  return { agent, real }
}

// What a child has to do, by what it was told and what its provider really did.
type Watch = {
  child: Child
  style: Style
  plan: Plan
  // The parent's mode it was let in under, and the mode it got.
  parent: ModeKind
  given: ModeKind
  real: Real | null
  // Messages it took, not sent yet; and the prompt that is out.
  waiting: string[]
  out: string | null
  userStopped: boolean
  stopsOpen: number
  // Told that its work was stopped, in all and since its last message.
  stops: number
  halted: boolean
  asked: number[]
  // Since when it runs what it should not.
  past: number | null
}

const over = ({ state }: Child) => state === "failed" || state === "closed" || state === "stopped"

async function sequence(seed: number): Promise<string[]> {
  const random = randomFrom(seed)
  const { chance, pick, upTo } = random
  const clock = clockOf()
  const memory = await memoryKind().kind.start(START)
  const log: string[] = []
  const wrongs = new Set<string>()
  const note = (text: string) => log.push(`${clock.now().toFixed(0)} ms ${text}`)
  const wrong = (text: string) => {
    if (!wrongs.has(text)) note(`WRONG ${text}`)
    wrongs.add(text)
  }
  const anyParent = () => pick("plan", ...PARENT)
  let parent = anyParent()
  const limit = pick(1, 1, 2)
  const watches: Watch[] = []
  const starting: Omit<Watch, "child">[] = []
  let words = 0
  const holds = chance(0.5)
  const word = () => `${chance(0.1) ? "/local " : ""}w${++words}.`

  // What the child may run in now: what it was given, or less while the session is narrower.
  function allowed({ style, parent: then, given }: Watch): ModeKind | null {
    if (width(parent) >= width(then) || width(parent) >= width(given)) return given
    // Only a free mode, which a session as free lends it.
    if (style === "pi") return parent === "auto" ? given : null
    return widest(style)
  }
  function widest(style: Style): ModeKind {
    // Codex asks before an edit in its read-only mode, and makes none in its plan mode.
    if (style === "codex" && parent === "default") return "readonly"
    const kinds: ModeKind[] = style === "opencode" ? ["plan", "default", "auto"] : MODES[style]
    return kinds.findLast((kind) => width(kind) <= width(parent)) ?? "bypass"
  }
  const past = (watch: Watch, kind: ModeKind) => width(kind) > Math.max(width(parent), width(allowed(watch) ?? parent))

  const children = createChildren({
    limit: () => limit,
    parentMode: () => parent,
    confirm: () => Promise.resolve(true),
    now: () => clock.now(),
    ...(holds && { held: (then: () => void) => clock.after(HELD_MS, then) }),
    every: (beat) => clock.every(beat),
    onChange(child) {
      const [next] = starting.splice(0)
      if (next) watches.push(Object.assign(next, { child }))
    },
    onResult(child, result) {
      note(`${child.id} told ${JSON.stringify(result)}`)
      const watch = watches.find((one) => one.child === child)
      if (watch) hear(watch, result)
    },
  })

  function hear(watch: Watch, result: ChildResult) {
    const { child, real, plan, waiting } = watch
    const { id, state } = child
    const lost = result.error?.endsWith("so the message was not sent") ?? false
    const stopped = result.stopped !== undefined && result.by === undefined
    if (stopped && watch.halted) wrong(`${id} told twice of one stop`)
    if (stopped) watch.stops++
    if (stopped) watch.halted = true
    if (watch.out !== null && (state === "failed" || !lost)) {
      const text = real?.texts.get(watch.out) ?? ""
      const answered = result.text.includes(text)
      const cut =
        stopped || result.error !== null || result.by !== undefined || watch.userStopped || text.includes("/local")
      if (!answered && !plan.mute && (result.text || !cut)) wrong(`${id} told "${result.text}" for "${text}"`)
      watch.out = null
    } else if (result.text) wrong(`${id} told "${result.text}" again`)
    else if (!lost && !stopped && state !== "failed") wrong(`${id} told of nothing`)
    if (lost !== waiting.length > 0 && (lost || (state === "failed" && child.agent)))
      wrong(`${id} told ${lost ? "a loss of nothing" : "no loss"}`)
    if (lost || state === "failed") waiting.length = 0
  }

  function launch(watch: () => Watch, style: Style, plan: Plan): Launcher["start"] {
    return async (options, store) => {
      const { agent, real } = provider(style, plan, random, clock, options, store)
      const own = watch()
      const { id } = own.child
      own.real = real
      await new Promise<void>((resolve) => void clock.after(upTo(plan.delay * 4), resolve))
      if (plan.dies && chance(0.2)) throw new Error("no binary")
      return {
        ...memory,
        ...agent,
        setMode(mode, asks) {
          note(`${id} switched to ${mode}${asks ? " with asks" : ""}`)
          return agent.setMode(mode, asks)
        },
        send(prompt) {
          const kind = real.kind()
          note(`${id} sent "${prompt.text}" in ${kind}`)
          if (real.unheard === 0 && kind !== allowed(own)) wrong(`${id} sent in ${kind}, not ${allowed(own)}`)
          if (real.interrupts > 0) wrong(`${id} sent over an interrupt`)
          if (own.out !== null) wrong(`${id} sent over a prompt`)
          if (prompt.text !== own.waiting.join("\n\n")) wrong(`${id} sent another message`)
          Object.assign(own, { waiting: [], out: prompt.id, userStopped: false, halted: false })
          return agent.send(prompt)
        },
        interrupt() {
          note(`${id} interrupted`)
          own.asked.push(clock.now())
          return agent.interrupt()
        },
        tasks: {
          ...agent.tasks,
          stop(task) {
            own.asked.push(clock.now())
            return agent.tasks.stop(task)
          },
        },
      }
    }
  }

  async function spawn() {
    const style = pick<Style>("claude", "claude", "codex", "opencode", "opencode", "pi")
    const fault = pick("none", "none", "refuses", "ignores", "dies", "mute")
    const plan: Plan = {
      delay: pick(0, 5, 100, 500),
      refuses: fault === "refuses" ? pick(0.3, 1) : 0,
      ignores: fault === "ignores" ? pick(0.3, 1) : 0,
      dies: fault === "dies",
      mute: fault === "mute",
      works: pick(0, 0.5),
      reports: pick(0, 0.7),
      moves: style === "claude" ? pick(0, 0.3) : 0,
    }
    const prompt = word()
    const watch = {
      style,
      plan,
      parent,
      given: widest(style),
      real: null,
      waiting: [prompt],
      out: null,
      userStopped: false,
      stopsOpen: 0,
      stops: 0,
      halted: false,
      asked: [],
      past: null,
    }
    note(`c${watches.length + 1} is ${style}, given ${watch.given}, ${JSON.stringify(plan)}`)
    starting.push(watch)
    const index = watches.length
    const own = () => {
      const found = watches[index]
      if (!found) throw new Error("started before it was told")
      return found
    }
    await children.spawn({
      launcher: {
        id: style,
        name: "Fake",
        caps: { ...memoryCaps, instructions: true, switchesAsks: style === "opencode" },
        ...(style === "opencode" && { asking: "auto" }),
        start: launch(own, style, plan),
      },
      definition: null,
      model: { provider: null, id: "m" },
      task: prompt,
      prompt,
      cwd: "/work",
      modes: MODES[style].map(row),
    })
  }

  async function act() {
    const watch = watches[Math.floor(upTo(watches.length))]
    if (!watch || (watches.length < 3 && chance(0.1))) return spawn()
    const { child, waiting } = watch
    const { id } = child
    const what = pick(
      "mode",
      "mode",
      "mode",
      "send",
      "send",
      "send",
      "send",
      "stop",
      "stop",
      chance(0.3) ? "close" : "mode",
    )
    if (what === "mode") {
      parent = anyParent()
      note(`the session goes to ${parent}`)
      // The narrower mode counts from its last change on.
      if (holds) for (const one of watches) if (one.past !== null) one.past = clock.now()
      children.modeChanged()
    } else if (what === "send") {
      const text = word()
      const sent = children.send(id, text)
      note(`${id} given "${text}": ${sent.ok}`)
      if (sent.ok) waiting.push(text)
      else if (!over(child) && allowed(watch) !== null) wrong(`${id} refused a message: ${sent.problem}`)
    } else {
      note(`${id} asked to ${what}`)
      waiting.length = 0
      watch.userStopped = true
      if (what === "close") return void children.close(id)
      watch.stopsOpen++
      void children.stop(id).then((outcome) => {
        watch.stopsOpen--
        const stays = !outcome.ok && outcome.problem === "Fake did not stop"
        if (stays && watch.plan.ignores === 0 && !watch.plan.mute) wrong(`${id} did not stop`)
      })
    }
  }

  function check() {
    const list = children.list()
    if (list.filter((child) => child.state === "running").length > limit) wrong("too many run")
    if (watches.filter((watch) => watch.out !== null && !over(watch.child)).length > limit) wrong("too many are out")
    for (const watch of watches) {
      const { child, real, plan, style } = watch
      const { id, problem } = child
      for (const one of real?.problems ?? []) wrong(`${id} ${one}`)
      // Unless the child narrowed itself, what runs may do no more than it began with.
      const began = real?.runs ? [...real.tasks.values(), ...(real.turn ? [real.turn.began] : [])] : []
      const kinds = real && began.length > 0 ? [real.kind(), ...(plan.moves === 0 ? began : [])] : []
      const wide = kinds.some((kind) => past(watch, kind)) || (watch.halted && real?.runs && real.turn?.itself)
      watch.past = wide ? (watch.past ?? clock.now()) : null
      // Its deadline, and what the news takes to get there and back.
      if (watch.past !== null && clock.now() - watch.past > HELD_MS + 5000 + 6 * plan.delay) wrong(`${id} works on`)
      if (child.state !== "failed" || !child.agent || plan.dies) continue
      // One that cannot be switched is closed only for a turn it began itself.
      const stays = plan.reports === 0 || (plan.refuses === 0 && style !== "pi")
      if (plan.ignores === 0 && stays) wrong(`${id} failed: ${problem}`)
      const asked = watch.asked.filter((time) => time > (child.endedAt ?? 0) - 5500).length
      if (problem?.includes("did not stop") && plan.delay <= 100 && asked < 4) wrong(`${id} was not asked again`)
    }
  }

  await spawn()
  const steps = 4 + upTo(14)
  for (let step = 0; step < steps; step++) {
    // oxlint-disable-next-line no-await-in-loop -- one after the other
    await act()
    // oxlint-disable-next-line no-await-in-loop -- one after the other
    await clock.pass(chance(0.3) ? 0 : upTo(pick(10, 400, 3000, 12_000)), check)
  }
  await clock.pass(300_000, check)

  for (const watch of watches) {
    const { child, real, plan, waiting, out } = watch
    const { id, state } = child
    if (watch.stopsOpen > 0) wrong(`${id} never said that it stopped`)
    if (state === "running" || state === "queued") wrong(`${id} is still ${state}`)
    if (state === "idle" || state === "failed") {
      if (waiting.length > 0 || out !== null) wrong(`${id} never told of its last message`)
    }
    if (state !== "idle") continue
    const notices = Object.values(child.store.state.byId).filter(
      (item) => item.kind === "system" && item.text.startsWith("Stopped: "),
    )
    if (notices.length !== watch.stops) wrong(`${id} stopped ${notices.length} times and told ${watch.stops}`)
    if (real && plan.refuses === 0 && allowed(watch) !== null && past(watch, real.kind()))
      wrong(`${id} is left too wide`)
  }
  await children.closeAll()
  if (clock.waits() > 0) wrong("a wait goes on after the close")
  return wrongs.size === 0 ? [] : [`seed ${seed}`, ...log]
}

const START: StartOptions = {
  cwd: "/work",
  resume: null,
  mode: null,
  defaultMode: null,
  model: null,
  effort: null,
  extraEffort: false,
  thinking: true,
  instructions: [],
  skills: [],
  clientTools: [],
  mcpServers: [],
  ephemeral: true,
  plain: true,
}

test("a child stays within its session's mode, and each of its messages is told of once", async () => {
  for (let seed = SEED; seed < SEED + RUNS; seed++)
    // oxlint-disable-next-line no-await-in-loop -- one sequence at a time
    expect(await sequence(seed)).toEqual([])
}, 600_000)
