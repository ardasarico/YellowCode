import { reportResume } from "./program-resume.ts"
import { appVersion } from "./build-info.ts"
import { addDefaultParsers, destroyTreeSitterClient } from "@opentui/core"
import { render } from "@opentui/solid"
import { constants } from "node:os"
import { basename } from "node:path"
import { createEffect, createRoot, createSignal, on, Show } from "solid-js"
import { type Agent } from "./agent/agent.ts"
import type { Capabilities } from "./agent/capabilities.ts"
import type { AgentEvent } from "./agent/events.ts"
import type { AgentKindId } from "./agent/ids.ts"
import { createRegistry } from "./agent/registry.ts"
import type { SessionEntry, SessionRef } from "./agent/sessions.ts"
import { claudeKind } from "./agents/claude/agent.ts"
import { mcpRows } from "./agents/claude/mcp-rows.ts"
import { liveProvider, replayProvider, savedProvider } from "./agents/claude/provider.ts"
import { gitRead, gitSync } from "./git.ts"
import type { Draft } from "./input/draft.ts"
import { forgetFiles } from "./input/files.ts"
import { CAREFUL_WINDOW, type Live, type Runner, type View, hasMessage, oneShotOf } from "./live/live.ts"
import { createLimitWait } from "./live/limit-wait.ts"
import { createRelay } from "./live/relay.ts"
import { createSends } from "./live/send.ts"
import { createStartAsks } from "./live/start-asks.ts"
import { createSwitch } from "./live/switch.ts"
import { questionOpen, startFirst } from "./live/first.ts"
import { log } from "./log/log.ts"
import { loadShared } from "./mcp/trust.ts"
import { tildePath } from "./files.ts"
import { movedAgain, movedOf } from "./session/moved.ts"
import type { SessionTitle } from "./session/titler.ts"
import { createSession, loadHistory, type SessionStore } from "./session/session.ts"
import { initSettings, savedModeOf, setKnobs, setSessionSettings, settings } from "./settings/settings.ts"
import { setCopy } from "./session/copies.ts"
import { controlProblem, setControlProblem } from "./session/problem.ts"
import { loadSettings } from "./settings/settings-file.ts"
import { commandLine } from "./cli/command-line.ts"
import { addedIds, KNOWN_AGENTS } from "./cli/known-agents.ts"
import { settleProviders } from "./setup/providers.ts"
import { mods, modsFor, startModUpdates, startMods } from "./mods/mods.ts"
import { createFolderQuestion } from "./trust/question.ts"
import { defaultChannel } from "./update/method.ts"
import { startUpdater } from "./update/updater.ts"
import { loadRewindExtras, type RewindPreview } from "./session/rewind.ts"
import type { Ask } from "./session/types.ts"
import { createCapture } from "./rewind/live-rewind.ts"
import { snapshotsRoot } from "./paths.ts"
import { createBackups } from "./rewind/backups.ts"
import { listPeers } from "./peers/registry.ts"
import { createChanges } from "./changes/changes.ts"
import { livePreview } from "./rewind/preview.ts"
import { createFileRewind } from "./rewind/rewind-files.ts"
import { loadRecording, RecordingError, recordedInfo } from "./agents/claude/connection/recording.ts"
import { parseSpeed } from "./agents/claude/connection/replay.ts"
import { App, type AppProps } from "./ui/app.tsx"
import type { Submission } from "./ui/completion.ts"
import { cut, oneLine } from "./text.ts"
import { getParsers } from "./ui/markdown/parsers/parsers.ts"
import { everywhereAsk, peerAsk } from "./peers/ask.ts"
import { sessionMessage } from "./peers/envelope.ts"
import { startPeers } from "./peers/host.ts"
import { removeAnswerImages } from "./ui/ask/pasted-image.ts"
import { sweepLeftovers } from "./temp-files.ts"
import { removeViewedImages } from "./ui/dialog/image-view.tsx"
import { forgetRefs } from "./ui/markdown/refs.ts"
import { deletedText } from "./ui/rewind/start-ask-dialog.tsx"
import { editorOpen } from "./input/editor.ts"
import { TerminalCheck } from "./ui/terminal-check.tsx"
import { justUpdated, rememberTerminal, terminalKnown } from "./ui/ui-state.ts"
import { errorText } from "./errors.ts"
import { keepEarlyKeys } from "./cli/early-keys.ts"
import { createProviders } from "./agents/providers.ts"
import { createListed } from "./models/listed.ts"
import { createLimits } from "./live/limits.ts"
import { createOpening, type Picked } from "./live/opening.ts"
import { createAppAsks } from "./live/app-asks.ts"
import { createSessionMemory } from "./memory/session.ts"
import { createKnobs } from "./live/knobs.ts"
import { createStarter } from "./live/start.ts"
import { tellAgain } from "./live/told-once.ts"
import { createProjectQuestions } from "./live/project-questions.ts"
import { noticeRewind, keptNotice, createRewinds } from "./live/rewinds.ts"
import { followScreen } from "./live/follow-screen.ts"
import { createModelSource } from "./live/model-source.ts"
import { createOpenSession } from "./live/open-session.ts"
import { createLiveChildren } from "./live/children.ts"
import { leftBehind } from "./session/handoff.ts"
import { copyAsk } from "./subagents/asks.ts"
import { gone, nameOf } from "./subagents/children.ts"
import { openScreen } from "./ui/screen.ts"
import { createInstalled, createSessionList, manageSessions } from "./live/session-list.ts"

function fail(message: string): never {
  process.stderr.write(`${message}\n`)
  process.exit(1)
}

// A command that only prints or manages something ends here.
const cli = await commandLine()
const values = cli.args
const isReplay = values.replay !== undefined
// The agent starts with the saved settings, so they are read first.
const { settings: stored, problem, backup } = loadSettings()
if (!isReplay) stored.providers = await settleProviders(stored, KNOWN_AGENTS)
if (!process.stdin.isTTY || !process.stdout.isTTY) fail("yellowcode needs a terminal; stdin and stdout must be a TTY")
const early = keepEarlyKeys()

const BRANCH = ["rev-parse", "--abbrev-ref", "HEAD"]

const cwd = process.cwd()
// The branch is read again after each turn and when the user comes back, since either may have switched it.
const [branch, setBranch] = createSignal(gitSync(BRANCH, cwd))
let branchRead = 0
async function refreshBranch(): Promise<void> {
  const read = ++branchRead
  const result = await gitRead(BRANCH, cwd, 2000)
  if (read !== branchRead) return
  setBranch(result?.code === 0 ? result.stdout.trim() || null : null)
}
const workspace = {
  cwd: tildePath(cwd),
  get branch() {
    return branch()
  },
  version: appVersion,
}
// The replay's session, or the one live starts with; opening another session brings a new store.
const firstSession = createSession({ starting: !isReplay })
initSettings(stored)

// The agent of the session YellowCode runs now; another session replaces it. Never set in a replay.
let live: Live
// For what can be asked before the first session runs.
const liveNow = (): Live | undefined => live

// No task of a saved conversation runs, so none can be sent to the background.
const recorded = (caps: Capabilities): Capabilities => ({ ...caps, backgroundNow: false })

// The App's intents go to the agent of the moment, so a restart under the same App keeps working.
const taskActions: Agent["tasks"] = {
  stop: (id) => live.agent.tasks.stop(id),
  background: () => live.agent.tasks.background(),
}
const extensions: Pick<Agent, "mcp" | "skills"> = {
  mcp: {
    toggle: (name, enabled) => live.agent.mcp.toggle(name, enabled),
    reconnect: (name) => live.agent.mcp.reconnect(name),
    login: (name) => live.agent.mcp.login(name),
  },
  skills: {
    toggle: (id, enabled) => live.agent.skills.toggle(id, enabled),
    reload: () => live.agent.skills.reload(),
  },
}
const infoReads: Pick<Agent, "context" | "usage" | "settings"> = {
  context: () => live.agent.context(),
  usage: () => live.agent.usage(),
  settings: {
    rows: () => live.agent.settings.rows(),
    write: (id, value) => live.agent.settings.write(id, value),
  },
}
const addedProviders = () =>
  addedIds(settings).flatMap((id) => KNOWN_AGENTS.filter((known) => known.id === id).map(({ name }) => ({ id, name })))

// One for the app's life: each claude fills it from its initialize reply.
const claudeLists = liveProvider((query) => live.agent.files(query))
const claude = claudeKind(
  {
    provider: claudeLists,
    // A file outside the project is read before an allowed call may change it.
    beforeAllow: (ask: Ask) => capture?.asked(ask.toolUseId, ask.writes),
  },
  values.sessions ?? null,
)
const restartOptions = () => starter.restartOptions(screen?.modePicked() ?? false)
const providers = createProviders({
  cwd,
  claude: { kind: claude, lists: claudeLists },
  store: () => chat().session,
  files: (query) => live.agent.files(query),
  restartOptions,
  askFolder: () => folderQuestion.wait(),
})
const runners = providers.map(({ runner }) => runner)
const agentKinds = runners.map(({ kind }) => kind)
const installed = createRegistry(agentKinds)
const runnerById = (id: AgentKindId) => runners.find((runner) => runner.kind.id === id)

function runnerOf(ref: SessionRef): Runner {
  const runner = runnerById(ref.agent)
  if (!runner) throw new Error(`no installed agent ${ref.agent}`)
  return runner
}

const listed = createListed(agentKinds, cwd)
const limits = createLimits({
  cwd,
  kindOf: (id) => runnerById(id)?.kind,
  running: () => live.runner.kind,
  added: addedProviders,
})
const opening = createOpening({
  cwd,
  args: values,
  stored,
  runners,
  added: addedProviders,
  ensure: listed.ensure,
  fail,
})
const wanted = isReplay ? { open: null, model: null, provider: undefined } : await opening.asked()

// A replay is a Claude recording.
const picked = isReplay ? null : await opening.pick(wanted)
const opens = picked?.runner.kind ?? claude
// What tellPicked showed last.
let startNotice: { text: string } | null = null
// Nothing here runs while a mod's code does not come back, so Ctrl+C reaches the process as a signal until they are loaded.
process.stdin.setRawMode(false)
await startMods(values["no-mods"], { id: opens.id, name: opens.name, caps: opens.caps }, (id) =>
  process.stdout.write(id === null ? "\r\x1b[2K" : `\r\x1b[2KLoading mod ${id}… Ctrl+C quits`),
)
process.stdin.setRawMode(true)

// The App that comes with another session starts with what the prompt of the last one held.
const draft: { current: Draft | undefined } = { current: cli.draft }

const appAsks = createAppAsks()
const relay = createRelay({ running: liveNow, others: () => peers })
const memory = createSessionMemory({ cwd, live: liveNow, replay: isReplay })
const knobs = createKnobs({
  cwd,
  live: () => live,
  switcher: () => switcher,
  named: values.model !== null,
  modesOf: (id) => children.modes(id),
})
const children = createLiveChildren({
  cwd,
  live: liveNow,
  providers,
  added: addedProviders,
  models: listed.rows,
  relay,
  switcher: () => switcher,
  sends: () => sends,
  capture: () => capture,
})
const starter = createStarter({
  cwd,
  replay: isReplay,
  live: () => live,
  memory,
  children,
  knobs,
  sends: () => sends,
  relay,
  peerTools: () => peers?.tools ?? [],
  asked: wanted,
  started(store, trusted, shared) {
    if (!folderQuestion.offer(store, trusted)) offerOthers(store, shared)
  },
})

// A new session of the same agent with what was picked in this one, for one without a message yet.
async function startAgain(waits: string): Promise<boolean> {
  const old = live
  const carried = sends.carriedBy(old.store)
  const { pass, ...taken } = knobs.again(old)
  const started = await switcher.startNew(old.runner, {
    waits,
    ...taken,
    ready: (next) => {
      pass(next)
      if (carried) {
        next.store.moveIn(movedOf(old.store.state))
        sends.carry({ store: next.store, handoff: carried })
      }
      tellAgain(old.store, next.store)
    },
  })
  // The new App shows only problems told since it came.
  if (started && startNotice !== null && controlProblem() === startNotice) tellPicked()
  return started
}

const questions = createProjectQuestions({
  cwd,
  live: () => live,
  asks: appAsks,
  memory,
  sharedFor: (runner) => starter.sharedFor(runner),
  startAgain,
})
// Whether the questions after the folder's have been asked.
const [allAsked, setAllAsked] = createSignal(false)

// What a start asks once the folder has its answer.
function offerOthers(store: SessionStore, shared = loadShared(cwd)): void {
  startAsks.offer(() => {
    questions.offer(store, shared)
    setAllAsked(true)
  })
}

const folderQuestion = createFolderQuestion({
  cwd,
  store: () => live.store,
  begun: () => hasMessage(live.store.state),
  startAgain: () => startAgain("use your answer about this folder"),
  later: () => live.mcp.later(),
  next: offerOthers,
  refusal: () => live.runner.refusal?.() ?? null,
})

// Ends what feeds the chat: the live agent, or the replay.
function closeSource(): void {
  if (mode.kind === "live") {
    void live.subagents.closeAll()
    void switcher.stop(live.agent)
  } else void mode.replay.close()
}

async function replayMode(file: string) {
  const speed = parseSpeed(values.speed ?? "1")
  if (speed === null) fail(`Invalid speed "${values.speed}"; see yellowcode --help`)
  const recording = await loadRecording(file).catch((error: unknown) => {
    fail(error instanceof RecordingError ? `Couldn't load replay: ${error.message}` : String(error))
  })
  // A replay is a Claude recording.
  const replay = claude.replay(recording, speed, firstSession)
  const info = {
    file: basename(file),
    speed: speed === "instant" ? "instant" : `${speed}x`,
    status: replay.replayStatus,
  }
  const provider = replayProvider(recording)
  // A replay's Bash changes and conflicts are made up, in a sidecar next to the recording.
  const preview: RewindPreview = () => loadRewindExtras(file)
  return { kind: "replay" as const, replay, recording, info, provider, preview }
}

const switcher = createSwitch({
  live: () => live,
  runnerOf,
  start: starter.start,
  startOptions: starter.options,
  startProblem: starter.problem,
  modsFor,
  capture: () => capture,
  settled: () => sends.settled(),
  discard: async (kind, ref) => {
    const elsewhere = listPeers().some(
      ({ pid, agent, session }) => pid !== process.pid && agent === ref.agent && session === ref.id,
    )
    if (elsewhere || !(await kind.remove?.run(ref))?.ok) return
    setCopy(ref, false)
  },
  copied: (ref) => {
    try {
      setCopy(ref, true)
    } catch (error) {
      log.warn("a copy is not marked in /resume", String(error))
    }
  },
  show: showLive,
})
const sends = createSends({
  cwd,
  live: () => live,
  switcher,
  capture: () => capture,
  releaseRewind: () => fileRewind.release(),
  cleared: () => {
    if (mode.kind === "live") questions.cleared(loadShared(cwd))
  },
  noticeRewind,
  restartOptions,
})
const startAsks = createStartAsks({
  hold: sends.queueRewind,
  settled: (outcome) =>
    noticeRewind(
      outcome.kind === "failed"
        ? `Couldn't put the files back: ${outcome.reason}`
        : outcome.kind === "done"
          ? keptNotice(outcome.kept)
          : null,
    ),
  deleted: (result) => setControlProblem({ text: deletedText(result) }),
})

// Live sessions on this machine see this one and can message it; a replay takes no part.
const peers = isReplay
  ? null
  : await startPeers(cwd, {
      session: null,
      agent: opens.id,
      title: "",
      model: "",
      status: "idle",
      hidden: false,
    }).catch((error: unknown) => {
      log.warn("cannot open the session inbox", error)
      return null
    })

async function liveMode(first: Picked) {
  // Live shows the model and effort the agent reports, and nothing until it does.
  setKnobs({ model: null, effort: null, ultracode: false })
  const started = await opening.start(first, firstSession, starter, wanted)
  live = started.live
  return { kind: "live" as const, first: live, notice: started.notice }
}

const mode = picked === null ? await replayMode(values.replay ?? "") : await liveMode(picked)
const shownFirst = mode.kind === "live" ? mode.first.store : firstSession
// Snapshots of the project around each prompt, for rewinding its files; a replay touches no files.
const capture = mode.kind === "live" ? createCapture(cwd) : null
let unfollow = capture?.follow(shownFirst)
const fileRewind = createFileRewind(capture, cwd)
const backups = mode.kind === "live" ? createBackups({ root: snapshotsRoot(), days: () => settings.rewindDays }) : null
if (backups) {
  backups.watch()
  startAsks.ready(fileRewind, backups)
}
const changes = capture && createChanges(capture, cwd)
const preview = livePreview(capture, cwd, (session) => fileRewind.pending(session))
const firstInfo = mode.kind === "replay" ? recordedInfo(mode.recording) : null
const firstServers = firstInfo && mcpRows(firstInfo.mcpServers, firstInfo.tools)
const firstModel = firstInfo?.model ?? null
const readOnlyProvider = mode.kind === "live" ? savedProvider(claudeLists) : mode.provider
// Languages OpenTUI does not bundle, for code blocks, diffs and the file view (tools/parsers-config.json).
addDefaultParsers(await getParsers())

early.stop()
const { renderer, checked } = await openScreen({
  skipCheck: values["skip-terminal-check"],
  onFocus: () => void refreshBranch(),
})

let quitting = false
// Each close() is bounded on its own; this bounds the quit as a whole.
const QUIT_WAIT_MS = 8000
// The highlighter has nothing to save, and the terminal comes back only after it.
const HIGHLIGHTER_WAIT_MS = 1000

async function quit(code = 0): Promise<void> {
  if (quitting) return
  quitting = true
  // One ended by a signal stays, so the terminal can bring it back.
  if (code === 0) reportResume(renderer, null, cwd)
  setTimeout(() => process.exit(code), QUIT_WAIT_MS)
  const switched = switcher.quit()
  mods.unloadAll()
  // Files stay as a rewind left them, and the agent hears nothing of it; /redo works once the session is opened again.
  const sweeping = fileRewind.stop().then(() => capture?.stop())
  const shells = sends.stopShells()
  const oneShots = Promise.allSettled(runners.flatMap(({ kind }) => kind.stopOneShots?.() ?? []))
  closeSource()
  try {
    await Promise.race([destroyTreeSitterClient(), Bun.sleep(HIGHLIGHTER_WAIT_MS)])
  } finally {
    // The renderer tears itself down on QUIT_SIGNALS before this runs.
    if (!renderer.isDestroyed) {
      if (renderer.capabilities?.program_status) renderer.setProgramStatus({ state: "clear" })
      renderer.setTerminalTitle("")
      renderer.destroy()
    }
    // The terminal comes back to its normal state asynchronously, and exiting before that leaves it broken.
    await Promise.allSettled([renderer.closed, switched, sweeping, shells, oneShots])
    process.exit(code)
  }
}

// The renderer handles these by tearing itself down without exiting, so they quit the app.
const QUIT_SIGNALS = ["SIGINT", "SIGTERM", "SIGQUIT", "SIGABRT", "SIGPIPE", "SIGBUS"] as const

process.on("exit", () => {
  void sends.stopShells()
  peers?.close()
  closeSource()
  removeViewedImages()
  removeAnswerImages()
})
for (const signal of QUIT_SIGNALS)
  process.on(signal, () => {
    // Ctrl+C in an editor that leaves it to the terminal is meant for the editor.
    if (signal !== "SIGINT" || !editorOpen()) void quit(128 + constants.signals[signal])
  })
process.on("SIGHUP", () => {
  closeSource()
  process.exit(129)
})
// What an earlier YellowCode left when it was killed.
sweepLeftovers()

function start(): void {
  if (mode.kind === "live") live.hooks.begin?.()
  else mode.replay.begin()
}

// A transcript shown read-only (a replay, or --sessions), in place of the main App.
const [view, setView] = createSignal<View | null>(null)
// What the main App shows: the session the agent runs (or the replay's), and, once resumed, its transcript.
const [chat, setChat] = createSignal<{ session: SessionStore; resumed: View | null; movedTitle?: SessionTitle }>({
  session: shownFirst,
  resumed: null,
})
// The kind of the agent that runs now; another agent's session changes it.
const [runningKind, setRunningKind] = createSignal(mode.kind === "live" ? mode.first.runner.kind.id : opens.id)
// Told on the home screen until the first message of this run.
let updated = mode.kind === "live" && justUpdated(appVersion)
const screen = createRoot(() => {
  createEffect(() => {
    if (hasMessage(chat().session.state)) updated = false
  })
  createEffect(
    on(
      () => chat().session.state.turn,
      (turn, before) => {
        if (turn !== null || before === null || before === undefined) return
        forgetFiles()
        forgetRefs()
        void refreshBranch()
      },
    ),
  )
  if (mode.kind !== "live") return null
  return followScreen({
    cwd,
    live: () => live,
    running: runningKind,
    shown: () => chat().session,
    knobs,
    limits,
    children,
    starter,
    peers,
    claudeModels: claudeLists.models,
    resumable(id) {
      if (!quitting) reportResume(renderer, id, cwd)
    },
  })
})
// Waits for a limit to be free, for the turn it cut off.
const limitWait = createRoot(() =>
  createLimitWait({
    on: () => mode.kind === "live" && settings.limitWait === "on",
    session: () => chat().session.state,
    stillOut: limits.stillOut,
    send(message) {
      const giveBack = () => switcher.giveBack({ ...message, draft: { text: message.text, chips: [] } })
      if (!sends.send({ ...message, to: null }, giveBack)) giveBack()
    },
    gaveUp: () =>
      live.store.event({
        type: "notice",
        level: "warning",
        text: "The limit is still full after its reset, so YellowCode stopped waiting. Send your message again later.",
        at: Date.now(),
      }),
  }),
)

let openings = 0

async function open(entry: SessionEntry): Promise<void> {
  const token = ++openings
  const part = await installed.kindOf(entry.ref).history(entry.ref, null)
  if (token !== openings) return
  const store = createSession()
  loadHistory(store, part.events)
  closeSource()
  const [earlier, setEarlier] = createSignal(part.earlier)
  setView({ entry, session: store, earlier, setEarlier })
}

// The next session takes the screen in place of the current one, whose agent closes.
// The title of the session on the screen.
let shownTitle: SessionTitle | undefined

function showLive(next: Live, following: (() => void) | undefined, resumed: View | null): void {
  const current = live
  // Its background agents may write until its agent is gone, and those writes still go to its prompts.
  const left = unfollow
  unfollow = following
  void current.subagents.closeAll()
  void sends.stopShells()
  void switcher.stop(current.agent).finally(() => left?.())
  fileRewind.park()
  // Opening another session starts from the agent's own model and effort.
  setKnobs({ model: null, effort: null, ultracode: false })
  live = next
  children.show(next.subagents)
  setRunningKind(next.runner.kind.id)
  // The mods may have changed while it started.
  starter.giveTools(next)
  next.hooks.begin?.()
  setChat({ session: next.store, resumed, movedTitle: !resumed && next.store.state.moved ? shownTitle : undefined })
  if (resumed) rewinds.resume(next, resumed)
}

const liveRef = (): SessionRef => ({
  agent: live.runner.kind.id,
  id: live.store.state.info?.id ?? live.agent.session.id,
})

// /fork, and "Open a copy from here" in the rewind dialog. Only the conversation is copied; no file is touched.
const forkLive: NonNullable<AppProps["onFork"]> = ({ title, typed, at }) => {
  const { state } = live.store
  if (!hasMessage(state)) {
    setControlProblem({ text: "Nothing to copy yet" })
    return false
  }
  if (switcher.working("open a copy")) return false
  const from = live
  const kept = () => from.subagents.list().filter((child) => !gone(child))
  const working = () =>
    kept()
      .filter((child) => child.state !== "idle")
      .map(nameOf)
  // What a rewind hid is not in the copy either.
  const rewound = state.rewound ? state.byId[state.rewound.userId] : undefined
  const before = at?.prompt ?? (rewound?.kind === "user" ? rewound.uuid : undefined) ?? null
  const first = state.items.map((id) => state.byId[id]).find((item) => item?.kind === "user")?.text
  const named = `“${cut(oneLine(title || first), 20)}”`
  // A copy from before the prompt the moved chat went out with does not have it, nor one made while it still waits for
  // that prompt.
  const firstPrompt = state.items.map((id) => state.byId[id]).find((item) => item?.kind === "user")
  const without = before !== null && firstPrompt?.kind === "user" && firstPrompt.uuid === before
  const older = state.moved && (without || sends.carriedBy(from.store) !== null) ? state : null
  const entry = { ref: liveRef(), title, firstPrompt: "", cwd, branch: null, model: null, modified: Date.now() }
  const copy = () =>
    switcher.copy(entry, before, {
      typed,
      ...knobs.onwards(from),
      ready: ({ store }) => {
        const tell = (level: "info" | "warning", text: string) =>
          store.event({ type: "notice", level, text, at: Date.now() })
        tell("info", `Copy of ${named} · original in /resume · files unchanged`)
        // The chat the copy took over still says that they run.
        const stops = working()
        if (stops.length > 0) tell("warning", `Stopped: ${stops.join(", ")}. The results do not come here.`)
        const names = kept().map((child) => `${child.id} (${nameOf(child)})`)
        const moved = older && store.state.moved === undefined ? older : null
        if (moved) store.moveIn(movedOf(moved))
        if (names.length === 0 && !moved) return
        const again = moved && movedAgain(moved, moved.usage.context.window ?? CAREFUL_WINDOW, cwd)
        const textFor = (own: number) =>
          [...(names.length > 0 ? [leftBehind(names)] : []), ...(again ? [again.textFor(own)] : [])].join("\n\n")
        sends.carry({ store, handoff: { textFor, images: again?.images ?? [] } })
      },
    })
  const stops = working()
  const asked =
    stops.length === 0 ? Promise.resolve(true) : appAsks.confirm(from.store, copyAsk(crypto.randomUUID(), stops))
  asked
    .then((yes) => yes && live === from && copy())
    .then((opened) => {
      if (opened && at) switcher.giveBack({ text: at.draft.text, images: [], draft: at.draft })
    })
    .catch((error: unknown) => {
      log.error("cannot open a copy", error)
      setControlProblem({ text: `Couldn't open a copy: ${errorText(error)}` })
    })
  return true
}

// A /clear on an agent with none of its own: a new session of the same agent, the one left stays in /resume. /clear
// keeps the session's mode; /new starts in the one saved in /settings, for which a claude that clears itself needs a
// new process too. Null leaves the command to the agent.
function clearLive(typed: Submission): boolean | null {
  const saved = /^\/new(\s|$)/.test(typed.text) ? savedModeOf(live.runner.kind.id) : null
  if (live.runner.clears && (saved === null || saved === live.store.state.permissionMode)) return null
  const waits = "start a new session"
  if (switcher.working(waits)) return false
  const { picked: taken, inherit, ...onwards } = knobs.onwards(live)
  const { mode: _kept, ...others } = taken ?? {}
  switcher
    .startNew(live.runner, {
      waits,
      cleared: true,
      typed,
      ...onwards,
      ...(saved === null ? { picked: taken, inherit } : { picked: others }),
    })
    .catch((error: unknown) => log.error("cannot start a new session", error))
  return true
}

const modelSource = createModelSource({
  cwd,
  live: () => live,
  asks: appAsks,
  switcher,
  sends,
  knobs,
  runnerById,
  nameOf: (id) => KNOWN_AGENTS.find((known) => known.id === id)?.name ?? id,
  added: addedProviders,
  ensure: listed.ensure,
  definitions: children.definitions,
  async whole() {
    const { resumed } = chat()
    if (!resumed) return
    // A read that is under way may bring one part only.
    await loadEarlier(resumed, Infinity)
    await loadEarlier(resumed, Infinity)
  },
})

// With "Ask first" a message waits for the user, asked the way a permission is.
peers?.holdWith((id, message) => {
  if (settings.peerMessages !== "ask") return false
  appAsks.open(live.store, peerAsk(id, message), (reply) => {
    if (reply.type === "option" && reply.option === "always") setSessionSettings({ peerMessages: "run" })
    peers.release(id, reply.type === "option" && reply.option !== "decline")
  })
  return true
})

// A broadcast to every session on the machine goes out only once the user lets it.
peers?.confirmWith((message) => appAsks.confirm(live.store, everywhereAsk(crypto.randomUUID(), message)))

// A tool call another YellowCode was given for this one's session runs in the session running now.
peers?.takeWith((call, signal, claim) => live.agent.take?.(call, signal, claim) ?? Promise.resolve(null))
// A message from another session goes out as a prompt of the session running now.
peers?.sendWith((message) => {
  const text = sessionMessage({ ...message.from, broadcast: message.broadcast, text: message.text })
  // It is for this session, not for one that takes its place while the message waits.
  return sends.post({ text, images: message.images, to: null }, () => {}, undefined, live)
})

// The session is the App's own; a title for a session left meanwhile is dropped.
function rename(session: SessionStore, title: string): void {
  if (session !== live.store) return
  const copied = switcher.named(live)
  void live.agent.rename(title).then((done) => {
    if (copied && done.ok && done.note)
      session.event({ type: "notice", level: "info", text: done.note, at: Date.now() })
  })
}

function notEarlier(error: unknown): void {
  log.error("cannot load earlier conversation", error)
  setControlProblem({ text: `Couldn't read the earlier messages: ${errorText(error)}` })
}

// One read at a time: the top of the chat and the search in it both ask for what comes before. The search asks for many
// parts at once, as each addition costs as much as the whole chat is long.
const readingEarlier = new WeakMap<View, Promise<void>>()
function loadEarlier(shown: View, parts = 1): Promise<void> {
  const reading = readingEarlier.get(shown) ?? readEarlier(shown, parts).finally(() => readingEarlier.delete(shown))
  readingEarlier.set(shown, reading)
  return reading
}

async function readEarlier(shown: View, parts: number): Promise<void> {
  let cursor = shown.session.state.conversation > 0 ? null : shown.earlier()
  if (cursor === null) return void shown.setEarlier(null)
  const read: AgentEvent[][] = []
  while (read.length < parts && cursor !== null) {
    // oxlint-disable-next-line no-await-in-loop -- each part tells where the next one starts
    const part = await installed.kindOf(shown.entry.ref).history(shown.entry.ref, cursor)
    read.push(part.events)
    cursor = part.earlier
  }
  // A /clear took the conversation they are from.
  if (shown.session.state.conversation > 0) return void shown.setEarlier(null)
  shown.session.prepend(read.toReversed().flat())
  shown.setEarlier(cursor)
}

const agents = createInstalled(agentKinds, () => live)
const inPlace = mode.kind === "live" && values.sessions === undefined
const openSession = createOpenSession({ live: () => live, runnerOf, knobs, asks: appAsks, switcher })
const sessionList = createSessionList({
  cwd,
  // A replay lists Claude's.
  kinds: () => (mode.kind === "live" ? agents.usable() : Promise.resolve([claude])),
  added: addedProviders,
  open: (entry) => (inPlace ? openSession(entry) : open(entry)),
})
const sessions = {
  ...sessionList,
  list: () => sessionList.list(mode.kind === "live" ? live : null),
  ...(inPlace && { manage: manageSessions({ cwd, kinds: agentKinds, mine: liveRef, switcher, capture, backups }) }),
}

const rewinds = createRewinds({ files: fileRewind, sends, loadEarlier })

const found = await checked
const terminal = found && !terminalKnown(found.name) ? found : null
if (terminal) log.info("terminal without images", terminal.name)
const [checking, setChecking] = createSignal(terminal !== null)
if (terminal === null) start()

function Main() {
  return (
    <Show
      when={view()}
      keyed
      fallback={
        // Keyed on what it shows, so a restart keeps the App and another session gets a new one.
        <Show when={chat()} keyed>
          {(current) => (
            <App
              session={current.session.state}
              agent={mode.kind === "live" ? live.runner.kind : claude}
              caps={mode.kind === "live" ? live.agent.caps : mode.replay.caps}
              model={() => current.session.state.info?.model ?? firstModel}
              firstInfo={firstInfo}
              firstServers={firstServers}
              shared={mode.kind === "live" ? () => live.mcp.session() : undefined}
              lists={current.session.lists}
              workspace={workspace}
              replay={mode.kind === "replay" ? mode.info : null}
              title={
                current.resumed
                  ? { title: current.resumed.entry.title, summary: current.resumed.entry.firstPrompt }
                  : undefined
              }
              memoryFolder={mode.kind === "live" ? memory.folder : undefined}
              onTrust={mode.kind === "live" ? () => folderQuestion.ask() : undefined}
              onTidyMemory={memory.tidy}
              oneShot={mode.kind === "live" ? oneShotOf(live) : values.titles === true ? claude.oneShot : undefined}
              sessionRef={mode.kind === "live" ? () => live.agent.session : undefined}
              // The App before it showed the settings file's problem already.
              settingsProblem={current.resumed ? null : problem}
              settingsBackup={current.resumed ? null : backup}
              provider={mode.kind === "live" ? live.runner.provider : mode.provider}
              extensions={mode.kind === "live" ? extensions : undefined}
              sessions={sessions}
              agents={mode.kind === "live" ? agents : undefined}
              earlier={current.resumed ? current.resumed.earlier() !== null : false}
              onEarlier={(parts) => {
                if (!current.resumed) return
                loadEarlier(current.resumed, parts).catch(notEarlier)
              }}
              onSubmit={(message, giveBack) => {
                const empty = message.to === null && !message.text.trim() && message.images.length === 0
                if (mode.kind === "replay") {
                  // An empty Enter releases the next recorded message.
                  if (!empty && !mode.replay.accepts()) return false
                  const prompt = {
                    ...message,
                    id: "",
                    command: null,
                    delivery: "steer" as const,
                    kept: [],
                    context: null,
                    shells: [],
                  }
                  void mode.replay.send(prompt)
                  return true
                }
                if (empty) return true
                // The prompt holds what is typed meanwhile; a message to a subagent or a setting goes nowhere then.
                if (switcher.active()) {
                  setControlProblem({ text: "Another session is starting" })
                  return false
                }
                return sends.send(message, giveBack)
              }}
              switching={mode.kind === "live" ? switcher : undefined}
              draft={mode.kind === "live" ? draft : undefined}
              onClear={mode.kind === "live" ? clearLive : undefined}
              onFork={mode.kind === "live" && live.agent.caps.fork ? forkLive : undefined}
              onRestart={
                mode.kind === "live" &&
                live.agent.caps.restart &&
                sends.restartRefused() !== live &&
                !live.store.state.final
                  ? (message, giveBack) => !quitting && sends.restart(message, giveBack)
                  : undefined
              }
              onAnswer={(ask, reply) => {
                if (folderQuestion.owns(ask.requestId)) return void folderQuestion.answer(ask.requestId, reply)
                if (appAsks.answer(ask.requestId, reply)) return
                if (mode.kind === "live" && live.subagents.answer(ask.requestId, reply)) return
                if (ask.ownPlan) return current.session.settlePlan(ask.requestId, reply)
                void (mode.kind === "replay" ? mode.replay : live.agent).answer(ask.requestId, reply)
              }}
              onQuit={() => void quit()}
              onShell={(command) => sends.runShellCommand(current.session, command, mode.kind !== "live")}
              onShellStop={() => void sends.stopShells()}
              onWithdraw={mode.kind === "live" ? sends.withdraw : undefined}
              onInterrupt={
                mode.kind === "live"
                  ? () => {
                      // The interrupt waits for a message that starts the turn, but the chat shows it at once.
                      current.session.interrupting()
                      const asked = live.agent
                      void sends.turnSent().then(() => asked.interrupt())
                    }
                  : undefined
              }
              tasks={mode.kind === "live" ? taskActions : undefined}
              children={mode.kind === "live" ? children.actions : undefined}
              onTitle={mode.kind === "live" ? (title) => rename(current.session, title) : undefined}
              freeTitle={mode.kind === "live" ? (title) => peers?.freeTitle(title) ?? title : undefined}
              movedTitle={current.movedTitle}
              onShownTitle={
                mode.kind === "live"
                  ? (title) => {
                      shownTitle = title.title ? title : undefined
                      peers?.update({ title: title.title })
                    }
                  : undefined
              }
              knobs={mode.kind === "live" ? knobs.actions : undefined}
              models={mode.kind === "live" ? modelSource : undefined}
              info={mode.kind === "live" ? infoReads : undefined}
              limits={mode.kind === "live" ? limits.source : undefined}
              limitWait={mode.kind === "live" ? limitWait : undefined}
              updated={updated}
              permissions={
                mode.kind === "live"
                  ? {
                      rules: () => current.session.lists().rules ?? null,
                      refresh: () => live.agent.refresh("rules"),
                      remove: (id) => live.agent.permissions.remove(id),
                    }
                  : undefined
              }
              startAsk={mode.kind === "live" ? startAsks.ask : undefined}
              changes={
                changes
                  ? {
                      ...changes,
                      // A message sent meanwhile waits until the file is back.
                      putBack: (...asked) => sends.queueRewind(() => changes.putBack(...asked)),
                      bringBack: (...asked) => sends.queueRewind(() => changes.bringBack(...asked)),
                    }
                  : undefined
              }
              rewind={
                mode.kind === "replay"
                  ? {
                      preview: mode.preview,
                      onRewind: (rewound) => {
                        current.session.rewind(rewound)
                        return true
                      },
                      onRedo: () => current.session.redo(),
                    }
                  : // Without a cut the agent would keep the rewound turns, so nothing is rewound.
                    live.agent.caps.cut
                    ? {
                        preview: (session, selected) => sends.settled().then(() => preview(session, selected)),
                        offReason: () => capture?.offReason(),
                        working: () => sends.rewindWork() > 0,
                        goingBack: sends.goingBack,
                        onRewind: (rewound, seen) => rewinds.rewind(live, rewound, seen),
                        onRedo: () => rewinds.redo(live),
                      }
                    : undefined
              }
            />
          )}
        </Show>
      }
    >
      {(shown) => (
        <App
          session={shown.session.state}
          lists={shown.session.lists}
          agent={installed.kindOf(shown.entry.ref)}
          caps={recorded(installed.kindOf(shown.entry.ref).caps)}
          model={() => shown.entry.model?.id ?? firstModel}
          workspace={{ ...workspace, cwd: tildePath(shown.entry.cwd), branch: shown.entry.branch }}
          replay={null}
          readOnly={{ title: shown.entry.title, summary: shown.entry.firstPrompt, modified: shown.entry.modified }}
          settingsProblem={null}
          provider={readOnlyProvider}
          sessions={sessions}
          earlier={shown.earlier() !== null}
          onEarlier={(parts) => {
            loadEarlier(shown, parts).catch(notEarlier)
          }}
          onSubmit={() => true}
          onAnswer={() => {}}
          onQuit={() => void quit()}
        />
      )}
    </Show>
  )
}

// What the start has to say once the App shows: why the saved default agent did not open.
function tellPicked(): void {
  if (mode.kind !== "live" || mode.notice === null) return
  startNotice = { text: mode.notice }
  setControlProblem(startNotice)
}

await render(
  () => (
    <Show when={checking() ? terminal : null} fallback={<Main />}>
      {(shown) => (
        <TerminalCheck
          problem={shown()}
          onContinue={() => {
            rememberTerminal(shown().name)
            setChecking(false)
            start()
            tellPicked()
          }}
          onQuit={() => void quit()}
        />
      )}
    </Show>
  ),
  renderer,
)
if (terminal === null) tellPicked()
if (mode.kind === "live")
  startFirst(
    { open: wanted.open, list: values.resume?.id === null, send: cli.send },
    {
      ready: () => allAsked() && startAsks.ask() === null && !questionOpen(chat().session.state),
      switcher,
      store: () => live.store,
    },
  )
// The terminal check takes its own keys, so early keys there are dropped rather than taken as a choice.
if (terminal === null) setTimeout(() => early.typeInto(renderer), 0)
// After the first frame, or a second when the renderer stays busy, so the network never holds up the start.
void Promise.race([renderer.idle(), Bun.sleep(1000)]).then(() => {
  startModUpdates(values["no-mods"])
  if (values.replay === undefined) startUpdater(() => settings.updates ?? defaultChannel())
})
