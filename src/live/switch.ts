// Another session takes the place of the running one: a /clear, /resume, another provider. What the user sends while it
// starts waits here and goes to it once it runs; when it does not start, the old one stays and the prompt gets it back.
import { batch, createEffect, createRoot, createSignal } from "solid-js"
import type { Agent, StartOptions } from "../agent/agent.ts"
import type { AgentKindId, ModelRef, Outcome, PromptId } from "../agent/ids.ts"
import type { HistoryPage, SessionEntry, SessionRef } from "../agent/sessions.ts"
import { log } from "../log/log.ts"
import type { Capture } from "../rewind/live-rewind.ts"
import { chatImages } from "../session/follow.ts"
import { createSession, type SessionStore } from "../session/session.ts"
import { setControlProblem } from "../session/problem.ts"
import type { SessionEnd } from "../session/types.ts"
import type { Submission } from "../ui/completion.ts"
import { type Live, type Runner, runOf, sameSession, type View } from "./live.ts"

export type SwitchDeps = {
  live: () => Live
  runnerOf(ref: SessionRef): Runner
  // Rejects when the agent does not start. The switch closes one it has no use for any more.
  start(runner: Runner, options: StartOptions, store: SessionStore): Promise<Live>
  startOptions(runner: Runner, resume: StartOptions["resume"]): StartOptions
  // What the user is told of a failed start. `detail`, the last lines of a process that died, is for the screen only.
  startProblem(error: unknown): SessionEnd
  // The mods load for the agent before it starts, so it starts with their tools.
  modsFor(kind: Runner["kind"]): Promise<void>
  capture(): Pick<Capture, "follow" | "adopt"> | null
  // Resolves once the messages and rewinds asked before have gone out.
  settled(): Promise<unknown>
  // Deletes a copy the user left without a message.
  discard(kind: Runner["kind"], ref: SessionRef): Promise<unknown>
  // The session began as a copy of another.
  copied(ref: SessionRef): void
  // The session takes the screen, and `live` is it from here on; the old one's agent is closed here after.
  show(next: Live, following: (() => void) | undefined, resumed: View | null): void
}

export type NewSession = {
  // What waits for a running turn, as in "Esc interrupts it, then …".
  waits: string
  // Null: the agent's own.
  model?: ModelRef | null
  cleared?: boolean
  // What the user sent on the switch itself; it goes out before anything typed since.
  first?: Submission | null
  // The command that asked for the switch; it comes back to the prompt when the session does not start.
  typed?: Submission | null
  // Picked in the session it replaces, which had no message yet.
  picked?: Partial<Pick<StartOptions, "mode" | "effort" | "extraEffort">>
  // Called just before the session takes the screen.
  ready?: (next: Live) => void
  // Puts on the new session what it takes over of the mode of the one it replaces, before anything waiting goes out.
  // Another provider's session that does not take it never gets the screen.
  inherit?: (next: Live) => Promise<Outcome>
}

type Held = {
  id: string
  submission: Submission
  // False: it goes back to the prompt.
  send: boolean
  // Sent on a switch, so it is for no other session than that one's.
  first: boolean
  // Where it shows as waiting.
  shown: SessionStore | null
}

// What a key or a list changes in the session on the screen.
export type Knob = "mode" | "model" | "effort" | "extraEffort"

// One picked while another session started, for a new session of the same agent.
type Picked = { agent: AgentKindId; apply: (next: Live) => Promise<Outcome> }

const attempt = (apply: Picked["apply"], next: Live): Promise<Outcome> =>
  apply(next).catch((error: unknown) => ({ ok: false as const, problem: String(error) }))

// A list that never comes must not hold the messages for good.
const LIST_MS = 10_000

// Calls `then` once the session has its commands.
function whenListed(store: SessionStore, then: () => void): void {
  if (store.lists().commands !== undefined) return then()
  createRoot((dispose) => {
    const done = () => {
      clearTimeout(timer)
      dispose()
      then()
    }
    const timer = setTimeout(done, LIST_MS)
    createEffect(() => {
      if (store.lists().commands !== undefined) queueMicrotask(done)
    })
  })
}

const newestPrompt = ({ store }: Live) => store.state.items.findLast((id) => store.state.byId[id]?.kind === "user")

// The latest page of a session's history that has something from before the prompt `at`, cut there; without one, the
// latest page as it is.
async function historyBefore(kind: Runner["kind"], ref: SessionRef, at: PromptId | null): Promise<HistoryPage> {
  let page = await kind.history(ref, null)
  let found = at === null
  for (;;) {
    const cut = page.events.findIndex((event) => event.type === "user" && event.prompt === at)
    found ||= cut !== -1
    const events = cut === -1 ? page.events : page.events.slice(0, cut)
    // Some agents tell a turn's start ahead of its prompt.
    while (events.at(-1)?.type === "turn.open") events.pop()
    if (found && (events.length > 0 || page.earlier === null)) return { events, earlier: page.earlier }
    if (page.earlier === null) throw new Error("that prompt is not in the saved session")
    // oxlint-disable-next-line no-await-in-loop -- each page names the one before
    page = await kind.history(ref, page.earlier)
  }
}

export function createSwitch(deps: SwitchDeps) {
  let latest = 0
  let switching = false
  let quitting = false
  const running = new Set<Promise<unknown>>()
  const opening = new Set<{ ref: SessionRef; done: Promise<unknown> }>()
  const held: Held[] = []
  // The last pick of each knob during the switch.
  const picks = new Map<Knob, Picked>()
  const [handed, setHanded] = createSignal<Held | null>(null)
  // The App sends what it was handed.
  let passing = false
  let after: (() => void)[] = []
  // The session whose commands are listed, or were waited for long enough.
  let listed: SessionStore | null = null

  // Agents asked to close that may still run, with the promise of each being gone.
  const stopped = new Map<Agent, Promise<void>>()

  // Copies nothing was sent in yet, with the newest prompt each came with. One left like that goes: it would be one more
  // of the same in /resume, and Codex does not even list it, yet would not delete its original while it is there.
  const unused = new Map<Agent, { live: Live; newest: string | undefined }>()

  async function discardUnused(old: Agent): Promise<void> {
    const copied = unused.get(old)
    unused.delete(old)
    if (!copied || newestPrompt(copied.live) !== copied.newest) return
    await deps
      .discard(copied.live.runner.kind, old.session)
      .catch((error: unknown) => log.warn("an unused copy stays", String(error)))
  }

  function stop(old: Agent): Promise<void> {
    let gone = stopped.get(old)
    if (!gone) {
      gone = old
        .close()
        .then(() => discardUnused(old))
        .finally(() => stopped.delete(old))
      stopped.set(old, gone)
    }
    return gone
  }

  // A turn that runs keeps the session it belongs to; background tasks alone stop, as on quit. `waits` is what comes
  // after it.
  function working(waits: string): boolean {
    const { hooks, runner, store } = deps.live()
    const { name } = runner.kind
    // A restart that waits for the old claude to end sends the typed message once it has started.
    if (hooks.restarting) setControlProblem({ text: `${name} is starting again · ${waits} once it runs` })
    else if (store.state.status === "running")
      setControlProblem({ text: `${name} is working · Esc interrupts it, then ${waits}` })
    else return false
    return true
  }

  function show(entry: Held, store: SessionStore): void {
    if (entry.shown === store) return
    entry.shown = store
    store.hold(entry.id, entry.submission.text, chatImages(entry.submission.images))
  }

  function keep(submission: Submission, first = false): void {
    const entry: Held = { id: crypto.randomUUID(), submission, send: true, first, shown: null }
    held.push(entry)
    // The prompt clears first; a chat item before that would take the welcome screen's draft with it.
    queueMicrotask(() => {
      if (held.includes(entry)) show(entry, deps.live().store)
    })
  }

  function giveBack(submission: Submission): void {
    held.push({ id: crypto.randomUUID(), submission, send: false, first: false, shown: null })
    // The prompt it was sent from clears first.
    queueMicrotask(handNext)
  }

  // One at a time and in order, to the App on the screen, which sends each as if it were typed there.
  function handNext(): void {
    const next = held[0]
    if (!next || switching || quitting || handed()) return
    const { runner, store } = deps.live()
    if (next.send && next.submission.text.startsWith("/") && !runner.takesCommands && listed !== store)
      return whenListed(store, () => {
        if (deps.live().store === store) listed = store
        handNext()
      })
    setHanded(next)
  }

  function takeHanded(run: (submission: Submission, send: boolean) => boolean): void {
    const entry = handed()
    if (!entry) return
    held.splice(held.indexOf(entry), 1)
    setHanded(null)
    const { store } = deps.live()
    store.unhold(entry.id, entry.send ? "goes" : "not sent")
    let sent = false
    passing = true
    try {
      sent = run(entry.submission, entry.send)
    } finally {
      passing = false
      // One the prompt had no room for stays in the chat.
      if (!sent && (entry.send || entry.shown === null)) {
        store.hold(entry.id, entry.submission.text, chatImages(entry.submission.images))
        store.unhold(entry.id, "not sent")
      }
      // A `!` command starts just after, and the next one has to see it run.
      queueMicrotask(handNext)
    }
  }

  // One switch; `work` says whether the other session runs. A later switch or a quit makes it stale.
  async function change(
    { first = null, typed = null }: Pick<NewSession, "first" | "typed">,
    work: (stale: () => boolean) => Promise<boolean>,
  ): Promise<boolean> {
    const token = ++latest
    const run = runOf(deps.live())
    switching = true
    setHanded(null)
    for (const entry of held) if (entry.first) entry.send = false
    if (first) keep(first, true)
    let started = false
    const going = work(() => quitting || token !== latest || runOf(deps.live()) !== run)
    running.add(going)
    try {
      started = await going
    } finally {
      running.delete(going)
      if (token === latest && !quitting) settle(started, typed)
    }
    return started
  }

  function settle(started: boolean, typed: Submission | null): void {
    switching = false
    picks.clear()
    if (!started) {
      for (const entry of held) entry.send = false
      if (typed) {
        const entry: Held = { id: crypto.randomUUID(), submission: typed, send: false, first: false, shown: null }
        held.unshift(entry)
        const { store } = deps.live()
        batch(() => {
          show(entry, store)
          store.unhold(entry.id, "not sent")
        })
      }
      void deps.modsFor(deps.live().runner.kind)
    }
    handNext()
    for (const run of after.splice(0)) run()
  }

  // Puts what the session keeps and what was picked meanwhile on the new one, before anything waiting goes out. Gives
  // the knobs it refused; null when the session on the screen stays, which the user is told.
  async function carry(
    next: Live,
    gone: () => boolean,
    inherit: NewSession["inherit"],
  ): Promise<Map<Knob, string> | null> {
    const refused = new Map<Knob, string>()
    const kept = inherit && (await attempt(inherit, next))
    if (kept && !kept.ok) {
      if (!gone() && next.runner.kind.id !== deps.live().runner.kind.id) {
        setControlProblem({ text: kept.problem })
        return null
      }
      refused.set("mode", kept.problem)
    }
    const done = new Set<Picked>()
    for (;;) {
      const todo = [...picks].find(([, one]) => !done.has(one))
      if (!todo || gone()) return refused
      const [knob, one] = todo
      done.add(one)
      if (one.agent !== next.runner.kind.id) continue
      // oxlint-disable-next-line no-await-in-loop -- one pick can depend on the one before
      const outcome = await attempt(one.apply, next)
      if (outcome.ok) refused.delete(knob)
      else refused.set(knob, outcome.problem)
    }
  }

  // `gone` says whether the session has no place any more; its agent then closes. `stale`: a later switch took over.
  async function begin(
    runner: Runner,
    options: StartOptions,
    session: SessionStore,
    { gone, stale }: { gone: () => boolean; stale: () => boolean },
    {
      resumed = null,
      reread,
      ready,
      inherit,
    }: {
      resumed?: View | null
      // Reads the conversation from the session that started, before it takes the screen.
      reread?: (next: Live) => Promise<View>
      ready?: NewSession["ready"]
      inherit?: NewSession["inherit"]
    },
  ): Promise<boolean> {
    const { kind } = runner
    const capture = deps.capture()
    const following = capture?.follow(session, resumed?.entry.ref.id)
    // Prompts made in the agent itself rewind the files they changed from its own backups.
    if (resumed && kind.caps.features.includes("fileHistory")) {
      const { ref } = resumed.entry
      capture?.adopt(ref.id, (wanted) => kind.fileHistory?.(ref, wanted) ?? Promise.resolve([]))
    }
    let next: Live
    let shown = resumed
    try {
      next = await deps.start(runner, options, session)
      if (reread)
        shown = await reread(next).catch((error: unknown) => {
          void stop(next.agent)
          throw error
        })
    } catch (error) {
      const said = deps.startProblem(error)
      log.error(`cannot start ${kind.id}`, said.text)
      following?.()
      if (stale()) return false
      const text = `Couldn't start ${kind.name}: ${said.text}`
      setControlProblem({ text })
      // The old session's chat gets the row a crash later in a session has.
      if (said.detail.length > 0)
        deps.live().store.event({ type: "notice", level: "error", text, detail: said.detail, at: Date.now() })
      return false
    }
    const refused = gone() ? null : await carry(next, gone, inherit)
    if (refused === null || gone()) {
      void stop(next.agent)
      following?.()
      return false
    }
    // The mode may be narrower than the one the new session runs, so nothing that waited runs in that one.
    if (refused.has("mode")) for (const entry of held) entry.send = false
    ready?.(next)
    const from = options.resume?.fork ? options.resume.ref : null
    const { session: made } = next.agent
    if (from && made.id !== "" && !sameSession(from, made)) deps.copied(made)
    for (const entry of held) show(entry, next.store)
    deps.show(next, following, shown)
    // Told now, as the screen of the new session shows only what is told after it came.
    const [problem] = refused.values()
    if (problem !== undefined) setControlProblem({ text: problem })
    return true
  }

  // A new session of the agent takes the screen. False when it did not.
  async function startNew(
    runner: Runner,
    { waits, model = null, cleared = false, first, typed, picked, ready, inherit }: NewSession,
  ): Promise<boolean> {
    if (working(waits)) {
      if (first) giveBack(first)
      return false
    }
    return change({ first, typed }, async (stale) => {
      const gone = () => stale() || working(waits)
      await Promise.all([deps.modsFor(runner.kind), deps.settled()])
      if (gone()) return false
      const session = createSession({ starting: true, cleared })
      const options = { ...deps.startOptions(runner, null), model, ...picked }
      return begin(runner, options, session, { gone, stale }, { ready, inherit })
    })
  }

  // Opens a copy of the session that runs in its place, up to before the prompt `at` or whole. The original stays as it
  // is; its agent closes as for any other session.
  async function copy(
    entry: SessionEntry,
    at: PromptId | null,
    { model = null, typed, picked, ready, inherit }: Omit<NewSession, "waits" | "first" | "cleared">,
  ): Promise<boolean> {
    const waits = "open a copy"
    if (working(waits)) return false
    const { runner } = deps.live()
    const { kind } = runner
    const { ref } = entry
    return change({ typed }, async (stale) => {
      const gone = () => stale() || working(waits)
      await Promise.all([deps.modsFor(kind), deps.settled()])
      if (gone()) return false
      const session = createSession({ starting: true })
      const fill = (part: HistoryPage, from: SessionEntry): View => {
        session.prepend(part.events)
        const [earlier, setEarlier] = createSignal(part.earlier)
        return { entry: from, session, earlier, setEarlier }
      }
      const renames = kind.caps.forkRenames === true
      const part = renames ? { events: [], earlier: null } : await historyBefore(kind, ref, at)
      if (gone()) return false
      const options = { ...deps.startOptions(runner, { ref, fork: true, at }), model, ...picked }
      return begin(
        runner,
        options,
        session,
        { gone, stale },
        {
          resumed: fill(part, entry),
          ...(renames && {
            reread: async ({ agent }) =>
              fill(await kind.history(agent.session, null), { ...entry, ref: agent.session }),
          }),
          ready(next) {
            ready?.(next)
            unused.set(next.agent, { live: next, newest: newestPrompt(next) })
          },
          inherit,
        },
      )
    })
  }

  // Continues a session of this project in place, or as a copy when another process runs it (two writers on one file).
  async function open(entry: SessionEntry): Promise<void> {
    const { ref } = entry
    const waits = "open the session"
    if (sameSession(ref, deps.live().agent.session) || working(waits)) return
    const runner = deps.runnerOf(ref)
    const { kind } = runner
    const earlier = [...opening].flatMap((one) => (sameSession(one.ref, ref) ? [one.done] : []))
    const done = change({}, async (stale) => {
      const gone = () => stale() || working(waits)
      const [part] = await Promise.all([kind.history(ref, null), deps.settled()])
      if (stale()) return false
      // Every listed session has a prompt, so an empty history is one deleted since the list was read.
      if (part.events.length === 0 && part.earlier === null) {
        setControlProblem({ text: "This session is no longer there" })
        return false
      }
      // The same session picked twice, or left a moment ago, may still be writing its file.
      await Promise.allSettled(earlier)
      await Promise.all([...stopped].flatMap(([old, left]) => (sameSession(old.session, ref) ? [left] : [])))
      if (gone()) return false
      const elsewhere = kind.heldElsewhere ? await kind.heldElsewhere(ref) : false
      if (gone()) return false
      await deps.modsFor(kind)
      if (gone()) return false
      const session = createSession({ starting: true })
      session.prepend(part.events)
      const [cursor, setEarlier] = createSignal(part.earlier)
      const options = deps.startOptions(runner, { ref, fork: elsewhere, at: null })
      const resumed = { entry, session, earlier: cursor, setEarlier }
      const started = await begin(runner, options, session, { gone, stale }, { resumed })
      if (started && elsewhere)
        setControlProblem({ text: "This session is open in another process, so it opened as a copy" })
      return started
    })
    const one = { ref, done }
    opening.add(one)
    try {
      await done
    } finally {
      opening.delete(one)
    }
  }

  return {
    startNew,
    copy,
    open,
    // The user gave the copy a name, so it stays without a message too. True when nothing was sent in it yet.
    named: (target: Live): boolean => {
      const copied = unused.get(target.agent)
      unused.delete(target.agent)
      return copied !== undefined && newestPrompt(target) === copied.newest
    },
    // Resolves once no agent of this window has the session any more.
    left: (ref: SessionRef): Promise<unknown> =>
      Promise.all([...stopped].flatMap(([old, gone]) => (sameSession(old.session, ref) ? [gone] : []))),
    working,
    stop,
    // A switch is going on, so nothing may go to the agent of the moment.
    active: () => switching,
    // A knob picked on the screen. While another session starts it goes to that one too; `apply` puts it there.
    picked(knob: Knob, apply: (next: Live) => Promise<Outcome>): void {
      if (switching) picks.set(knob, { agent: deps.live().runner.kind.id, apply })
    },
    // Runs once no switch is going on.
    after(run: () => void): void {
      if (switching) after.push(run)
      else run()
    },
    // Takes what the user sends when it has to wait; false: it goes out as usual.
    hold(submission: Submission): boolean {
      if (passing || (!switching && held.length === 0)) return false
      keep(submission)
      return true
    },
    // The next one that waited; `run` sends it, or puts it in the prompt when `send` is false, and says whether it
    // could.
    handed,
    takeHanded,
    giveBack,
    // The App sends it as if it were typed there: the message of the command line.
    typed(submission: Submission): void {
      held.push({ id: crypto.randomUUID(), submission, send: true, first: false, shown: null })
      handNext()
    },
    // Takes back one that still waits.
    withdraw(id: string): boolean {
      const at = held.findIndex((entry) => entry.id === id)
      if (at === -1) return false
      held.splice(at, 1)
      deps.live().store.unhold(id, "goes")
      return true
    },
    // No other session takes the screen any more. Resolves once every agent asked to close, and any still starting,
    // is gone.
    async quit(): Promise<void> {
      quitting = true
      await Promise.allSettled(running)
      await Promise.all(stopped.values())
    },
  }
}

export type Switch = ReturnType<typeof createSwitch>
