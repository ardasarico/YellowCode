// What goes to the agent of the running session: messages in the order they were typed, each after the rewinds before
// it, and the `!` commands run since. Only what the user sends ends a rewind; what comes by itself waits.
import { createSignal } from "solid-js"
import type { Prompt, RestartOptions } from "../agent/agent.ts"
import type { PromptId } from "../agent/ids.ts"
import { commandOf, startsCommand } from "../input/commands.ts"
import { log } from "../log/log.ts"
import type { Capture } from "../rewind/live-rewind.ts"
import { showEarly } from "../session/follow.ts"
import type { Handoff } from "../session/handoff.ts"
import { movedAgain } from "../session/moved.ts"
import { hiddenPrompts, keptReplies, shownItems } from "../session/rewind.ts"
import type { SessionStore } from "../session/session.ts"
import type { ItemId } from "../session/types.ts"
import { setControlProblem } from "../session/problem.ts"
import { foregroundTasks } from "../session/shells.ts"
import { runShell, shellsText, type ShellRun } from "./shell-command.ts"
import type { Message } from "../ui/app.tsx"
import { brokenImagesNote } from "../ui/markdown/images.ts"
import { CAREFUL_WINDOW, type Live, runOf } from "./live.ts"
import type { Switch } from "./switch.ts"

export type SendDeps = {
  cwd: string
  live: () => Live
  switcher: Pick<Switch, "active" | "after" | "withdraw">
  capture(): Pick<Capture, "before" | "drop"> | null
  // A send makes a rewind final, so /redo has nothing to bring back.
  releaseRewind(): void
  noticeRewind(text: string): void
  restartOptions(): RestartOptions
  // A /clear or /new went to an agent that starts over by itself.
  cleared?(typed: string): void
}

// A message, and whether it may wait for the running turn to end rather than go into it.
export type Outgoing = Message & { delivery?: Prompt["delivery"] }

// The conversation a new session took over from another provider's; it goes with the session's next message, the
// user's images that moved attached after the message's own.
export type Carried = { store: SessionStore; handoff: Pick<Handoff, "textFor" | "images"> }

const HELD_LOG_MS = 1000

// One that came by itself, for the session it was for. `about`: a chat item of the turn it comes out of, when it does.
type Posted = { session: SessionStore; message: Outgoing; about: ItemId | undefined; lost: () => void }

// What the main agent wrote since the user's last message.
function lastReply(session: SessionStore): string[] {
  const { items, byId } = session.state
  const texts: string[] = []
  for (let index = items.length - 1; index >= 0; index--) {
    const item = byId[items[index] ?? ""]
    if (item?.kind === "user") break
    if (item?.kind === "text" && !item.local && !item.quiet) texts.unshift(item.markdown)
  }
  return texts
}

const waitsIn = (session: SessionStore, prompt: PromptId) =>
  session.state.items.some((id) => {
    const item = session.state.byId[id]
    return item?.kind === "user" && item.uuid === prompt && item.queue === "queued"
  })

// True when the rewind that goes out next takes the prompt the moved chat went out with, so the agent forgets it.
function losesMoved({ store: { state }, runner }: Live): boolean {
  if (!state.moved || hiddenPrompts(state).length === 0) return false
  return !shownItems(state.items, state.rewound).some((id) => {
    const item = state.byId[id]
    // For Claude Code a `!` command's output is a prompt too.
    return item?.kind === "user" || (runner.takesShells && item?.kind === "tool" && item.local?.told === true)
  })
}

// Commands that start over or sum up the chat, so nothing goes along with them.
const ALONE = new Set(["clear", "reset", "new", "compact"])

export function createSends(deps: SendDeps) {
  const { live } = deps

  // `conversation`: the one of its store it goes ahead of.
  let carrying: (Carried & { conversation: number }) | null = null

  // The live agent whose restart was refused for good; Enter no longer offers one for it.
  const [restartRefused, setRestartRefused] = createSignal<Live | null>(null)

  // The agent went away on its own: a new process continues the same conversation, and the message goes to it. A claude
  // that stopped responding can still be running out its grace, so its agent waits for it, and Enter again only refuses
  // to send.
  function restart(message: Message, giveBack: () => void): boolean {
    if (deps.switcher.active()) return false
    const target = live()
    const restarted = target.hooks.restartNow
      ? target.hooks.restartNow(deps.restartOptions())
      : target.agent.restart(deps.restartOptions())
    // Nothing had to wait: a claude that cannot be started leaves the message in the prompt.
    if (!(restarted instanceof Promise)) {
      if (!restarted.ok) return false
      relaunch(target, message, giveBack)
      return true
    }
    void restarted.then((done) => {
      if (done.ok) return relaunch(target, message, giveBack)
      log.warn("the restarted agent took no message", done.problem)
      // The chat already says why. Claude's restart can be tried again; another agent's refusal stands for the session.
      if (!target.hooks.restartNow) setRestartRefused(target)
      giveBack()
    })
    return true
  }

  function relaunch(target: Live, message: Message, giveBack: () => void): void {
    if (message.to === null && !message.text.trim() && message.images.length === 0) return
    // The resumed conversation still holds the prompts a rewind hid.
    if (target.store.state.rewound) sendRewound(target, message, giveBack)
    else sendPrompt(target, message, giveBack)
  }

  // Prompts go out in the order they were typed, each once its snapshot is taken or BEFORE_CAP_MS has passed. The
  // chat shows each at once.
  let sending = Promise.resolve()
  // The latest send that starts a turn of its own; an interrupt goes out after it, so it stops that turn.
  let turnSend = Promise.resolve()

  const carry = (next: Carried): void => void (carrying = { ...next, conversation: next.store.state.conversation })

  // `giveBack` returns the text to an empty prompt when the message cannot go out. `kept` goes out before the text but
  // is not shown.
  function sendPrompt(
    target: Live,
    message: Outgoing,
    giveBack?: () => void,
    kept: string[] = [],
    // Goes after the message, so Claude Code does not name things (a plan file) after it.
    shells: Prompt["shells"] = [],
  ): void {
    deps.releaseRewind()
    const uuid = crypto.randomUUID()
    const { store: session } = target
    const { takesShells, takesCommands } = target.runner
    const { commands } = session.lists()
    const command = message.to === null ? commandOf(message.text, commands) : null
    // One an agent does not list is no command to it.
    const listed = !takesCommands && commands !== undefined
    const plain = message.to === null && command === null && (listed || !startsCommand(message.text))
    const delivery = message.delivery === "queue" && target.agent.caps.queue ? "queue" : "steer"
    // A /clear takes it along.
    if (carrying?.store === session && carrying.conversation !== session.state.conversation) carrying = null
    // With an agent that takes nothing ahead of a command, it waits for the next message without one.
    const named = command?.name ?? (takesCommands ? /^\/(\S+)/.exec(message.text)?.[1] : undefined)
    const along =
      plain || (message.to === null && named !== undefined && target.agent.caps.chatWithCommand && !ALONE.has(named))
    const carried = carrying?.store === session && along ? carrying : null
    if (carried) carrying = null
    const told = carried ? [carried.handoff.textFor(message.images.length)] : []
    const broken = plain ? brokenImagesNote(lastReply(session), deps.cwd) : null
    const ahead = [
      ...told,
      ...(takesShells || shells.length === 0 ? [] : [shellsText(shells)]),
      ...(broken ? [broken] : []),
    ]
    const context = ahead.length > 0 ? ahead.join("\n\n") : null
    const images = carried ? [...message.images, ...carried.handoff.images] : message.images
    const { now, ...typed } = message
    const startsTurn = session.state.status !== "running"
    const prompt: Prompt = {
      ...typed,
      id: uuid,
      command,
      delivery,
      waits: !startsTurn,
      kept,
      context,
      images,
      shells: takesShells ? shells : [],
    }
    const run = runOf(target)
    for (const [id, entry] of withdrawable) if (!waitsIn(entry.session, id)) withdrawable.delete(id)
    // What goes out ahead of the text would be lost with it.
    if (!startsTurn && kept.length === 0 && carried === null) withdrawable.set(uuid, { session, shells })
    const show = target.runner.show ?? showEarly
    // The images that moved show with the messages they came from.
    show(session, { ...prompt, images: message.images })
    const capture = deps.capture()
    const ready = capture?.before(uuid, target.agent.session.id || null, session)
    const unsent = () => {
      withdrawable.delete(uuid)
      if (carried && carrying === null) carrying = carried
      giveShellsBack(session, shells)
      capture?.drop(uuid)
      session.notSent(uuid)
      giveBack?.()
    }
    const typedAt = Date.now()
    let readyAt = typedAt
    sending = sending
      .then(() => ready)
      .then(() => {
        readyAt = Date.now()
        // An agent started since (a restart, another session) is not the one the message was typed for.
        if (runOf(live()) !== run) {
          log.warn("the agent changed before the message went out; dropped it")
          return unsent()
        }
        return target.agent.send(prompt).then((sent) => {
          // A message the user waits on longer than this before the agent has it is worth a line in the log.
          const held = Date.now() - typedAt
          if (held > HELD_LOG_MS)
            log.warn("message held before it reached the agent", { ms: held, beforeSend: readyAt - typedAt })
          if (!sent.ok) {
            unsent()
            setControlProblem({ text: sent.problem })
            return
          }
          if (now && !startsTurn && target.agent.caps.backgroundNow) void readNow(target, run, uuid)
        })
      })
      .catch((error: unknown) => {
        log.error("cannot send the message", error)
        unsent()
        setControlProblem({ text: "Couldn't send your message. Try again." })
      })
    if (startsTurn) turnSend = sending
  }

  // Send now, once the message is on the agent's input: the commands that run go to the background so the agent reads
  // it at once. A background request before a command has started does nothing, so one that starts while the message
  // still waits goes then.
  async function readNow(target: Live, run: ReturnType<typeof runOf>, prompt: PromptId): Promise<void> {
    const session = target.store
    while (runOf(live()) === run && session.state.status === "running" && waitsIn(session, prompt)) {
      if (foregroundTasks(session.state).length > 0) {
        void target.agent.tasks.background().then((done) => {
          if (!done.ok) log.info("send now: nothing went to the background", done.problem)
        })
        return
      }
      // oxlint-disable-next-line no-await-in-loop
      await Bun.sleep(100)
    }
  }

  // Messages sent behind a running turn that ↑ may take back, with the `!` commands that went out with them.
  const withdrawable = new Map<PromptId, { session: SessionStore; shells: Prompt["shells"] }>()

  // The `!` commands go out with the next message instead.
  async function withdraw(prompt: PromptId): Promise<boolean> {
    if (deps.switcher.withdraw(prompt)) return true
    const entry = withdrawable.get(prompt)
    const target = live()
    if (!entry || entry.session !== target.store || !target.agent.withdraw) return false
    withdrawable.delete(prompt)
    await sending
    if (runOf(live()) !== runOf(target) || !(await target.agent.withdraw(prompt))) return false
    deps.capture()?.drop(prompt)
    giveShellsBack(entry.session, entry.shells)
    return true
  }

  // `!` commands of a message that did not reach the agent go out with the next one, ahead of any run since.
  function giveShellsBack(session: SessionStore, shells: Prompt["shells"]): void {
    if (shells.length === 0) return
    const untold = untoldShells?.session === session ? untoldShells.shells : []
    untoldShells = { session, shells: [...shells, ...untold] }
  }

  const [goingBack, setGoingBack] = createSignal(false)

  // False when the live agent cannot take the message. While another session starts the message waits for the one that
  // runs after; one with `only` is for that session alone.
  function send(message: Outgoing, giveBack: () => void, only?: Live): boolean {
    if (deps.switcher.active()) {
      deps.switcher.after(() => {
        if ((only && live() !== only) || !send(message, giveBack, only)) giveBack()
      })
      return true
    }
    const target = live()
    if (target.hooks.accepts?.() === false) return false
    // The prompt clears once this returns; a chat item before that would take the welcome screen's draft with it.
    sendRewound(target, message, giveBack)
    return true
  }

  // The prompt is already cleared when this runs, so a failure gives the text back.
  function sendRewound(target: Live, message: Outgoing, giveBack: () => void): void {
    void queueRewind(async () => {
      await sendAfterRewinds(target, message, giveBack)
      // Claude's /clear, under any of its names, takes the turns with it.
      const cleared = target.runner.clears && /^\/(clear|reset|new)(\s|$)/.test(message.text)
      if (cleared && live() === target) deps.cleared?.(message.text)
      await sendPosted(cleared)
    }).catch((error: unknown) => {
      log.error("cannot send after the rewind", error)
      giveBack()
      setControlProblem({ text: "Couldn't send your message. Try again." })
    })
  }

  // What came by itself and has not gone out, in the order it came.
  const posted: Posted[] = []

  // A subagent's result, a late answer, another session's message, a `!` command an idle claude would read: none of
  // these ends a rewind. While one is open they wait for the user's next message, or a redo, and go after it. False
  // when the agent cannot take it; `only` as for send.
  function post(message: Outgoing, lost: () => void, about?: ItemId, only?: Live): boolean {
    if (deps.switcher.active()) {
      deps.switcher.after(() => {
        if ((only && live() !== only) || !post(message, lost, about, only)) lost()
      })
      return true
    }
    const target = live()
    if (target.hooks.accepts?.() === false) return false
    // It never goes into a turn the user started.
    const one: Posted = { session: target.store, message: { ...message, delivery: "queue" }, about, lost }
    void queueRewind(() => {
      posted.push(one)
      return sendPosted()
    }).catch((error: unknown) => log.error("cannot send what came by itself", error))
    return true
  }

  async function sendPosted(cleared = false): Promise<void> {
    while (posted.length > 0 && !live().store.state.rewound) {
      const target = live()
      const next = posted.shift()
      if (!next) return
      const { session, message, about, lost } = next
      if (session !== target.store) lost()
      // The turn it comes out of was undone for good.
      else if (about !== undefined && (cleared || !session.state.byId[about]))
        log.info("kept back what came out of an undone turn")
      // The `!` commands it was sent for went with a message before it.
      else if (message.text !== "" || message.images.length > 0 || untoldShells?.session === session)
        // oxlint-disable-next-line no-await-in-loop -- in the order they came
        await sendAfterRewinds(target, message, lost)
    }
  }

  // A message goes out after the rewinds before it: the conversation goes back to the rewound prompt first, and the
  // chat shows the message only then. A restart keeps the session.
  async function sendAfterRewinds(target: Live, message: Outgoing, giveBack: () => void) {
    const session = target.store
    const steps = hiddenPrompts(session.state).length > 0
    const { goBack } = target
    const again = losesMoved(target)
    if (steps && goBack) setGoingBack(true)
    const back = goBack ? await goBack().finally(() => setGoingBack(false)) : { ok: true as const }
    if (!back.ok) {
      if (back.problem !== null) deps.noticeRewind(back.problem)
      return giveBack()
    }
    if (again && !back.carried && carrying?.store !== session) {
      const window = session.state.usage.context.window ?? CAREFUL_WINDOW
      carry({ store: session, handoff: movedAgain(session.state, window, deps.cwd) })
    }
    // Going back took out the turns the agent started while rewound because a kept background task finished, so it
    // hears their replies again.
    const kept = steps ? keptReplies(session.state) : []
    // A command has to start its message, so the `!` commands stay here for the next one.
    if (message.to === null && startsCommand(message.text)) return sendPrompt(target, message, giveBack, kept)
    const shells = untoldShells?.session === session ? untoldShells.shells : []
    untoldShells = null
    sendPrompt(target, message, giveBack, kept, shells)
  }

  // `!` commands the agent has yet to read; they go out with the next message.
  let untoldShells: { session: SessionStore; shells: Prompt["shells"] } | null = null
  // One runs in the session on the screen; those of a session left may still be ending.
  const shellRuns = new Set<ShellRun>()

  // Resolves once none runs any more.
  function stopShells(): Promise<unknown> {
    for (const run of shellRuns) run.stop()
    return Promise.allSettled([...shellRuns].map((run) => run.done))
  }

  // `told`: nothing is there to read it, as in a replay.
  function runShellCommand(session: SessionStore, command: string, told: boolean): void {
    const id = session.startShell(command, told)
    const run = runShell(command, deps.cwd, (output) => session.shellOutput(id, output))
    shellRuns.add(run)
    void run.done.then(({ output, code, stopped: byUser }) => {
      shellRuns.delete(run)
      session.endShell(id, output, code, byUser)
      if (told) return
      const target = live()
      // The session was left; the one that runs now has commands of its own.
      if (target.store !== session) return
      const shells = untoldShells?.session === session ? untoldShells.shells : []
      const read = byUser ? `${output}${output && !output.endsWith("\n") ? "\n" : ""}[stopped by the user]` : output
      const pending = { session, shells: [...shells, { command, output: read }] }
      untoldShells = pending
      // An idle Claude Code reads the output at once and answers it; every other agent gets it with the next message.
      if (!target.runner.takesShells || session.state.status !== "idle") return
      const restore = () => {
        if (untoldShells === null) untoldShells = pending
      }
      if (!post({ text: "", images: [], to: null }, restore, undefined, target)) restore()
    })
  }

  // Rewinds and redos run one at a time; a message typed meanwhile goes out after them.
  let rewinding: Promise<unknown> = Promise.resolve()
  // The dialog does not open meanwhile.
  const [rewindWork, setRewindWork] = createSignal(0)

  function queueRewind<T>(work: () => Promise<T>): Promise<T> {
    setRewindWork((count) => count + 1)
    const done = rewinding.then(work).finally(() => setRewindWork((count) => count - 1))
    rewinding = done.catch((error: unknown) => log.error("rewind failed", error))
    return done
  }

  return {
    send,
    post,
    // After a redo: what waited for it goes out.
    redone(): void {
      void queueRewind(() => sendPosted()).catch((error: unknown) => log.error("cannot send what waited", error))
    },
    restart,
    restartRefused,
    withdraw,
    runShellCommand,
    stopShells,
    queueRewind,
    rewindWork,
    goingBack,
    // Resolves once the rewinds, and the messages asked before now, are done or on their way.
    settled: () => rewinding,
    // An interrupt waits for the message that starts the turn.
    turnSent: () => turnSend,
    // What the session's next message takes along, and what it still has to take.
    carry,
    carriedBy: (store: SessionStore) => (carrying?.store === store ? carrying.handoff : null),
  }
}

export type Sends = ReturnType<typeof createSends>
