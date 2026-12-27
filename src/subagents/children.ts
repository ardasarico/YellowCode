import { modelText } from "../models/named.ts"
import type { Agent, AgentKind, Prompt, StartOptions } from "../agent/agent.ts"
import type { AgentEvent } from "../agent/events.ts"
import type { AgentKindId, ModeId, ModelRef, Outcome } from "../agent/ids.ts"
import type { ModeKind, ModeRow } from "../agent/lists.ts"
import { follow, showEarly } from "../session/follow.ts"
import { createSession, type SessionStore } from "../session/session.ts"
import { oneLine } from "../text.ts"
import type { Definition } from "./definitions.ts"
import { childMode, FREE, narrower, type Permissions } from "./mode.ts"
import { errorText } from "../errors.ts"

export type ChildState = "queued" | "running" | "idle" | "failed" | "stopped" | "closed"

// A provider as a child starts on it. claude feeds the store it is given; the others' events are followed into it.
export type Launcher = Pick<AgentKind, "id" | "name" | "caps"> & {
  start(options: StartOptions, store: SessionStore): Promise<Agent>
  // The prompt in the child's chat as it goes out; showEarly when not given.
  show?(store: SessionStore, prompt: Prompt): void
  // It answers an ask from the ask in its own store, so its asks stay there too.
  keepsAsks?: boolean
  // A mode it can run with every edit and shell command asked, for a parent that asks.
  asking?: ModeId
  // StartOptions.plain leaves out the user's plugins and MCP servers; without it the child always has them.
  plain?: boolean
}

export type Child = {
  id: string
  // The agent definition's name, or "bare".
  name: string
  provider: AgentKindId
  model: ModelRef
  task: string
  permissions: Permissions
  state: ChildState
  // When its latest turn started.
  startedAt: number | null
  // When its last turn ended, or when it failed, stopped or closed.
  endedAt: number | null
  problem: string | null
  store: SessionStore
  agent: Agent | null
}

// At each turn end. `files`: what the child's edit and write calls changed; a shell command's changes are missed.
// `stopped`: why the turn was stopped. `ended`: the background work that was stopped with it. `by`: who asked for the
// stop, when it was not YellowCode.
export type ChildResult = {
  text: string
  files: string[]
  durationMs: number
  error: string | null
  stopped?: string
  ended?: string[]
  by?: Stopper
  // What the user wrote to the child themselves, which this answers.
  wrote?: string[]
  // It goes on with a message the user wrote to it meanwhile.
  goesOn?: boolean
}

export type Stopper = "user" | "agent"

export type SpawnRequest = {
  launcher: Launcher
  // null: a bare child, with no definition.
  definition: Pick<Definition, "name" | "permissions" | "plugins" | "instructions"> | null
  model: ModelRef
  task: string
  prompt: string
  cwd: string
  // The provider's modes, to pick the child's from.
  modes: ModeRow[]
  // The id `reserve` gave, for one the model was already told about.
  id?: string
  // It starts only on the user's yes to `confirm`, and not at all where none is needed.
  mustAsk?: boolean
  // Called when the user is asked first, so the caller need not wait for the answer, with the id the child will have.
  asking?(id: string): void
}

export type ChildrenOptions = {
  // How many children may run at once.
  limit(): number
  // Read again for every prompt a child gets.
  parentMode(): ModeKind
  // The user's yes for a child whose narrowest mode is wider than allowed.
  confirm(text: string, task: string): Promise<boolean>
  onResult(child: Child, result: ChildResult): void
  onChange?(child: Child): void
  // The child's work is being stopped, so its open asks go now.
  halted?(child: Child): void
  // True when the event stays out of the child's store, as its asks do.
  take?(child: Child, event: AgentEvent, launcher: Launcher): boolean
  close?(agent: Agent): Promise<void>
  now?(): number
  // Calls `beat` every BEAT_MS until the function it gives back is called; a test has a clock of its own.
  every?: (beat: () => void) => () => void
  // Calls `then` once the session's mode has held for a moment, until the function it gives back is called: Shift+Tab
  // passes through modes on its way to another, and those stop no work. Without it every mode counts at once.
  held?: (then: () => void) => () => void
  relay?: StartOptions["relay"]
  skills?: string[]
  // The shared MCP servers, which a child gets when it keeps the user's own.
  mcp?(): Pick<StartOptions, "mcpServers" | "ownMcp" | "ownMemory">
  // The saved "Providers' plugins". A child follows it unless its file says `plugins: true`.
  plugins?(): boolean
}

type Allowed = { mode: ModeRow; asks: boolean; parent: ModeKind }

// A prompt that went out and whose turn has not ended.
type Out = {
  id: string
  // What of it the user wrote to the child.
  wrote: string[]
  // The provider took it in, so the next turn that ends is its turn.
  taken: boolean
  // How a turn ended that came before the provider took it in, most likely one the child began itself.
  ended: { error: string | null } | null
}

// The child's work is being stopped.
type Halt = {
  // The background work and turns of its own too, for a narrower mode; else the prompt's turn, for the user.
  all: boolean
  // What was asked to stop since the last beat.
  asked: Set<string>
  done: PromiseWithResolvers<Outcome>
}

type Switch = {
  to: Allowed
  answered: boolean
  problem: string | null
}

type Wait = "stop" | "narrow" | "mode" | "turn" | "answer"

type Run = {
  launcher: Launcher
  options: StartOptions
  // The prompt that waits for a free slot, or for the child to be ready for it.
  pending: string | null
  // What of it the user wrote to the child themselves.
  wrote: string[]
  // The instructions, for a provider that takes none at start.
  preface: string | null
  // Where the turn's items begin in the store.
  mark: number
  // With the provider's modes, what each prompt's mode is worked out from again.
  permissions: Permissions
  modes: ModeRow[]
  // The widest the child may go back to, and the parent's mode that was allowed under.
  allowed: Allowed
  // The mode it runs in. While a switch is not confirmed `id` is null and `kind` the widest it can be in. `own`: it went
  // there by itself.
  actual: { id: ModeId | null; kind: ModeKind; own: boolean }
  // The mode it was started in or last said; some say nothing when they are in the one asked for.
  said: ModeId | null
  // Its session may have rules that ask before every edit and command. They are made from the mode's, which can change,
  // so they are set again for each message (`stale`).
  asks: boolean
  stale: boolean
  switching: Switch | null
  // The last switch failed; an idle child is not switched again until something changes.
  stuck: boolean
  // The agent has a turn open, ours or one it began by itself.
  open: boolean
  prompt: Out | null
  // The provider says when it takes a prompt in; when not, the prompt's own event says so. Known after the first prompt,
  // which no turn of the child's own can come before.
  tells: boolean | null
  halt: Halt | null
  // Its work was stopped for a narrower mode, and it has had no message since.
  halted: boolean
  // Why that was, until the main agent is told, and the background work that went with it.
  untold: string | null
  ended: string[]
  // Who asked for the stop that is untold, when a narrower mode did not.
  stopper: Stopper | null
  // It began a turn by itself in a mode too wide, and has not been switched since.
  itself: boolean
  // Its provider's calls that are not answered yet.
  calls: Set<string>
  waiting: { what: Wait; beats: number; end: () => void } | null
  woken: boolean
}

type Entry = { child: Child; run: Run }

// Why a child stops when the user rewinds past the turn that asked for its work.
export const UNDONE = "the turn that asked for this work was rewound"
const STOPPED: Record<Stopper, string> = { user: "the user stopped it", agent: "you stopped it" }

// What a read-only agent is told beside its own instructions, as not every provider passes on why it was refused.
export const READ_ONLY =
  "You are read-only. YellowCode refuses every edit, and every command that needs permission. When something should be " +
  "changed, say in your reply what and where, and leave the change to the agent that gave you the task."

const EDITS = new Set(["edit", "write"])
// What lets a child go on.
const WAKES = new Set<AgentEvent["type"]>([
  "turn.open",
  "turn.end",
  "task.start",
  "task.end",
  "tasks.background",
  "reset",
])
// A child that is waited for is looked at again each beat, and one that stops is asked again.
const BEAT_MS = 1000
const STOP_BEATS = 5
const SWITCH_BEATS = 10
const TURN = "turn"
const MOVED_TO: Record<ModeKind, string> = {
  readonly: "read-only mode",
  plan: "plan mode",
  default: "manual mode",
  edits: "accept edits mode",
  auto: "auto mode",
  bypass: "bypass mode",
  other: "a narrower mode",
}

export { modelText }

export const nameOf = (child: Child) => (child.name === "bare" ? modelText(child.model) : child.name)

function lastText(store: SessionStore, from: number): string {
  const { items, byId } = store.state
  for (let index = items.length - 1; index >= from; index--) {
    const item = byId[items[index] ?? ""]
    if (item?.kind === "text" && !item.quiet && !item.local) return item.markdown
  }
  return ""
}

function changedFiles(store: SessionStore, from: number): string[] {
  const { items, byId } = store.state
  const paths = new Set<string>()
  for (const id of items.slice(from)) {
    const item = byId[id]
    if (item?.kind !== "tool" || !EDITS.has(item.toolKind) || item.status !== "done") continue
    if (item.files.length > 0) for (const file of item.files) paths.add(file.path)
    else if (item.summary) paths.add(item.summary)
  }
  return [...paths]
}

// What was asked for, and what the provider has instead.
function whyAsked(launcher: Launcher, mode: ModeRow, permissions: Permissions, parent: ModeKind): string {
  const has =
    mode.kind === "bypass"
      ? `${launcher.name} runs every tool without asking`
      : mode.kind === "plan"
        ? `${launcher.name}'s ${mode.label} mode can run commands`
        : `${launcher.name}'s narrowest mode is ${mode.label}`
  if (permissions === "read-only") return `It is read-only, and ${has}.`
  if (permissions === "edits" && FREE.has(parent)) return `It may only edit files, and ${has}.`
  const session = parent === "other" ? "a mode of its own" : MOVED_TO[parent]
  return `Your session is in ${session}, and ${has}.`
}

// From the parent's mode now, never past what the child was allowed; null when the provider has no mode that narrow.
function modeFor({ launcher, permissions, modes, allowed }: Run, parent: ModeKind): Allowed | null {
  if (!narrower(parent, allowed.parent) || !narrower(parent, allowed.mode.kind)) return allowed
  const fit = childMode(parent, permissions, modes, launcher.asking)
  return fit.fit === "ok" ? { mode: fit.mode, asks: fit.asks, parent } : null
}

const noMode = (launcher: Launcher) => `${launcher.name} has no mode as narrow as your session's`

// The mode an open child's next prompt runs in, or why it cannot run one.
function nextMode(run: Run, parent: ModeKind): Allowed | string {
  const next = modeFor(run, parent)
  if (!next) return noMode(run.launcher)
  // Plan denies edits but runs commands, so a child that asks goes on asking in it.
  if (run.launcher.caps.switchesAsks) return { ...next, asks: next.asks || (run.asks && next.mode.kind === "plan") }
  // Elsewhere the asks for every edit and command are set when the session starts.
  if (next.asks !== run.asks) return `${run.launcher.name} can't switch an open subagent to your session's mode`
  return next
}

// How wide a mode of the child's is. One of unknown width counts as the widest.
function widthOf({ launcher, modes }: Run, id: ModeId, asks: boolean): ModeKind {
  // The asking mode is a free one until the session's rules make it ask.
  if (asks && id === launcher.asking) return "default"
  const kind = modes.find((row) => row.id === id)?.kind ?? "other"
  return kind === "other" ? "bypass" : kind
}

const wider = (one: ModeKind, other: ModeKind) => (narrower(one, other) ? other : one)

// Wider than both the parent's mode and what the child may run in under it.
const tooWide = (run: Run, parent: ModeKind) =>
  narrower(parent, run.actual.kind) && narrower(modeFor(run, parent)?.mode.kind ?? parent, run.actual.kind)

// Its background shells and nested agents, and whatever its turn runs.
const tasksRunning = (store: SessionStore) =>
  Object.values(store.state.tasks)
    .filter((task) => task.state === "running")
    .map((task) => task.id)

export const gone = ({ state }: Child) => state === "failed" || state === "stopped" || state === "closed"

// Codex's Plan gives back the access from before it when it ends, so a child is made read-only before it goes into it.
const accessBefore = (mode: ModeRow, modes: ModeRow[]) =>
  mode.kind === "plan" ? modes.find((row) => row.kind === "readonly" && row.available && row.group === null) : undefined

const reasonFor = ({ actual }: Run, parent: ModeKind) =>
  actual.own ? `it went past the session's ${MOVED_TO[parent]}` : `the session moved to ${MOVED_TO[parent]}`

const notSent = (problem: string) => `${problem}, so the message was not sent`

// A message that did not go out stays in the child's view, as nothing else has its text.
const showUnsent = ({ child, run }: Entry, why: string, at: number) =>
  child.store.event({
    type: "notice",
    level: "warning",
    text: `${why}, so this message was not sent:\n${run.pending}`,
    at,
  })
const OK: Outcome = { ok: true, note: null }

const late = ({ waiting }: Run, what: Wait, beats: number) => waiting?.what === what && waiting.beats >= beats

const newHalt = (all: boolean): Halt => ({ all, asked: new Set(), done: Promise.withResolvers() })

function everyBeat(beat: () => void): () => void {
  const timer = setInterval(beat, BEAT_MS)
  return () => clearInterval(timer)
}

export function createChildren(options: ChildrenOptions) {
  const now = () => (options.now ? options.now() : Date.now())
  const every = options.every ?? everyBeat
  const closeAgent = (agent: Agent) => (options.close ? options.close(agent) : agent.close())
  const entries: Entry[] = []
  let count = 0
  let closed = false
  // Set while the session's mode changed a moment ago.
  let passing: (() => void) | null = null

  const changed = (child: Child) => options.onChange?.(child)
  const reserve = () => `c${++count}`
  const entryOf = (id: string) => entries.find((entry) => entry.child.id === id)

  function pump(): void {
    for (const entry of entries) {
      const { child } = entry
      if (entries.filter((one) => one.child.state === "running").length >= options.limit()) return
      if (child.state !== "queued") continue
      child.state = "running"
      child.startedAt = now()
      child.endedAt = null
      changed(child)
      wake(entry)
    }
  }

  // Everything that happens to a child only asks for a pass over it, and the pass alone calls its provider. It comes
  // after the events that were told together.
  function wake(entry: Entry): void {
    const { child, run } = entry
    if (run.woken) return
    run.woken = true
    queueMicrotask(() => {
      run.woken = false
      if (gone(child)) return
      try {
        waitFor(entry, pass(entry))
      } catch (error) {
        fail(entry, `${run.launcher.name} failed: ${errorText(error)}`)
      }
    })
  }

  // One wait at a time; its beats start over when it waits for something else.
  function waitFor(entry: Entry, what: Wait | null): void {
    const { run } = entry
    if (gone(entry.child) || (run.waiting?.what ?? null) === what) return
    run.waiting?.end()
    run.waiting = null
    if (what === null) return
    const waiting = { what, beats: 0, end: () => {} }
    waiting.end = every(() => {
      waiting.beats++
      run.halt?.asked.clear()
      wake(entry)
    })
    run.waiting = waiting
  }

  function call(entry: Entry, key: string, work: () => Promise<Outcome>, then?: (outcome: Outcome) => void): void {
    const { calls } = entry.run
    calls.add(key)
    void Promise.try(work)
      .catch((error: unknown): Outcome => ({ ok: false, problem: errorText(error) }))
      .then((outcome) => {
        calls.delete(key)
        if (gone(entry.child)) return
        then?.(outcome)
        wake(entry)
      })
  }

  // Takes the child one step on: its work is stopped first, then its mode switched, then its message sent. What it gives
  // back is waited for with a deadline.
  function pass(entry: Entry): Wait | null {
    const { child, run } = entry
    const { agent } = child
    const { name } = run.launcher
    if (!agent) {
      if (child.state === "running" && run.calls.size === 0) start(entry)
      return null
    }
    // claude answers a switch before it has made it, so the child has to be known to be in the mode too.
    if (run.switching?.answered && run.said === run.switching.to.mode.id) {
      const { mode, asks } = run.switching.to
      run.actual = { id: mode.id, kind: widthOf(run, mode.id, asks), own: false }
      Object.assign(run, { switching: null, asks, stale: false, itself: false })
    }
    const parent = options.parentMode()
    const tasks = tasksRunning(child.store)
    const busy = run.open || run.prompt !== null
    const wide = tooWide(run, parent)
    const { prompt } = run
    const waits = child.state === "running" && prompt === null
    const working = busy || tasks.length > 0
    // A message that waits needs the new mode now, and a child that went past the mode by itself is stopped at once.
    // So is a turn it began while its switch was on its way, which would run on in the mode before.
    if (wide && working && passing && !waits && !run.halt && !run.halted && !run.actual.own && !run.switching)
      return null
    if ((wide || run.halted) && working && !run.halt?.all) stopWork(entry, reasonFor(run, parent))
    if (run.halt) return halting(entry, agent, run.halt, tasks)
    if (run.switching) {
      if (run.switching.problem === null && !late(run, "mode", SWITCH_BEATS)) return "mode"
      notSwitched(entry, run.switching)
      return null
    }

    if (prompt?.ended && !run.open) {
      if (late(run, "turn", STOP_BEATS)) finish(entry, prompt.ended.error)
      return "turn"
    }
    if (busy) return null
    if (run.calls.size > 0) {
      if (!waits) return null
      if (late(run, "answer", SWITCH_BEATS)) hold(entry, `${name} did not answer`)
      return "answer"
    }
    const next = nextMode(run, parent)
    if (typeof next === "string") {
      if (wide && run.itself) shut(entry, next)
      else if (waits) hold(entry, next)
      else tellStopped(entry)
      return null
    }
    const right = run.actual.id === next.mode.id && run.asks === next.asks && !(run.stale && next.asks)
    if (waits ? !right : wide && !run.stuck) {
      askMode(entry, agent, next)
      return "mode"
    }
    tellStopped(entry)
    if (waits) sendOut(entry, agent)
    return null
  }

  function start(entry: Entry): void {
    const { child, run } = entry
    const { launcher } = run
    // The parent's mode may have changed while it waited for a slot.
    const first = modeFor(run, options.parentMode())
    if (!first) return fail(entry, noMode(launcher))
    // One that needs the access switched first is put in its mode once it runs.
    const mode = accessBefore(first.mode, run.modes) ? null : first.mode.id
    run.asks = first.asks
    run.said = mode
    run.actual = { id: mode, kind: mode === null ? "bypass" : first.mode.kind, own: false }
    const begin = async () => {
      // claude goes to bypass later only when it is told of it at the start.
      const defaultMode = mode === null ? null : run.allowed.mode.id
      const agent = await launcher.start({ ...run.options, mode, defaultMode, asks: first.asks }, child.store)
      // Stopped or closed while it started.
      if (gone(child)) await closeAgent(agent)
      else {
        child.agent = agent
        void follow(agent.events, child.store, launcher.name)
      }
      return OK
    }
    call(entry, "start", begin, (started) => {
      if (!started.ok) fail(entry, `${launcher.name} did not start: ${started.problem}`)
    })
  }

  // All the child runs has to stop. A child stopped before stays so until it gets a message, which is not told again.
  function stopWork({ child, run }: Entry, reason: string): void {
    run.halt ??= newHalt(true)
    run.halt.all = true
    run.itself = run.open && run.prompt === null
    if (run.halted) return
    run.halted = true
    // The user's own stop, still on its way, stays what the agent is told.
    if (run.stopper !== "user") Object.assign(run, { untold: reason, stopper: null, ended: [] })
    options.halted?.(child)
    child.store.event({ type: "notice", level: "warning", text: `Stopped: ${reason}`, at: now() })
  }

  // Asks for the stop, and again each beat and for each turn that opens: right after a prompt there may be no turn to
  // interrupt yet. It is over once nothing runs and no interrupt is left on its way to hit the next turn.
  function halting(entry: Entry, agent: Agent, halt: Halt, tasks: string[]): Wait | null {
    const { run } = entry
    const { prompt } = run
    const { name } = run.launcher
    const { all } = halt
    const what = all ? "narrow" : "stop"
    const left = prompt || (all && run.open) ? [TURN] : []
    if (all) left.push(...tasks)
    if (left.length === 0 && run.calls.size === 0) {
      run.halt = null
      halt.done.resolve(OK)
    } else if (!late(run, what, STOP_BEATS)) {
      for (const key of left) {
        if (halt.asked.has(key) || run.calls.has(key) || (key === TURN && prompt?.ended && !run.open)) continue
        halt.asked.add(key)
        const task = key === TURN ? undefined : entry.child.store.state.tasks[key]
        if (task) run.ended.push(oneLine(task.command || task.description || task.name))
        call(entry, key, () => (key === TURN ? agent.interrupt() : agent.tasks.stop(key)))
      }
      return what
    } else if (prompt?.ended && !run.open && left.length === 1 && run.calls.size === 0)
      finish(entry, prompt.ended.error)
    else if (all) {
      shut(entry, `${name} did not stop`)
      return null
    } else {
      run.halt = null
      run.untold = null
      run.stopper = null
      halt.done.resolve({ ok: false, problem: `${name} did not stop` })
    }
    wake(entry)
    return null
  }

  function askMode(entry: Entry, agent: Agent, to: Allowed): void {
    const { run } = entry
    const { mode } = to
    const before = accessBefore(mode, run.modes)
    const asks = run.asks || to.asks ? to.asks : undefined
    // Counts as asking until the switch is through, so that one that failed halfway is set again.
    run.asks ||= to.asks
    run.actual = { id: null, kind: wider(run.actual.kind, widthOf(run, mode.id, to.asks)), own: run.actual.own }
    const change: Switch = { to, answered: false, problem: null }
    run.switching = change
    const ask = async () => {
      const first = before ? await agent.setMode(before.id, asks) : OK
      return first.ok ? agent.setMode(mode.id, asks) : first
    }
    call(entry, "mode", ask, (done) => {
      if (done.ok) change.answered = true
      else change.problem = `: ${done.problem}`
    })
  }

  function notSwitched(entry: Entry, { to, problem }: Switch): void {
    const { child, run } = entry
    run.switching = null
    wake(entry)
    const parent = options.parentMode()
    const next = nextMode(run, parent)
    // The parent's mode changed meanwhile, which asks for another switch.
    if (typeof next === "string" || next.mode.id !== to.mode.id) return
    run.stuck = true
    const why = `${run.launcher.name} did not switch to ${to.mode.label}${problem ?? ""}`
    if (run.itself && tooWide(run, parent)) shut(entry, why)
    else if (child.state === "running") hold(entry, why)
  }

  function sendOut(entry: Entry, agent: Agent): void {
    const { child, run } = entry
    const text = run.pending ?? ""
    const prompt: Prompt = {
      id: crypto.randomUUID(),
      text: run.preface ? `${run.preface}\n\n${text}` : text,
      images: [],
      command: null,
      to: null,
      delivery: "queue",
      kept: [],
      context: null,
      shells: [],
    }
    const { wrote } = run
    Object.assign(run, { pending: null, wrote: [], preface: null, halted: false, itself: false })
    run.mark = child.store.state.items.length
    run.prompt = { id: prompt.id, wrote, taken: false, ended: null }
    if (run.launcher.show) run.launcher.show(child.store, prompt)
    else showEarly(child.store, prompt)
    const go = () => agent.send(prompt)
    call(entry, "send", go, (sent) => {
      if (!sent.ok) fail(entry, sent.problem)
    })
  }

  // What the child did for the prompt that is out, once it took it in.
  const done = ({ child, run }: Entry) => ({
    ...(run.prompt && run.prompt.wrote.length > 0 && { wrote: run.prompt.wrote }),
    text: run.prompt?.taken ? lastText(child.store, run.mark) : "",
    files: run.prompt?.taken ? changedFiles(child.store, run.mark) : [],
    durationMs: child.state === "running" ? (child.endedAt ?? 0) - (child.startedAt ?? 0) : 0,
  })

  // The child gives its slot back, and waits for one again when it has a message.
  function rest(entry: Entry, result: ChildResult): void {
    const { child, run } = entry
    child.state = run.pending === null ? "idle" : "queued"
    changed(child)
    options.onResult(child, run.wrote.length > 0 ? { ...result, goesOn: true } : result)
    pump()
    wake(entry)
  }

  function finish(entry: Entry, error: string | null): void {
    const { child, run } = entry
    const { untold: stopped, stopper } = run
    run.untold = null
    run.stopper = null
    if (run.prompt) run.prompt.taken = true
    child.endedAt = now()
    const why = stopped === null ? null : { stopped, ended: run.ended, ...(stopper && { by: stopper }) }
    const result = { ...done(entry), error: stopped === null ? error : null, ...why }
    run.prompt = null
    rest(entry, result)
  }

  // The prompt does not go out, and the child stays open.
  function hold(entry: Entry, problem: string): void {
    const { child, run } = entry
    tellStopped(entry)
    const { wrote } = run
    showUnsent(entry, problem, now())
    run.pending = null
    run.wrote = []
    child.endedAt = now()
    rest(entry, { text: "", files: [], durationMs: 0, error: notSent(problem), ...(wrote.length > 0 && { wrote }) })
  }

  // For a child whose background work alone was stopped, or a turn it began itself.
  function tellStopped({ child, run }: Entry): void {
    const { untold } = run
    run.untold = null
    if (untold === null) return
    options.onResult(child, { text: "", files: [], durationMs: 0, error: null, stopped: untold, ended: run.ended })
  }

  function fail(entry: Entry, what: string): void {
    const { child, run } = entry
    if (gone(child)) return
    const problem = run.untold === null ? what : `${run.untold}, and ${what}`
    const lost = run.pending !== null && child.agent !== null
    // An idle child that goes away took nothing with it.
    const tell = child.state !== "idle" || run.untold !== null
    child.endedAt = now()
    // The text of a turn that is out answers another message.
    const wrote = lost && run.prompt === null && run.wrote.length > 0 ? { wrote: run.wrote } : {}
    const result = { ...done(entry), ...wrote, error: lost ? notSent(problem) : problem }
    if (lost) showUnsent(entry, problem, now())
    child.state = "failed"
    child.problem = problem
    over(entry)
    if (child.agent) void closeAgent(child.agent)
    changed(child)
    if (tell) options.onResult(child, result)
    pump()
  }

  // Closes a child that cannot be kept within the parent's mode, which ends everything under it.
  function shut(entry: Entry, problem: string): void {
    const { run } = entry
    const parent = options.parentMode()
    if (tooWide(run, parent)) run.untold ??= reasonFor(run, parent)
    fail(entry, `${problem}, so it was closed`)
  }

  function over({ run }: Entry): void {
    run.pending = null
    run.wrote = []
    run.waiting?.end()
    run.waiting = null
    run.halt?.done.resolve(OK)
  }

  function sawMode(entry: Entry, id: ModeId): void {
    const { run } = entry
    const { actual } = run
    wake(entry)
    run.said = id
    // The one asked for is counted already.
    if (actual.id === id || run.switching?.to.mode.id === id) return
    run.stuck = false
    // Whether it asks is not known until a switch is through.
    if (run.switching || (actual.id === null && run.launcher.asking !== undefined))
      run.actual = { id: null, kind: wider(actual.kind, widthOf(run, id, false)), own: actual.own }
    else run.actual = { id, kind: widthOf(run, id, run.asks), own: true }
  }

  function seen(entry: Entry, event: AgentEvent): void {
    const { child, run } = entry
    const { name } = run.launcher
    if (gone(child)) return
    const { prompt } = run
    const took = "prompts" in event && prompt !== null && event.prompts.includes(prompt.id)
    if (prompt && took) {
      prompt.taken = true
      run.tells ??= true
    } else if (prompt && event.type === "user" && event.prompt === prompt.id && run.tells !== true) prompt.taken = true
    if (event.type === "mode") sawMode(entry, event.mode)
    else if (event.type === "turn.open") {
      run.open = true
      run.stuck = false
      run.halt?.asked.delete(TURN)
      if (prompt?.ended) {
        prompt.ended = null
        // What came before was not the prompt's.
        run.mark = child.store.state.items.length
      }
    } else if (event.type === "turn.end") {
      run.open = false
      if (prompt?.taken) {
        run.tells ??= false
        finish(entry, event.error)
      } else if (prompt) prompt.ended = { error: event.error }
    } else if ((event.type === "user.dropped" || event.type === "user.withdrawn") && event.prompt === prompt?.id)
      finish(entry, `${name} dropped the message`)
    else if (event.type === "ask.open" && run.halted) options.halted?.(child)
    else if (event.type === "ended") fail(entry, event.problem?.text ?? `${name} stopped`)
    // A child keeps nothing to go on with, so one whose provider starts again is gone.
    else if (event.type === "starting") fail(entry, `${name} restarted`)
    if (WAKES.has(event.type)) wake(entry)
  }

  async function spawn(request: SpawnRequest): Promise<{ ok: true; child: Child } | { ok: false; problem: string }> {
    const { launcher, definition } = request
    const name = definition?.name ?? "bare"
    const shown = definition?.name ?? request.model.id
    const permissions = definition?.permissions ?? "inherit"
    const parent = options.parentMode()
    const fit = childMode(parent, permissions, request.modes, launcher.asking)
    if (fit.fit === "none") return { ok: false, problem: `${launcher.name} has no mode to run ${shown} in` }
    if (fit.fit === "ok" && request.mustAsk)
      return { ok: false, problem: "what it may do changed before the user was asked; run it again" }
    let reserved = request.id
    if (fit.fit === "confirm") request.asking?.((reserved ??= reserve()))
    if (
      fit.fit === "confirm" &&
      !(await options.confirm(
        `Run ${shown} on ${launcher.name}?`,
        `${whyAsked(launcher, fit.mode, permissions, parent)}\n\n${request.task}`,
      ))
    )
      return { ok: false, problem: `the user did not let ${shown} run on ${launcher.name}` }
    if (closed) return { ok: false, problem: "the session closed" }
    const instructions = [definition?.instructions, permissions === "read-only" ? READ_ONLY : ""]
      .filter(Boolean)
      .join("\n\n")
    const own = launcher.caps.instructions
    const plain = !(definition?.plugins ?? false)
    // Shared servers go only where the agent's own are kept, so a plain child has neither where its own can go off.
    const shared = options.mcp?.() ?? { mcpServers: [] }
    const mcp =
      launcher.plain && plain
        ? {
            mcpServers: [],
            ...(launcher.caps.ownMcpOff && { ownMcp: { on: false, project: [] } }),
            ownMemory: shared.ownMemory,
          }
        : shared
    const id = reserved ?? reserve()
    const store = createSession({ idPrefix: `${id}-`, starting: true })
    const child: Child = {
      id,
      name,
      provider: launcher.id,
      model: request.model,
      task: request.task,
      permissions,
      state: "queued",
      startedAt: null,
      endedAt: null,
      problem: null,
      store: {
        ...store,
        event(event) {
          // One that is closing can still ask, and nobody could answer that.
          if (gone(child) && event.type === "ask.open") return
          if (!options.take?.(child, event, launcher)) store.event(event)
          seen(entry, event)
        },
        // claude's answer to a switch comes this way.
        setPermissionMode(mode) {
          store.setPermissionMode(mode)
          sawMode(entry, mode)
        },
      },
      agent: null,
    }
    const run: Run = {
      launcher,
      options: {
        cwd: request.cwd,
        resume: null,
        mode: fit.mode.id,
        defaultMode: null,
        model: request.model,
        effort: null,
        extraEffort: false,
        thinking: true,
        instructions: own && instructions ? [instructions] : [],
        skills: options.skills ?? [],
        clientTools: [],
        ...mcp,
        ownPlugins: !plain || (options.plugins?.() ?? true),
        ephemeral: true,
        plain,
        asks: fit.asks,
        readOnly: permissions === "read-only",
        relay: options.relay,
      },
      pending: request.prompt,
      wrote: [],
      preface: !own && instructions ? instructions : null,
      mark: 0,
      permissions,
      modes: request.modes,
      allowed: { mode: fit.mode, asks: fit.asks, parent },
      actual: { id: null, kind: fit.mode.kind, own: false },
      said: null,
      asks: fit.asks,
      stale: false,
      switching: null,
      stuck: false,
      open: false,
      prompt: null,
      tells: null,
      halt: null,
      halted: false,
      untold: null,
      ended: [],
      stopper: null,
      itself: false,
      calls: new Set(),
      waiting: null,
      woken: false,
    }
    const entry = { child, run }
    entries.push(entry)
    changed(child)
    pump()
    return { ok: true, child }
  }

  function send(id: string, text: string, by: Stopper = "agent"): Outcome {
    const entry = entryOf(id)
    if (!entry) return { ok: false, problem: `no subagent ${id}` }
    const { child, run } = entry
    if (gone(child)) return { ok: false, problem: `${nameOf(child)} is ${child.state}` }
    if (child.state === "idle") {
      const next = nextMode(run, options.parentMode())
      if (typeof next === "string") return { ok: false, problem: notSent(next) }
      child.state = "queued"
      changed(child)
    }
    // A running child takes it once its turn ends, a queued one with the prompt it waits with.
    run.pending = run.pending === null ? text : `${run.pending}\n\n${text}`
    if (by === "user") run.wrote = [...run.wrote, text]
    run.stale = true
    pump()
    return OK
  }

  // A running child is interrupted and stays open; a queued one is dropped. What waited for it does not go out.
  async function stop(id: string, by: Stopper = "agent"): Promise<Outcome> {
    const entry = entryOf(id)
    if (!entry) return { ok: false, problem: `no subagent ${id}` }
    const { child, run } = entry
    if (child.state !== "queued" && child.state !== "running")
      return { ok: false, problem: `${nameOf(child)} is ${child.state}` }
    // One without an agent has its task, which its own row shows as stopped, and what the user wrote to it since.
    if (!child.agent) run.pending = run.wrote.join("\n\n") || null
    const unsent = run.pending
    if (unsent !== null) showUnsent(entry, "Stopped", now())
    run.pending = null
    run.wrote = []
    const stopped = `${STOPPED[by]}${unsent === null ? "" : ", and the message waiting for it was not sent"}`
    if (run.prompt) {
      if (run.untold === null) Object.assign(run, { untold: stopped, ended: [], stopper: by })
      run.halt ??= newHalt(false)
      wake(entry)
      return run.halt.done.promise
    }
    child.endedAt = now()
    child.state = child.agent ? "idle" : "stopped"
    if (gone(child)) over(entry)
    changed(child)
    // The agent that asked for the stop has its answer; it does not know of the user's.
    if (by === "user") options.onResult(child, { text: "", files: [], durationMs: 0, error: null, stopped, by })
    pump()
    return OK
  }

  // The turn that asked for its work is undone: all it runs stops, its background work too, and it stays stopped until
  // it gets a message. False when it had nothing to stop.
  async function undo(id: string): Promise<boolean> {
    const entry = entryOf(id)
    if (!entry || gone(entry.child)) return false
    const { child, run } = entry
    run.pending = null
    run.wrote = []
    // One that waits, for a slot or to be ready, has nothing left to go on with.
    const waited = !run.prompt && (child.state === "queued" || child.state === "running")
    if (waited) await stop(id)
    if (!run.prompt && !run.open && tasksRunning(child.store).length === 0) {
      if (waited) options.onResult(child, { text: "", files: [], durationMs: 0, error: null, stopped: UNDONE })
      return waited
    }
    stopWork(entry, UNDONE)
    wake(entry)
    await run.halt?.done.promise
    return true
  }

  // What the user wrote to the child and has no answer to yet.
  function unanswered(id: string): string[] {
    const entry = entryOf(id)
    if (!entry || gone(entry.child)) return []
    return [...(entry.run.prompt?.wrote ?? []), ...entry.run.wrote]
  }

  async function close(id: string): Promise<void> {
    const entry = entryOf(id)
    if (!entry || entry.child.state === "closed") return
    const { child } = entry
    child.state = "closed"
    child.endedAt = now()
    over(entry)
    changed(child)
    pump()
    if (child.agent) await closeAgent(child.agent)
  }

  return {
    // An id to tell before the child is spawned.
    reserve,
    spawn,
    send,
    stop,
    undo,
    unanswered,
    close,
    // The parent's mode changed.
    modeChanged: () => {
      passing?.()
      passing =
        options.held?.(() => {
          passing = null
          for (const entry of entries) wake(entry)
        }) ?? null
      for (const entry of entries) {
        entry.run.stuck = false
        entry.run.actual.own = false
        wake(entry)
      }
    },
    // The limit was raised, so one that waits for a slot may have it.
    limitChanged: pump,
    // For a parent session that is replaced, cleared or quit; a spawn still waiting for the user's yes is refused.
    closeAll: () => {
      closed = true
      passing?.()
      return Promise.all(entries.map(({ child }) => close(child.id))).then(() => {})
    },
    list: (): Child[] => entries.map(({ child }) => child),
    get: (id: string) => entryOf(id)?.child,
  }
}
