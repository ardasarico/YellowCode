import { reportResume, takesResume } from "./program-resume.ts"
import { appVersion } from "./build-info.ts"
import { addDefaultParsers, CliRenderEvents, createCliRenderer, destroyTreeSitterClient } from "@opentui/core"
import { render } from "@opentui/solid"
import { constants } from "node:os"
import { basename } from "node:path"
import { createEffect, createMemo, createRoot, createSignal, on, Show, untrack } from "solid-js"
import {
  SignInNeeded,
  type Agent,
  type AgentKind,
  type ClientTool,
  type Detection,
  type McpLaunch,
  type RestartOptions,
  type StartOptions,
} from "./agent/agent.ts"
import type { AskReply } from "./agent/ask.ts"
import type { Capabilities } from "./agent/capabilities.ts"
import type { AgentEvent } from "./agent/events.ts"
import type { AgentKindId, EffortId, ModeId, ModelRef, Outcome } from "./agent/ids.ts"
import type { EffortRow, ModeKind, ModelGroup, ModelRow, ModeRow } from "./agent/lists.ts"
import { createRegistry, type SessionKind } from "./agent/registry.ts"
import type { SessionEntry, SessionRef } from "./agent/sessions.ts"
import { acpKind } from "./agents/acp/agent.ts"
import { startModes } from "./agents/acp/options.ts"
import type { Profile as AcpProfile } from "./agents/acp/profile.ts"
import { COPILOT } from "./agents/acp/profiles/copilot.ts"
import { GROK } from "./agents/acp/profiles/grok.ts"
import { acpProvider } from "./agents/acp/provider.ts"
import { claudeKind, showPrompt } from "./agents/claude/agent.ts"
import { CLAUDE, CLAUDE_NAME } from "./agents/claude/caps.ts"
import { CLAUDE_MODES } from "./agents/claude/lists.ts"
import { mcpRows } from "./agents/claude/mcp-rows.ts"
import { stopOneShots } from "./agents/claude/one-shot.ts"
import { liveProvider, replayProvider, savedProvider } from "./agents/claude/provider.ts"
import { codexKind } from "./agents/codex/agent.ts"
import { Crashed } from "./agents/codex/transport.ts"
import { modeRows } from "./agents/codex/modes.ts"
import { CODEX, CODEX_NAME } from "./agents/codex/caps.ts"
import { opencodeKind } from "./agents/opencode/agent.ts"
import { OPENCODE, OPENCODE_NAME } from "./agents/opencode/caps.ts"
import { BUILD } from "./agents/opencode/modes.ts"
import { listedProvider, opencodeProvider } from "./agents/opencode/provider.ts"
import { NO_APPROVALS, piKind } from "./agents/pi/agent.ts"
import { PI, PI_NAME } from "./agents/pi/caps.ts"
import { piProvider } from "./agents/pi/provider.ts"
import { gitRead, gitSync } from "./git.ts"
import type { Draft } from "./input/draft.ts"
import { forgetFiles } from "./input/files.ts"
import { type Live, type Runner, sameSession, type View } from "./live/live.ts"
import { createLimitWait } from "./live/limit-wait.ts"
import { createRelay } from "./live/relay.ts"
import { keptAcross, modeNow } from "./live/keep.ts"
import { createSends } from "./live/send.ts"
import { createStartAsks } from "./live/start-asks.ts"
import { createSwitch, type Knob } from "./live/switch.ts"
import { modelNamed, questionOpen, sessionNamed, startFirst } from "./live/first.ts"
import { log } from "./log/log.ts"
import { readCatalog, saveListed, saveWindow } from "./models/catalog.ts"
import { moveAsk, moveOf, movedNote } from "./models/move.ts"
import {
  askKey,
  createSharedMcp,
  type Handover,
  handover,
  toAsk,
  trustAsk,
  trustOf,
  withoutServers,
} from "./mcp/handover.ts"
import type { McpFile } from "./mcp/servers.ts"
import { loadShared, recordTrust, type SharedList } from "./mcp/trust.ts"
import { buildHandoff, COPIED, handoffBudget } from "./session/handoff.ts"
import { ensureCatalog } from "./models/refresh.ts"
import { type Launcher, modelText, nameOf } from "./subagents/children.ts"
import { loadDefinitions } from "./subagents/definitions.ts"
import { agentClientTools, createSubagents, rowOf, type Subagents } from "./subagents/tool.ts"
import type { ChildActions, ChildView } from "./ui/agents/tree.ts"
import { tildePath } from "./rewind/common.ts"
import { follow } from "./session/follow.ts"
import { createSession, loadHistory, type SessionStore } from "./session/session.ts"
import { pickerModel } from "./ui/model-picker.tsx"
import type { PickerModel } from "./models/picker.ts"
import {
  controlProblem,
  firstReplaced,
  firstWarning,
  initSettings,
  keepLastModel,
  modelChoices,
  pickedMode,
  refreshSettings,
  setControlProblem,
  setKnobs,
  setSessionSettings,
  settings,
} from "./session/settings.ts"
import {
  keepMode as keepModeHere,
  keepUsed,
  lastOpened,
  lastUsed,
  startEffortOf,
  startModeOf,
} from "./session/project-last.ts"
import { fallbackAgents, loadSettings, pickAgent } from "./session/settings-file.ts"
import { commandLine } from "./cli/command-line.ts"
import { addedIds, KNOWN_AGENTS, lastProvider } from "./cli/known-agents.ts"
import { NO_PROVIDER, settleProviders } from "./setup/providers.ts"
import { blameMod, mods, modsFor, startModUpdates, startMods } from "./mods/mods.ts"
import { answerImport, claudeMemoryFolder, importAsk, importCount, importOf } from "./memory/import.ts"
import { memoryInstructions } from "./memory/prompt.ts"
import { listMemories, memoryFolder } from "./memory/store.ts"
import { memoryLaunch } from "./memory/server.ts"
import { tidy, TIDY_TIMEOUT_MS, tidyDue, tidyLine } from "./memory/tidy.ts"
import { memoryClientTools } from "./memory/tools.ts"
import { watchMemory } from "./memory/watch.ts"
import { modInstructions } from "./mods/registry.ts"
import { folderTrusted } from "./trust/folder.ts"
import { guardPath, placeLaunch } from "./trust/outside.ts"
import { createFolderQuestion } from "./trust/question.ts"
import { defaultChannel } from "./update/method.ts"
import { startUpdater } from "./update/updater.ts"
import {
  hiddenPrompts,
  loadRewindExtras,
  onlyPaths,
  type RewindPreview,
  type RewindRecheck,
  type Rewound,
  rewoundTasks,
} from "./session/rewind.ts"
import type { Ask, Session, SessionEnd, UserMessage } from "./session/types.ts"
import { createCapture } from "./rewind/live-rewind.ts"
import { snapshotsRoot } from "./paths.ts"
import { createBackups } from "./rewind/backups.ts"
import { promptsOf } from "./rewind/prune.ts"
import { pinned, setPinned } from "./session/pins.ts"
import { createSaved } from "./live/saved.ts"
import { listPeers } from "./peers/registry.ts"
import { createChanges } from "./changes/changes.ts"
import { livePreview } from "./rewind/preview.ts"
import { createFileRewind } from "./rewind/rewind-files.ts"
import { loadRecording, RecordingError, recordedInfo } from "./source/recording.ts"
import { parseSpeed } from "./source/replay.ts"
import { readTerminal } from "./theme/palette.ts"
import { setTerminal, startTheme, theme } from "./theme/theme.ts"
import type { ProviderChoice } from "./ui/providers-dialog.tsx"
import { App, type AppProps, type KnobActions, type ModelSource } from "./ui/app.tsx"
import { watchFocus } from "./ui/attention.ts"
import type { Submission } from "./ui/completion.ts"
import { cut, modelName } from "./ui/format.ts"
import type { LimitsSource, SeenLimits } from "./ui/usage/usage-dialog.tsx"
import { oneLine } from "./session/tool-summary.ts"
import { shownText, withoutServerValues } from "./source/safe-text.ts"
import { getParsers } from "./ui/markdown/parsers/parsers.ts"
import { everywhereAsk, everywhereOf, heldOf, peerAsk } from "./peers/ask.ts"
import { mentionNames } from "./input/token.ts"
import { readSubagentMessage, sessionMessage } from "./peers/envelope.ts"
import { startPeers } from "./peers/host.ts"
import { removeAnswerImages } from "./ui/ask/pasted-image.ts"
import { removeViewedImages } from "./ui/dialog/image-view.tsx"
import { forgetRefs } from "./ui/markdown/refs.ts"
import { noteKey } from "./ui/ask/typing.ts"
import { invertQueued } from "./ui/invert.ts"
import { deletedText } from "./ui/rewind/start-ask-dialog.tsx"
import { editorOpen, setEditorHost } from "./input/editor.ts"
import { watchImages } from "./ui/images.ts"
import { TerminalCheck, terminalProblem } from "./ui/terminal-check.tsx"
import { justUpdated, rememberTerminal, terminalKnown } from "./ui/ui-state.ts"
import { builtInSkills } from "./skills/skills.ts"

function fail(message: string): never {
  process.stderr.write(`${message}\n`)
  process.exit(1)
}

// A command that only prints or manages something ends here.
const cli = await commandLine()
const values = cli.args
// The agent starts with the saved settings, so they are read first.
const { settings: stored, problem, backup } = loadSettings()
if (values.replay === undefined) stored.providers = await settleProviders(stored, KNOWN_AGENTS)
if (!process.stdin.isTTY || !process.stdout.isTTY) fail("yellowcode needs a terminal; stdin and stdout must be a TTY")
// OpenTUI drops whatever waits in the terminal when it starts, so keys typed while YellowCode starts are read here
// and typed into the prompt once it shows.
const earlyInput: Buffer[] = []
const keepEarly = (chunk: Buffer) => {
  // Raw mode keeps the terminal from turning Ctrl+C into a signal, so it is sent here, to the starting agents too.
  if (chunk.includes(3)) {
    process.stdin.setRawMode(false)
    process.kill(0, "SIGINT")
    return
  }
  earlyInput.push(chunk)
}
process.stdin.setRawMode(true)
process.stdin.on("data", keepEarly)
process.stdin.resume()
function stopEarly(): void {
  process.stdin.off("data", keepEarly)
  process.stdin.pause()
}
// The printable text of what was typed: control keys and escape sequences (arrows, Enter) are left out.
function typedText(raw: string): string {
  let text = ""
  for (let at = 0; at < raw.length; at++) {
    const code = raw.charCodeAt(at)
    if (code === 27) {
      // ESC [ or ESC O, then up to the sequence's final letter.
      if (raw[at + 1] === "[" || raw[at + 1] === "O") at++
      while (at + 1 < raw.length && !/[@-~]/.test(raw[at + 1] ?? "")) at++
      at++
    } else if (code >= 32 && code !== 127) text += raw[at]
  }
  return text
}
function typeEarly(into: { keyInput: { processPaste(bytes: Uint8Array): void } }): void {
  const text = typedText(Buffer.concat(earlyInput).toString("utf8"))
  earlyInput.length = 0
  if (text) into.keyInput.processPaste(new TextEncoder().encode(text))
}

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
// A start that fails on the first provider opens the next with a session of its own.
let firstSession = createSession({ starting: values.replay === undefined })
initSettings(stored)

// The agent of the session YellowCode runs now; another session replaces it. Never set in a replay.
let live: Live
// For what can be asked before the first session runs.
const liveNow = (): Live | undefined => live
// One for the app's life: each claude fills it from its initialize reply.
const claudeLists = liveProvider((query) => live.agent.files(query))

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
// A model named with --model is for that run: later starts open on it only once the user picked a model in the app.
let flagged = values.model !== null
function keepModel(provider: AgentKindId, model: ModelRef): void {
  if (flagged || model.id === "") return
  keepLastModel(provider, model)
  keepUsed(cwd, provider, { model: { provider: model.provider, id: model.id } })
}
function keepPicked(provider: AgentKindId, model: ModelRef): void {
  flagged = false
  keepModel(provider, model)
}
// The model a session was started on, for an agent that does not tell its own.
const startedOn = new WeakMap<Live, ModelRef>()
// What was picked in a session, for one that takes its place before the first message.
type Picks = Partial<Pick<StartOptions, "model" | "mode" | "effort" | "extraEffort">>
const picks = new WeakMap<Live, Picks>()
// The mode asked for in a session that it has not said it runs yet.
const askedModes = new WeakMap<Live, ModeId>()
function pickOn(target: Live, picked: Picks, set: (agent: Agent) => Promise<Outcome>): Promise<Outcome> {
  const before = picks.get(target)
  const now = { ...before, ...picked }
  picks.set(target, now)
  return set(target.agent).then((done) => {
    if (!done.ok && picks.get(target) === now) picks.set(target, { ...before })
    return done
  })
}
// A session that is starting gets it too: it would be lost with the one on the screen.
function pick(knob: Knob, picked: Picks, set: (agent: Agent) => Promise<Outcome>): Promise<Outcome> {
  switcher.picked(knob, (next) => pickOn(next, picked, set))
  return pickOn(live, picked, set)
}
const knobs: KnobActions = {
  setMode: (mode) => {
    const target = live
    if (mode !== target.store.state.permissionMode || askedModes.has(target)) askedModes.set(target, mode)
    return pick("mode", { mode }, (agent) => agent.setMode(mode)).then((done) => {
      if (!done.ok && askedModes.get(target) === mode) askedModes.delete(target)
      return done
    })
  },
  setModel: (model) => {
    const { id } = live.runner.kind
    return pick("model", { model }, (agent) => agent.setModel(model)).then((done) => {
      if (done.ok) keepPicked(id, model)
      return done
    })
  },
  setEffort: (effort) => {
    const { id } = live.runner.kind
    return pick("effort", { effort }, (agent) => agent.setEffort(effort)).then((done) => {
      if (done.ok && effort !== null) keepUsed(cwd, id, { effort })
      return done
    })
  },
  setExtraEffort: (ultracode) =>
    pick("extraEffort", { extraEffort: ultracode }, (agent) => agent.setExtraEffort(ultracode)),
  setThinking: (shown) => live.agent.setThinking(shown),
}
const infoReads: Pick<Agent, "context" | "usage" | "settings"> = {
  context: () => live.agent.context(),
  usage: () => live.agent.usage(),
  settings: {
    rows: () => live.agent.settings.rows(),
    write: (id, value) => live.agent.settings.write(id, value),
  },
}
const claude = claudeKind(
  {
    provider: claudeLists,
    // A file outside the project is read before an allowed call may change it.
    beforeAllow: (ask: Ask) => capture?.asked(ask.toolUseId, ask.writes),
  },
  values.sessions ?? null,
)
const claudeRunner: Runner = {
  kind: claude,
  provider: claudeLists,
  start: (options, store) =>
    claude.start(options, store).then((agent) => ({ agent, hooks: agent, goBack: () => agent.goBack(restartOptions) })),
  show: showPrompt,
  takesShells: true,
  takesCommands: true,
  clears: true,
}
const opencode = opencodeKind()
const opencodeRunner: Runner = {
  kind: opencode,
  // The lists of the session on screen, which is opencode's while this runner's provider is in use.
  provider: opencodeProvider(
    () => chat().session,
    (query) => live.agent.files(query),
  ),
  start: (options, store) =>
    opencode.start(options).then((agent) => {
      // opencode tells its lists, the model the session runs and its saved rules once asked.
      for (const list of ["models", "rules", "commands", "skills", "mcp"] as const) agent.refresh(list)
      startModel(agent, store, options.model)
      startEffort(agent, options.effort)
      return {
        agent,
        hooks: {},
        // The cut goes in at the oldest prompt the store hides.
        goBack: () => agent.goBack(hiddenPrompts(store.state).at(-1) ?? null),
      }
    }),
  takesShells: false,
  takesCommands: false,
  clears: false,
}
const codex = codexKind()
const codexRunner: Runner = {
  kind: codex,
  provider: listedProvider(
    () => chat().session,
    (query) => live.agent.files(query),
  ),
  start: (options, store) =>
    codex.start(options).then((agent) => {
      // Codex tells its lists once asked; the skills come with the commands.
      for (const list of ["modes", "models", "commands", "mcp"] as const) agent.refresh(list)
      startEffort(agent, options.effort)
      // The cut goes in at the oldest prompt the store hides.
      return { agent, hooks: {}, goBack: () => agent.goBack(hiddenPrompts(store.state).at(-1) ?? null) }
    }),
  takesShells: false,
  takesCommands: false,
  clears: false,
}
const pi = piKind()
const piRunner: Runner = {
  kind: pi,
  provider: piProvider(
    () => chat().session,
    (query) => live.agent.files(query),
  ),
  start: (options, store) =>
    pi.start(options).then((agent) => {
      for (const list of ["commands", "models"] as const) agent.refresh(list)
      startModel(agent, store, options.model)
      startEffort(agent, options.effort)
      if (firstWarning(PI))
        tellOnce(store, {
          type: "notice",
          level: "warning",
          text: "Pi runs every tool without asking first, file edits and shell commands included.",
          at: Date.now(),
        })
      // The cut goes in before the oldest prompt the store hides.
      const goBack = () =>
        agent.goBack(
          hiddenPrompts(store.state)
            .toReversed()
            .filter((id) => id !== undefined),
        )
      return { agent, hooks: {}, goBack }
    }),
  takesShells: false,
  takesCommands: false,
  clears: false,
}
// The agents that speak ACP. They tell their lists, their model and their mode by themselves.
function acpRunner(profile: AcpProfile): Runner {
  const kind = acpKind(profile)
  return {
    kind,
    provider: acpProvider(
      () => chat().session,
      (query) => live.agent.files(query),
    ),
    start: async (options, store) => {
      const copied = (window: number) => buildHandoff(store.state, window, cwd, COPIED)
      const agent = await kind.start({ ...options, copy: copied, askFolder: () => folderQuestion.wait() })
      return { agent, hooks: {}, goBack: () => agent.goBack(copied) }
    },
    refusal: () => {
      const gate = profile.gate(cwd)
      return gate?.trust === "refused" ? gate.refusal : null
    },
    takesShells: false,
    takesCommands: false,
    clears: false,
  }
}
const ACP_PROFILES = [COPILOT, GROK]
const acpRunners = ACP_PROFILES.map(acpRunner)

// For an agent that takes no model at start: the switch right after. One it does not take is told in the chat, as the
// next message runs on the agent's own.
function startModel(agent: Agent, store: SessionStore, model: ModelRef | null): void {
  if (model === null) return
  void agent.setModel(model).then((done) => {
    if (done.ok) return
    log.warn(`${agent.kind} did not take the last model`, done.problem)
    tellOnce(store, {
      type: "notice",
      level: "warning",
      text: `${done.problem}, so this session runs its default model`,
      at: Date.now(),
    })
  })
}

// The same for the effort, after the model.
function startEffort(agent: Agent, effort: EffortId | null): void {
  if (effort === null) return
  void agent.setEffort(effort).then((done) => {
    if (!done.ok) log.warn(`${agent.kind} did not take the picked effort`, done.problem)
  })
}

// Notices no later session tells again; one that takes this one's place before the first message shows them too.
const toldOnce = new WeakMap<SessionStore, AgentEvent[]>()
function tellOnce(store: SessionStore, notice: AgentEvent): void {
  toldOnce.set(store, [...(toldOnce.get(store) ?? []), notice])
  store.event(notice)
}

// The agents YellowCode can run, Claude first.
const runners: Runner[] = [claudeRunner, opencodeRunner, codexRunner, piRunner, ...acpRunners]

// For an agent that takes no model at start, in a subagent: the first prompt waits for the switch.
async function withModel(starting: Promise<Agent>, model: ModelRef | null): Promise<Agent> {
  const agent = await starting
  if (model === null) return agent
  const done = await agent.setModel(model)
  if (done.ok) return agent
  await agent.close()
  throw new Error(done.problem)
}

// How a subagent runs on each provider. A claude subagent has lists of its own, and no file snapshots.
const launchers: Launcher[] = [
  {
    id: CLAUDE,
    name: CLAUDE_NAME,
    caps: claude.caps,
    show: showPrompt,
    keepsAsks: true,
    async start(options, store) {
      const agent = await claudeKind({ provider: liveProvider(() => Promise.resolve([])) }).start(options, store)
      agent.begin()
      return agent
    },
  },
  {
    id: OPENCODE,
    name: OPENCODE_NAME,
    caps: opencode.caps,
    asking: BUILD,
    start: (options) => withModel(opencode.start(options), options.model),
  },
  { id: CODEX, name: CODEX_NAME, caps: codex.caps, plain: true, start: (options) => codex.start(options) },
  {
    id: PI,
    name: PI_NAME,
    caps: pi.caps,
    plain: true,
    start: (options) => withModel(pi.start(options), options.model),
  },
  ...ACP_PROFILES.map((profile): Launcher => {
    const kind = acpKind(profile)
    return {
      id: kind.id,
      name: kind.name,
      caps: kind.caps,
      // Grok has no switch for its own servers and plugins.
      ...(profile.switches ? { plain: true } : {}),
      start: (options) => kind.start(options),
    }
  }),
]

const runsSubagents = (id: AgentKindId) => launchers.some((launcher) => launcher.id === id)

// The modes a subagent's mode is picked from; empty when not known.
function childModes(id: AgentKindId): Promise<ModeRow[]> {
  if (id === CLAUDE) return Promise.resolve(CLAUDE_MODES)
  if (id === CODEX) return Promise.resolve(modeRows(true, []))
  if (id === PI) return Promise.resolve([NO_APPROVALS])
  if (id === OPENCODE) return opencode.listModes(cwd).catch(() => [])
  const acp = ACP_PROFILES.find((profile) => profile.id === id)
  if (acp) return Promise.resolve(startModes(acp))
  return Promise.resolve([])
}

const listing: Pick<AgentKind, "id" | "detect" | "listModels">[] = [
  claude,
  opencode,
  codex,
  pi,
  ...acpRunners.map(({ kind }) => kind),
]
// null: the provider has no catalog entry.
const listedRows = (id: AgentKindId): ModelRow[] | null =>
  readCatalog().providers[id]?.groups.flatMap((group) => group.models) ?? null
const catalogOf = (id: AgentKindId): ModelRow[] => listedRows(id) ?? []

// Once per provider in this process, on first need: its models are listed when missing or listed by another version.
const ensured = new Map<AgentKindId, Promise<boolean>>()
function ensureListed(id: AgentKindId): Promise<boolean> {
  const kind = listing.find((one) => one.id === id)
  if (!kind) return Promise.resolve(false)
  let check = ensured.get(id)
  if (!check) {
    check = ensureCatalog(kind, cwd)
    ensured.set(id, check)
    void check.then((done) => {
      if (!done) ensured.delete(id)
    })
  }
  return check
}

async function catalogRows(id: AgentKindId): Promise<ModelRow[]> {
  await ensureListed(id)
  return catalogOf(id)
}

const addedProviders = () =>
  addedIds(settings).flatMap((id) => KNOWN_AGENTS.filter((known) => known.id === id).map(({ name }) => ({ id, name })))
const installed = createRegistry(runners.map((runner) => runner.kind))

function runnerOf(ref: SessionRef): Runner {
  const runner = runners.find((candidate) => candidate.kind.id === ref.agent)
  if (!runner) throw new Error(`no installed agent ${ref.agent}`)
  return runner
}

// One that cannot tell counts as not installed.
const detect = (kind: Runner["kind"]): Promise<Detection> =>
  kind.detect().catch((error: unknown) => {
    log.warn(`${kind.id} detection failed`, String(error))
    return { installed: false }
  })

// The limits each provider last told in this run; nothing of them is kept for the next one.
const seenLimits = new Map<AgentKindId, SeenLimits>()
const limitsSource: LimitsSource = {
  providers() {
    const { id, name } = live.runner.kind
    return [{ id, name }, ...addedProviders().filter((one) => one.id !== id)]
  },
  reads(id) {
    const kind = runnerById(id)?.kind
    if (kind?.limits) return "now"
    return kind?.caps.limits ? "session" : "never"
  },
  seen: (id) => seenLimits.get(id) ?? null,
  async read(id) {
    const limits = await runnerById(id)?.kind.limits?.(cwd)
    if (!limits) throw new Error("it has none to tell")
    const seen = { limits, at: Date.now() }
    seenLimits.set(id, seen)
    return seen
  },
}

const runnerById = (id: AgentKindId | undefined) => runners.find((runner) => runner.kind.id === id)

// The provider of the last used model when it runs here, with that model, else the first added one that does, with a
// notice saying why the last one did not open. The last added one is started unchecked and says itself why it cannot.
async function pickFirst(): Promise<{ runner: Runner; model: ModelRef | null; notice: string | null; none: boolean }> {
  const named = firstAsked.provider === undefined ? undefined : runnerById(firstAsked.provider)
  if (named) {
    const detection = await detect(named.kind)
    if (!detection.installed) fail(`${named.kind.name} is not installed`)
    if (detection.blocked !== null) fail(`${named.kind.name} ${detection.version} ${detection.blocked}`)
    return { runner: named, model: firstAsked.model, notice: null, none: false }
  }
  const found = new Map<AgentKindId, Detection>()
  const saved = lastProvider(stored)
  const first = await pickAgent(saved, addedIds(stored), async (id) => {
    const detection = await detect((runnerById(id) ?? claudeRunner).kind)
    found.set(id, detection)
    return detection.installed && detection.blocked === null
  })
  const runner = runnerById(first) ?? claudeRunner
  const model = saved === runner.kind.id ? (lastOpened(cwd, stored)?.ref ?? null) : null
  // With nothing saved, the first added provider is the one meant to open.
  const meant = saved ?? addedIds(stored)[0]
  const why = meant !== undefined && meant !== runner.kind.id ? found.get(meant) : undefined
  const blocked = why?.installed && why.blocked !== null ? `${why.version} ${why.blocked}` : null
  const reason = why === undefined ? null : why.installed ? blocked : "is not installed"
  const name = runnerById(meant)?.kind.name
  // The last added provider starts unchecked, so with every one missing it is the one that fails.
  const none = [...found.values()].every((detection) => !detection.installed) && !found.has(runner.kind.id)
  const notice = name && reason !== null ? `${name} ${reason} · opened ${runner.kind.name}` : null
  return { runner, model, notice, none }
}

// --continue and --resume <id> name a session, --model a model. Both are found before anything starts, so a wrong one
// ends here.
async function askedStart() {
  // --resume without an id names no session: the list opens once the app runs.
  const wanted = values.resume?.id ?? null
  const session = values.continue || wanted !== null ? await sessionAsked(wanted) : null
  const model = values.model === null ? null : await modelAsked(values.model)
  if (session && model && model.provider !== session.ref.agent) {
    const name = (id: AgentKindId) => runnerById(id)?.kind.name ?? id
    fail(`${values.model} is a model of ${name(model.provider)}, and the session is ${name(session.ref.agent)}'s`)
  }
  return { open: session, model: model?.ref ?? null, provider: session?.ref.agent ?? model?.provider }
}

async function sessionAsked(id: string | null): Promise<SessionEntry> {
  const usable = await Promise.all(
    runners.map(async ({ kind }) => {
      const found = await detect(kind)
      return found.installed && found.blocked === null ? [kind] : []
    }),
  )
  // Longer than /resume waits, as a list left out here would open another session.
  const entries = await createRegistry(usable.flat(), 20_000).sessions(cwd)
  const found = sessionNamed(entries, id)
  return "problem" in found ? fail(found.problem) : found
}

async function modelAsked(name: string): Promise<PickerModel> {
  const providers = addedProviders()
  const slow = setTimeout(() => process.stderr.write("Reading the providers' model lists…\n"), 1000)
  await Promise.all(providers.map(({ id }) => ensureListed(id)))
  clearTimeout(slow)
  const groups = providers.map((provider) => {
    const rows = catalogOf(provider.id)
    const models = modelChoices(rows).map((one) => pickerModel(provider.id, one.id, one.ref, rows))
    return { provider: provider.id, name: provider.name, models }
  })
  const found = modelNamed(groups, name, lastProvider(stored))
  return "problem" in found ? fail(found.problem) : found
}

const firstAsked = values.replay === undefined ? await askedStart() : { open: null, model: null, provider: undefined }

// A replay is a Claude recording.
const picked =
  values.replay === undefined ? await pickFirst() : { runner: claudeRunner, model: null, notice: null, none: false }
let pickedNotice = picked.notice
// What tellPicked showed last.
let startNotice: { text: string } | null = null
// The provider that opens, once a failed start fell back to another.
let firstRunner = picked.runner
// Nothing here runs while a mod's code does not come back, so Ctrl+C reaches the process as a signal until they are loaded.
process.stdin.setRawMode(false)
await startMods(values["no-mods"], {
  id: firstRunner.kind.id,
  name: firstRunner.kind.name,
  caps: firstRunner.kind.caps,
})
process.stdin.setRawMode(true)

// The shared MCP list of the folder, as a session of `runner` gets it now.
function sharedFor(runner: Runner, shared = loadShared(cwd)): Handover {
  const given = handover(shared, settings.ownMcpServers !== "off")
  for (const found of [...shared.global.problems, ...(shared.project?.problems ?? [])]) log.warn(found)
  return runner.kind.caps.mcpServers === "none" ? withoutServers(given) : given
}

// The mods' servers go to an agent that takes them only at its start; Claude takes them on its own path
// (syncModServers).
const modLaunches = (runner: Runner) =>
  runner.kind.caps.mcpServers === "start" ? mods.launches().map((server) => placeLaunch(server, cwd)) : []

// The providers whose old version was told of in this run.
const versionWarned = new Set<AgentKindId>()
async function warnOfVersion({ kind }: Runner, store: SessionStore): Promise<void> {
  if (versionWarned.has(kind.id)) return
  const found = await detect(kind)
  if (!found.installed || !found.warning || versionWarned.has(kind.id)) return
  versionWarned.add(kind.id)
  tellOnce(store, { type: "notice", level: "warning", text: found.warning, at: Date.now() })
}

// The levels of the model a session starts on, or of any while that is the provider's own; null when not known.
function effortsFor(id: AgentKindId, model: ModelRef | null): EffortRow[] | null {
  const rows = (listedRows(id) ?? []).filter(
    ({ ref, resolves }) => model === null || (ref.provider === model.provider && [ref.id, resolves].includes(model.id)),
  )
  return rows.length > 0 ? rows.flatMap((row) => row.efforts) : null
}

// Every session the user sees starts here: the first one, and the one of each switch. Something that must hold a start
// goes here; what the user sends during a switch waits as long.
async function startLive(runner: Runner, options: StartOptions, store: SessionStore): Promise<Live> {
  const trusted = folderTrusted(cwd)
  guardPath(cwd)
  const shared = loadShared(cwd)
  const mcp = createSharedMcp(sharedFor(runner, shared))
  const { agent, hooks, goBack } = await runner.start(
    {
      ...options,
      effort: startEffortOf({ effort: options.effort ?? undefined }, effortsFor(runner.kind.id, options.model)),
      mcpServers: [...options.mcpServers, ...mcp.handover.launches],
      ownMcp: mcp.handover.own,
      ownPlugins: settings.providerPlugins === "on",
      mcpHeld: mcp.hold,
      mcpOff: mcp.off,
      mcpReplaced: (name, different) => {
        mcp.replace(name)
        if (different === true && firstReplaced(runner.kind.id, name)) {
          const shown = shownText(name)
          const text = `${shown} here is the shared one · ${runner.kind.name}'s own ${shown} is a different server and is off`
          tellOnce(store, { type: "notice", level: "info", text, at: Date.now() })
        }
      },
    },
    store,
  )
  void follow(agent.events, store, runner.kind.name)
  void warnOfVersion(runner, store)
  const { own } = mcp.handover
  if (runner === claudeRunner && own.on && own.unsure)
    store.event({ type: "notice", level: "warning", text: own.unsure, at: Date.now() })
  const started: Live = {
    runner,
    agent,
    store,
    hooks,
    goBack,
    startMode: options.defaultMode,
    subagents: subagentsOf(runner, store, () => started),
    mcp,
  }
  if (options.model) startedOn.set(started, options.model)
  if (!folderQuestion.offer(store, trusted)) offerOthers(store, shared)
  return started
}

// Whether the user sent the session something; what waits for the next one is not its own.
const hasMessage = (state: Session) =>
  state.items.some((id) => {
    const item = state.byId[id]
    return item?.kind === "user" && !item.held
  })

// Whether the questions after the folder's have been asked.
const [allAsked, setAllAsked] = createSignal(false)

// What a start asks once the folder has its answer.
function offerOthers(store: SessionStore, shared = loadShared(cwd)): void {
  startAsks.offer(() => {
    offerTrust(store, shared)
    offerImport(store)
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

// A new session of the same agent with what was picked in this one, for one without a message yet.
async function startAgain(waits: string): Promise<boolean> {
  const old = live
  const carried = sends.carriedBy(old.store)
  const { model, ...others } = picks.get(old) ?? {}
  const started = await switcher.startNew(old.runner, {
    waits,
    model: model ?? old.store.state.model ?? startedOn.get(old) ?? null,
    picked: others,
    ready: (next) => {
      const now = picks.get(old)
      if (now) picks.set(next, now)
      if (carried) sends.carry({ store: next.store, handoff: carried })
      for (const notice of toldOnce.get(old.store) ?? []) tellOnce(next.store, notice)
    },
  })
  // The new App shows only problems told since it came.
  if (started && startNotice !== null && controlProblem() === startNotice) tellPicked()
  return started
}

// The stores whose question about Claude Code's memory is still open, by ask.
const importWaiting = new Map<string, SessionStore>()
let importOffered = false

function offerImport(store: SessionStore): void {
  // One still open in the session this one replaces is asked again here.
  if ((importOffered && importWaiting.size === 0) || !ownMemory()) return
  const count = importCount(memoryDir, claudeMemoryFolder(cwd))
  if (count === 0) return
  importOffered = true
  const ask = importAsk(crypto.randomUUID(), count)
  importWaiting.set(ask.id, store)
  store.event({ type: "ask.open", ask, at: Date.now() })
}

// Esc leaves it unanswered. A session without a message yet starts again, so its list holds what came in.
function settleImport(ask: { requestId: string }, reply: AskReply): void {
  const store = importWaiting.get(ask.requestId)
  importWaiting.clear()
  const yes = reply.type === "option" && reply.option === "yes"
  const no = reply.type === "option" && reply.option === "no"
  store?.event({
    type: "ask.close",
    id: ask.requestId,
    outcome: yes
      ? { status: "allowed" }
      : no
        ? { status: "denied", said: "", why: "declined", note: "" }
        : { status: "cancelled" },
    at: Date.now(),
  })
  if (!store || (!yes && !no)) return
  const copied = answerImport(memoryDir, claudeMemoryFolder(cwd), yes)
  if (!yes || mode.kind !== "live") return
  const fresh = !hasMessage(live.store.state)
  const said = `Brought in ${copied} ${copied === 1 ? "memory" : "memories"} from Claude Code`
  const tell = (text: string) => live.store.event({ type: "notice", level: "info", text, brief: text, at: Date.now() })
  if (copied === 0 || !fresh) return tell(copied > 0 ? `${said}; the next session has them in its list` : said)
  void startAgain("bring in Claude Code's memory").then((started) =>
    tell(started ? said : `${said}; the next session has them in its list`),
  )
}

// The project files asked about in this run, by fingerprint, and the asks still open.
const trustAsked = new Set<string>()
const trustWaiting = new Map<string, { file: McpFile; store: SessionStore }>()

function offerTrust(store: SessionStore, shared: SharedList): void {
  // One still open in the session this one replaces is asked again here.
  for (const { file } of trustWaiting.values()) trustAsked.delete(askKey(file))
  const file = toAsk(shared, trustAsked)
  if (!file) return
  trustAsked.add(askKey(file))
  const ask = trustAsk(crypto.randomUUID(), file)
  trustWaiting.set(ask.id, { file, store })
  store.event({ type: "ask.open", ask, at: Date.now() })
}

// Esc leaves the file unanswered. A yes reaches the session that runs now: at once where its agent takes servers
// mid-session, else with a new session while this one has no message yet.
function answerTrust(ask: { requestId: string }, reply: AskReply): void {
  const waiting = trustWaiting.get(ask.requestId)
  trustWaiting.clear()
  const yes = reply.type === "option" && reply.option === "yes"
  const no = reply.type === "option" && reply.option === "no"
  waiting?.store.event({
    type: "ask.close",
    id: ask.requestId,
    outcome: yes
      ? { status: "allowed" }
      : no
        ? { status: "denied", said: "", why: "declined", note: "" }
        : { status: "cancelled" },
    at: Date.now(),
  })
  if (!waiting || (!yes && !no)) return
  recordTrust(waiting.file, yes)
  if (mode.kind !== "live") return
  const target = live
  const next = sharedFor(target.runner)
  const cap = target.runner.kind.caps.mcpServers
  if (!yes || cap === "none") return target.mcp.set(next)
  if (cap === "live") {
    target.mcp.set(next)
    void target.agent.setMcpServers(next.launches).then((done) => {
      if (!done.ok) log.warn(`${target.runner.kind.id} did not take the shared MCP servers`, done.problem)
    })
    return
  }
  const { state } = target.store
  if (hasMessage(state)) {
    target.mcp.later()
    target.store.event({
      type: "notice",
      level: "info",
      text: "The project's MCP servers start with the next session",
      at: Date.now(),
    })
    return
  }
  void startAgain("use the project's MCP servers")
}

// The children of the session that runs now, for the agent panel.
const [shownChildren, setShownChildren] = createSignal<ChildView[]>([])

function showChildren(subagents: Subagents): void {
  setShownChildren(
    subagents.list().flatMap(({ state, ...child }) =>
      state === "closed"
        ? []
        : [
            {
              id: child.id,
              name: nameOf({ ...child, state }),
              provider: launchers.find((one) => one.id === child.provider)?.name ?? child.provider,
              providerId: child.provider,
              model: modelText(child.model),
              state,
              startedAt: child.startedAt,
              endedAt: child.endedAt,
              problem: child.problem,
              store: child.store,
            },
          ],
    ),
  )
}

const childActions: ChildActions = {
  list: shownChildren,
  send: (id, text) =>
    switcher.active() ? { ok: false, problem: "another session is starting" } : live.subagents.send(id, text),
  stop: (id) => live.subagents.stop(id),
  close: (id) => live.subagents.close(id),
}

const definitions = () =>
  loadDefinitions(
    cwd,
    (provider, model) =>
      addedIds(settings).includes(provider) &&
      runsSubagents(provider) &&
      rowOf(catalogOf(provider), model) !== undefined,
  )

function subagentsOf(runner: Runner, store: SessionStore, owner: () => Live): Subagents {
  const made: Subagents = createSubagents({
    cwd,
    relay: relayCall,
    skills: builtInSkills(),
    parent: store,
    providers: () => addedProviders().filter(({ id }) => runsSubagents(id)),
    launcher: (id) => launchers.find((one) => one.id === id) ?? null,
    modes: childModes,
    parentMode: (): ModeKind => {
      const rows = store.state.modes ?? runner.provider.modes()
      return rows.find((row) => row.id === store.state.permissionMode && row.group === null)?.kind ?? "other"
    },
    models: catalogRows,
    listed: (id) => listedRows(id) !== null,
    definitions,
    mcp: () => ({
      mcpServers: owner().mcp.handover.launches,
      ownMcp: owner().mcp.handover.own,
      ownMemory: settings.memory === "provider",
    }),
    // Of the user's newest message alone: a name from an earlier one is no yes for this run.
    mentioned: () => {
      const newest = store.state.items
        .map((id) => store.state.byId[id])
        .findLast(
          (item): item is UserMessage =>
            item?.kind === "user" &&
            item.queue === null &&
            !item.held &&
            !item.from &&
            !item.to &&
            !readSubagentMessage(item.text),
        )
      return newest ? mentionNames(newest.text) : []
    },
    plugins: () => settings.providerPlugins === "on",
    limit: () => settings.maxSubagents,
    // The prompt of the turn the agent is on.
    turn: () =>
      store.state.items.findLast((id) => {
        const item = store.state.byId[id]
        return item?.kind === "user" && item.queue === null && !item.held
      }),
    // A result waits for the turn that runs, where the agent can queue it, and for the user while the chat is rewound.
    // One that cannot go out stays in the chat.
    tell: (text, about) => {
      if (live !== owner()) return
      const lost = () => {
        const message = readSubagentMessage(text)
        store.event({
          type: "notice",
          level: "warning",
          text: `${message?.name ?? "A subagent"}'s message did not reach the agent:\n${message?.text ?? text}`,
          at: Date.now(),
        })
      }
      if (!sends.post({ text, images: [], to: null }, lost, about, live)) lost()
    },
    close: switcher.stop,
    onChange: () => {
      if (live === owner() && owner().subagents === made) showChildren(made)
    },
  })
  return made
}

// An agent starts with the thinking display and mode saved by now, in any window. A new session has the effort the
// project was last used with, and the agent's own model unless the caller names one.
function startOptions(runner: Runner, resume: StartOptions["resume"]): StartOptions {
  refreshSettings()
  // --model for the session of --continue or --resume, the first time it opens.
  const model = resume && firstAsked.open && sameSession(resume.ref, firstAsked.open.ref) ? firstAsked.model : null
  if (model !== null) firstAsked.model = null
  const last = lastUsed(cwd, runner.kind.id)
  return {
    cwd,
    resume,
    mode: null,
    defaultMode: startModeOf(settings, runner.kind.id, last),
    model,
    effort: resume ? null : (last.effort ?? null),
    extraEffort: false,
    ephemeral: false,
    plain: false,
    thinking: settings.thinking !== "hidden",
    instructions: [...modInstructions(), ...memoryNotes(runner)],
    skills: builtInSkills(),
    clientTools: clientTools(),
    mcpServers: [...modLaunches(runner), ...memoryLaunches(runner)],
    ownMemory: settings.memory === "provider",
    relay: relayCall,
    followUp: (text, ask) => {
      const lost = () =>
        live.store.event({
          type: "notice",
          level: "warning",
          text: `This did not reach the agent:\n${text}`,
          at: Date.now(),
        })
      const about = ask === undefined ? undefined : `ask-${ask}`
      if (!sends.post({ text, images: [], to: null }, lost, about, live)) lost()
    },
  }
}

const relayCall = createRelay({ running: liveNow, others: () => peers })

// The project's memory, the same folder for every worktree of the repository.
const memoryDir = memoryFolder(cwd)
const memoryNotice = (text: string) => live.store.event({ type: "notice", level: "info", text, at: Date.now() })
let memoryTidying: Promise<string> | null = null

// One tidy-up at a time, by the model of the session that runs now; the chat gets the line that says how it went.
function tidyMemory(): Promise<string> {
  memoryTidying ??= tidy(memoryDir, (prompt) => {
    const ask = live.runner.kind.oneShot
    const options = { model: live.store.state.model, timeoutMs: TIDY_TIMEOUT_MS }
    return ask ? ask(prompt, cwd, options) : Promise.resolve(null)
  })
    .then(tidyLine)
    .finally(() => (memoryTidying = null))
  return memoryTidying.then((line) => {
    memoryNotice(line)
    return line
  })
}

// A save that brings the memory near its limit starts a tidy-up.
function tellMemory(text: string): void {
  memoryNotice(text)
  if (memoryTidying === null && live.runner.kind.oneShot && tidyDue(memoryDir)) void tidyMemory()
}
const memoryTools = memoryClientTools(memoryDir, tellMemory)
const ownMemory = () => settings.memory === "on" && values.replay === undefined

// An agent that takes no client tools runs the memory's as a server of its own.
const memoryByServer = ({ kind }: Runner) => kind.caps.clientTools === "none" && kind.caps.mcpServers !== "none"
let memoryWatched = false
// Such an agent's calls run outside YellowCode, so the chat hears of them from the folder.
function memoryLaunches(runner: Runner): McpLaunch[] {
  if (!ownMemory() || !memoryByServer(runner)) return []
  const calledHere = () => {
    const now = liveNow()
    return ownMemory() && now !== undefined && memoryByServer(now.runner)
  }
  if (!memoryWatched) watchMemory(memoryDir, calledHere, tellMemory)
  memoryWatched = true
  return [placeLaunch(memoryLaunch(memoryDir), cwd)]
}

// The memory's rules and its list as it is at the start, for an agent the tools reach.
const memoryNotes = (runner: Runner): string[] =>
  ownMemory() && (runner.kind.caps.clientTools !== "none" || memoryByServer(runner))
    ? [memoryInstructions(listMemories(memoryDir))]
    : []

// Each call goes to the session that runs now.
const subagentTools = agentClientTools((name, input) => live.subagents.call(name, input))

// What the agent is given beside its own tools: the mods' tools of the moment, the tools for the other sessions, those
// for subagents and those of the memory. A subagent gets none of them.
function clientTools(): ClientTool[] {
  return [
    ...mods.clientTools(),
    ...(peers?.tools ?? []),
    ...(values.replay === undefined ? subagentTools : []),
    ...(ownMemory() ? memoryTools : []),
  ]
}

// An agent that takes tools mid-session gets the mods' tools of the moment.
function giveTools(target: Live, tools = clientTools()): void {
  if (target.agent.caps.clientTools !== "live") return
  void target.agent.setClientTools(tools).then((done) => {
    if (!done.ok) log.warn(`${target.runner.kind.id} did not take the mods' tools`, done.problem)
  })
}

// A restarted session goes on in the mode it was in, unless the user picked a saved mode since (see modePicked). It
// gets the shared MCP list as it is now.
function restartOptions(): RestartOptions {
  const next = sharedFor(live.runner)
  live.mcp.set(next)
  return {
    mode: modePicked ? live.startMode : null,
    defaultMode: live.startMode,
    thinking: settings.thinking !== "hidden",
    mcpServers: [...modLaunches(live.runner), ...memoryLaunches(live.runner), ...next.launches],
    ownMcp: next.own,
  }
}

// The running provider's models go to the catalog, which /model reads for the other providers. claude names its
// version only with its first turn, so its detection's stands in until then.
async function keepModels(running: Live, groups: ModelGroup[]): Promise<void> {
  const { kind } = running.runner
  const version = running.agent.version || (await detect(kind).then((found) => (found.installed ? found.version : "")))
  if (version === "") return
  try {
    saveListed(kind.id, version, groups)
  } catch (error) {
    log.warn("cannot keep the models list", String(error))
  }
}

function keepWindow(provider: AgentKindId, model: string, window: number): void {
  try {
    saveWindow(provider, model, window)
  } catch (error) {
    log.warn("cannot keep the context window", String(error))
  }
}

// Ends what feeds the chat: the live agent, or the replay.
function closeSource(): void {
  if (mode.kind === "live") {
    void live.subagents.closeAll()
    void switcher.stop(live.agent)
  } else void mode.replay.close()
}

// The App that comes with another session starts with what the prompt of the last one held.
const draft: { current: Draft | undefined } = { current: cli.draft }

const problemOf = (error: unknown) => (error instanceof Error ? error.message : String(error))

// A provider's start error can quote what it was given, such as a shared server's expanded env value. Claude takes
// the mods' servers on its own path, so they are in the list for every provider. `text` may be logged; `detail`, the
// last lines of a process that died, is for the screen only.
function startProblem(_runner: Runner, error: unknown): SessionEnd {
  const servers = [...mods.launches(), ...handover(loadShared(cwd), true).launches]
  const shown = (text: string) => withoutServerValues(text, servers)
  return { text: shown(problemOf(error)), detail: error instanceof Crashed ? error.end.detail.map(shown) : [] }
}

// A provider that fails to start gives way to the next added one that runs here, with a notice saying why.
async function liveMode() {
  // Live shows the model and effort the agent reports, and nothing until it does.
  setKnobs({ model: null, effort: null, ultracode: false })
  const meant = firstRunner
  let error: unknown
  try {
    live = await startLive(meant, { ...startOptions(meant, null), model: picked.model }, firstSession)
    return { kind: "live" as const, first: live }
  } catch (caught) {
    error = caught
  }
  if (picked.none && !(await detect(meant.kind)).installed) return fail(NO_PROVIDER)
  const { name } = meant.kind
  const said = startProblem(meant, error)
  log.warn(`${name} did not start`, said.text)
  const others =
    firstAsked.provider === undefined ? fallbackAgents(lastProvider(stored), addedIds(stored), meant.kind.id) : []
  for (const id of others) {
    const runner = runnerById(id)
    // oxlint-disable-next-line no-await-in-loop
    const detection = runner ? await detect(runner.kind) : null
    if (!runner || !detection?.installed || detection.blocked !== null) continue
    firstRunner = runner
    firstSession = createSession({ starting: true })
    try {
      // oxlint-disable-next-line no-await-in-loop
      await modsFor(runner.kind)
      // oxlint-disable-next-line no-await-in-loop
      live = await startLive(runner, startOptions(runner, null), firstSession)
      const why = error instanceof SignInNeeded ? "is not signed in" : "could not start"
      pickedNotice = `${name} ${why} · opened ${runner.kind.name}`
      if (said.detail.length > 0) {
        const text = `Cannot start ${name}: ${said.text}`
        tellOnce(firstSession, { type: "notice", level: "error", text, detail: said.detail, at: Date.now() })
      }
      return { kind: "live" as const, first: live }
    } catch (next) {
      log.warn(`${runner.kind.name} did not start either`, startProblem(runner, next).text)
    }
  }
  if (error instanceof SignInNeeded)
    return fail(`${name} is not signed in. Run \`${error.command}\`, then start YellowCode again.`)
  return fail([`Cannot start ${name}: ${said.text}`, ...said.detail.map((line) => `  ${line}`)].join("\n"))
}

async function replayMode(file: string) {
  const speed = parseSpeed(values.speed ?? "1")
  if (speed === null) fail(`Invalid speed "${values.speed}"; see yellowcode --help`)
  const recording = await loadRecording(file).catch((error: unknown) => {
    fail(error instanceof RecordingError ? `Cannot load replay: ${error.message}` : String(error))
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

// Live sessions on this machine see this one and can message it; a replay takes no part.
const switcher = createSwitch({
  live: () => live,
  runnerOf,
  start: startLive,
  startOptions,
  startProblem,
  modsFor,
  capture: () => capture,
  settled: () => sends.settled(),
  discard: async (kind, ref) => {
    const elsewhere = listPeers().some(
      ({ pid, agent, session }) => pid !== process.pid && agent === ref.agent && session === ref.id,
    )
    if (!elsewhere) await kind.remove?.run(ref)
  },
  show: showLive,
})
const sends = createSends({
  cwd,
  live: () => live,
  switcher,
  capture: () => capture,
  releaseRewind: () => fileRewind.release(),
  noticeRewind,
  restartOptions,
})
const startAsks = createStartAsks({
  hold: sends.queueRewind,
  settled: (outcome) =>
    noticeRewind(
      outcome.kind === "failed"
        ? `Cannot put the files back: ${outcome.reason}`
        : outcome.kind === "done"
          ? keptNotice(outcome.kept)
          : null,
    ),
  deleted: (result) => setControlProblem({ text: deletedText(result) }),
})

const peers =
  values.replay === undefined
    ? await startPeers(cwd, {
        session: null,
        agent: firstRunner.kind.id,
        title: "",
        model: "",
        status: "idle",
        hidden: false,
      }).catch((error: unknown) => {
        log.warn("cannot open the session inbox", error)
        return null
      })
    : null
const mode = values.replay === undefined ? await liveMode() : await replayMode(values.replay)
// Snapshots of the project around each prompt, for rewinding its files; a replay touches no files.
const capture = mode.kind === "live" ? createCapture(cwd) : null
let unfollow = capture?.follow(firstSession)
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

stopEarly()
const renderer = await createCliRenderer({
  exitOnCtrlC: false,
  consoleMode: "disabled",
  openConsoleOnError: false,
  // A click would otherwise focus the chat's scrollbox and take the keys from the prompt.
  autoFocus: false,
  // OpenTUI sends an image again whenever an image above it scrolls in or out; a file path is cheap to send again.
  kittyImageTransport: "file",
})
// OpenTUI reports a failed frame with console.error, which would print over the screen.
/* oxlint-disable no-console */
console.error = (...parts: unknown[]) => log.error("console", parts.map(String).join(" "))
console.warn = (...parts: unknown[]) => log.warn("console", parts.map(String).join(" "))
/* oxlint-enable no-console */
takesResume(renderer)
watchFocus(renderer)
watchImages(renderer)
setEditorHost(renderer)
const terminalChecked = values["skip-terminal-check"] ? null : terminalProblem(renderer)
renderer.addPostProcessFn(invertQueued)
renderer.keyInput.on("keypress", noteKey)

// The renderer's own handlers and Node's warning printer write to the terminal, so ours replace them.
process.removeAllListeners("uncaughtException")
process.removeAllListeners("unhandledRejection")
process.removeAllListeners("warning")
const NOTICE = "Something went wrong · /report copies details for a bug report"
const reported = new Set<string>()

function reportProblem(error: unknown): void {
  try {
    const message = error instanceof Error ? error.message : String(error)
    if (reported.has(message)) return
    reported.add(message)
    const notice = { text: NOTICE }
    setControlProblem(notice)
    setTimeout(() => {
      if (controlProblem() === notice) setControlProblem(null)
    }, 5000).unref()
  } catch {}
}

process.on("uncaughtException", (error) => {
  if (blameMod(error)) return
  log.error("uncaught exception", error)
  reportProblem(error)
})
process.on("unhandledRejection", (reason) => {
  if (blameMod(reason)) return
  log.error("unhandled rejection", reason)
  reportProblem(reason)
})
process.on("warning", (warning) => log.warn("process warning", warning))

async function applyTerminal(): Promise<void> {
  const look = await readTerminal(renderer)
  // A terminal that answers palette queries supports truecolor in practice, so that stands in until capabilities arrive.
  const rgb = renderer.capabilities?.rgb ?? look.tints !== null
  log.info("terminal", { tints: look.tints !== null, dark: look.dark, rgb })
  setTerminal({ ...look, rgb })
}

await applyTerminal()
startTheme(renderer.nativeScene, settings.theme)
// OpenTUI clears its palette cache before it reports a light/dark switch, so the same read picks up the new colors.
renderer.on(CliRenderEvents.THEME_MODE, () => void applyTerminal())
// A palette changed in the same light or dark mode reports nothing, so it is read again when the user comes back.
renderer.on(CliRenderEvents.FOCUS, () => {
  renderer.clearPaletteCache()
  void applyTerminal()
  void refreshBranch()
})
// OpenTUI catches what a mouse handler or the drawing of a frame throws. One from a mod's own element turns that mod off;
// a frame that fails is not shown, so the mod's element has to go for the next one to be.
renderer.on(CliRenderEvents.HANDLER_ERROR, ({ error, event }: { error: unknown; event: { target?: unknown } }) => {
  if (!blameMod(error, event.target)) log.error("a mouse handler failed", error)
})
renderer.on(CliRenderEvents.RENDER_ERROR, ({ error, renderable }: { error: unknown; renderable?: unknown }) => {
  if (blameMod(error, renderable)) renderer.requestRender()
  else log.error("a frame failed", error)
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
  closeSource()
  stopOneShots()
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
    await Promise.allSettled([renderer.closed, switched, sweeping, shells])
    process.exit(code)
  }
}

// The renderer handles these by tearing itself down without exiting, so they quit the app.
const QUIT_SIGNALS = ["SIGINT", "SIGTERM", "SIGQUIT", "SIGABRT", "SIGPIPE", "SIGBUS"] as const

process.on("exit", () => {
  void sends.stopShells()
  peers?.close()
  closeSource()
  stopOneShots()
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

function start(): void {
  if (mode.kind === "live") live.hooks.begin?.()
  else mode.replay.begin()
}

// A transcript shown read-only (a replay, or --sessions), in place of the main App.
const [view, setView] = createSignal<View | null>(null)
// What the main App shows: the session the agent runs (or the replay's), and, once resumed, its transcript.
const [chat, setChat] = createSignal<{ session: SessionStore; resumed: View | null }>({
  session: firstSession,
  resumed: null,
})
// The kind of the agent that runs now; another agent's session changes it.
const [runningKind, setRunningKind] = createSignal(firstRunner.kind.id)
// A mode picked after the agent last said which one it uses wins at a restart: the agent may never have applied it
// (picked while it was down or restarting, Claude's bypassPermissions without the allow flag).
let modePicked = false
// Told on the home screen until the first message of this run.
let updated = mode.kind === "live" && justUpdated(appVersion)
createRoot(() => {
  createEffect(
    on(
      pickedMode,
      (choice) => {
        if (mode.kind !== "live" || choice?.agent !== live.runner.kind.id) return
        live.startMode = choice.mode
        modePicked = true
      },
      { defer: true },
    ),
  )
  createEffect(
    on(
      () => chat().session.state.permissionMode,
      (now) => {
        if (mode.kind === "live" && askedModes.get(live) === now) askedModes.delete(live)
        modePicked = false
        // Running subagents now wider than the session are stopped.
        if (mode.kind === "live") live.subagents.modeChanged()
      },
      { defer: true },
    ),
  )
  // What a session starts in says nothing about the project; a change during it does.
  createEffect(
    on(
      () => [chat().session, chat().session.state.permissionMode] as const,
      ([session, now], before) => {
        if (mode.kind !== "live" || !now || before?.[0] !== session || !before[1] || before[1] === now) return
        keepModeHere(cwd, live.runner.kind.id, now, session.state.modes ?? live.runner.provider.modes())
      },
    ),
  )
  // What a session tells of its limits stands in for a provider that is not asked, or does not answer.
  createEffect(() => {
    const { fiveHour, week, models } = chat().session.state.usage.limits
    const windows = [
      ...(fiveHour ? [{ minutes: 300, model: null, ...fiveHour }] : []),
      ...(week ? [{ minutes: 10_080, model: null, ...week }] : []),
      ...Object.entries(models).map(([model, { utilization, resetsAt, minutes }]) => ({
        minutes: minutes ?? 10_080,
        model,
        utilization,
        resetsAt,
      })),
    ]
    if (mode.kind === "live" && windows.length > 0)
      seenLimits.set(live.runner.kind.id, { limits: { plan: null, windows }, at: Date.now() })
  })
  createEffect(() => {
    if (hasMessage(chat().session.state)) updated = false
  })
  // A provider counts as used in the project from the first message to it.
  createEffect(() => {
    if (mode.kind !== "live" || flagged || !hasMessage(chat().session.state)) return
    untrack(() => {
      const model = live.store.state.model ?? startedOn.get(live)
      keepUsed(cwd, live.runner.kind.id, model ? { model: { provider: model.provider, id: model.id } } : {})
    })
  })
  // Claude clears itself, and its subagents go with the conversation.
  createEffect(
    on(
      () => [chat().session, chat().session.state.conversation] as const,
      ([session], before) => {
        if (before?.[0] !== session || mode.kind !== "live" || live.store !== session) return
        const target = live
        void target.subagents.closeAll()
        target.subagents = subagentsOf(target.runner, target.store, () => target)
        showChildren(target.subagents)
      },
    ),
  )
  createEffect(() => peers?.update({ hidden: settings.peerVisible === "no" }))
  createEffect(() => {
    if (!peers || mode.kind !== "live") return
    const { state } = chat().session
    peers.update({
      session: state.info?.id ?? (live.agent.session.id || null),
      agent: runningKind(),
      model: state.info?.model ?? "",
      status: state.status === "idle" ? "idle" : "busy",
    })
  })
  // The session the terminal brings back after a restart; one without a message is in no list to resume from.
  const resumable = createMemo(() => {
    const { state } = chat().session
    if (mode.kind !== "live" || !live.agent.caps.restart || !hasMessage(state)) return null
    return state.info?.id || live.agent.session.id || null
  })
  createEffect(() => {
    const id = resumable()
    if (!quitting) reportResume(renderer, id, cwd)
  })
  createEffect(
    on(
      () => claudeLists.models(),
      (models) => {
        if (mode.kind === "live" && live.runner === claudeRunner)
          void keepModels(live, [{ provider: null, applies: "now", models }])
      },
      { defer: true },
    ),
  )
  createEffect(
    on(
      () => chat().session.state.models,
      (groups) => {
        if (groups && mode.kind === "live") void keepModels(live, groups)
      },
    ),
  )
  createEffect(
    on(
      () => chat().session.state.model,
      (model) => {
        if (mode.kind === "live" && model) keepModel(runningKind(), model)
      },
    ),
  )
  // Claude tells no model events; its model is kept when the user picks one, and here when it starts after another
  // provider's.
  createEffect(
    on(
      () => chat().session.state.info?.model,
      (model) => {
        if (mode.kind === "live" && model && runningKind() === CLAUDE && settings.lastModel?.provider !== CLAUDE)
          if (!flagged) keepLastModel(CLAUDE, { provider: null, id: model })
      },
    ),
  )
  createEffect(
    on(
      () => chat().session.state.usage.context.window,
      (window) => {
        if (mode.kind !== "live" || window === null || window <= 0) return
        const { state } = chat().session
        const model = state.model?.id ?? state.info?.model
        if (model) keepWindow(runningKind(), model, window)
      },
      { defer: true },
    ),
  )
  createEffect(
    on(
      () => clientTools(),
      (tools) => {
        if (mode.kind === "live") giveTools(live, tools)
      },
      { defer: true },
    ),
  )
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
})
// Waits for a limit to be free, for the turn it cut off.
const limitWait = createRoot(() =>
  createLimitWait({
    on: () => mode.kind === "live" && settings.limitWait === "on",
    session: () => chat().session.state,
    async stillOut() {
      const { id } = live.runner.kind
      if (limitsSource.reads(id) !== "now") return null
      const { limits } = await limitsSource.read(id)
      const full = limits.windows.filter((window) => window.model === null && window.utilization >= 1)
      return Math.max(0, ...full.map((window) => window.resetsAt ?? 0)) || null
    },
    send(message) {
      const giveBack = () => switcher.giveBack({ ...message, draft: { text: message.text, chips: [] } })
      if (!sends.send({ ...message, to: null }, giveBack)) giveBack()
    },
    gaveUp: () =>
      live.store.event({
        type: "notice",
        level: "warning",
        text: "The limit is still out after its reset, so nothing goes out by itself any more",
        at: Date.now(),
      }),
  }),
)

let opening = 0

async function open(entry: SessionEntry): Promise<void> {
  const token = ++opening
  const part = await installed.kindOf(entry.ref).history(entry.ref, null)
  if (token !== opening) return
  const opened = createSession()
  loadHistory(opened, part.events)
  closeSource()
  const [earlier, setEarlier] = createSignal(part.earlier)
  setView({ entry, session: opened, earlier, setEarlier })
}

// The next session takes the screen in place of the current one, whose agent closes.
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
  showChildren(next.subagents)
  setRunningKind(next.runner.kind.id)
  // The mods may have changed while it started.
  giveTools(next)
  next.hooks.begin?.()
  setChat({ session: next.store, resumed })
  if (resumed) resumeRewind(next, resumed)
}

// A session left while rewound goes on as it was: its prompts stay hidden, and /redo works until the next send.
function resumeRewind(target: Live, shown: View): void {
  sends
    .queueRewind(async () => {
      let rewound = await fileRewind.adopt(target.store.state)
      while (rewound === "earlier" && shown.earlier() !== null) {
        // oxlint-disable-next-line no-await-in-loop -- each part tells where the next one starts
        await loadEarlier(shown)
        // oxlint-disable-next-line no-await-in-loop
        rewound = await fileRewind.adopt(target.store.state)
      }
      if (rewound === null || rewound === "earlier") return
      // opencode keeps the cut itself.
      if (target.store.state.rewound?.userId !== rewound.userId) cutConversation(target, rewound)
      target.store.rewind(rewound)
    })
    .catch((error: unknown) => log.warn("rewind not taken up", String(error)))
}

// The model, effort and mode of the session, for one of the same agent that goes on with them, as Claude's own /clear does.
const knobsOf = (old: Live) => ({
  model: old.store.state.model ?? picks.get(old)?.model ?? null,
  picked: {
    mode: modeOf(old)?.id ?? old.store.state.permissionMode,
    effort: picks.get(old)?.effort ?? old.store.state.effort ?? null,
    extraEffort: picks.get(old)?.extraEffort ?? false,
  },
  inherit: (next: Live) => keepMode(old, next),
})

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
  // What a rewind hid is not in the copy either.
  const rewound = state.rewound ? state.byId[state.rewound.userId] : undefined
  const before = at?.prompt ?? (rewound?.kind === "user" ? rewound.uuid : undefined) ?? null
  const first = state.items.map((id) => state.byId[id]).find((item) => item?.kind === "user")?.text
  const named = `“${cut(oneLine(title || first), 28)}”`
  const entry = { ref: liveRef(), title, firstPrompt: "", cwd, branch: null, model: null, modified: Date.now() }
  switcher
    .copy(entry, before, {
      typed,
      ...knobsOf(live),
      ready: ({ store }) =>
        store.event({
          type: "notice",
          level: "info",
          text: `Copy of ${named} · original in /resume · files unchanged`,
          at: Date.now(),
        }),
    })
    .then((opened) => {
      if (opened && at) switcher.giveBack({ text: at.draft.text, images: [], draft: at.draft })
    })
    .catch((error: unknown) => {
      log.error("cannot open a copy", error)
      setControlProblem({ text: `Cannot open a copy: ${problemOf(error)}` })
    })
  return true
}

// A /clear on an agent with none of its own: a new session of the same agent, the one left stays in /resume.
function clearLive(typed: Submission): boolean {
  const waits = "start a new session"
  if (switcher.working(waits)) return false
  switcher
    .startNew(live.runner, { waits, cleared: true, typed, ...knobsOf(live) })
    .catch((error: unknown) => log.error("cannot start a new session", error))
  return true
}

// The mode a session runs; the one on the screen only.
function modeOf(target: Live): ModeRow | null {
  const { state } = target.store
  const rows = state.modes ?? target.runner.provider.modes()
  return modeNow(rows, state.permissionMode, askedModes.get(target))
}

// Puts on `next` what it keeps of the mode of `old`, the session on the screen: all of it for the same agent, else one
// that changes nothing.
async function keepMode(old: Live, next: Live): Promise<Outcome> {
  const { kind } = next.runner
  const set = (id: ModeId, under?: ModeId) => pickOn(next, { mode: id }, (agent) => agent.setMode(id, undefined, under))
  if (kind.id === old.runner.kind.id) {
    const id = modeOf(old)?.id ?? old.store.state.permissionMode
    // What Plan keeps goes along, so leaving it lands where the old session would have.
    const under = old.agent.modeBeneath?.()
    return id === null ? { ok: true, note: null } : set(id, under)
  }
  const rows = await childModes(kind.id)
  const from = modeOf(old)
  const kept = keptAcross(from, rows)
  if (kept === null) return { ok: true, note: null }
  if (kept.id !== null) return set(kept.id)
  return { ok: false, problem: `YellowCode cannot start ${kind.name} in ${from?.label.toLowerCase()} mode` }
}

const moveWaiting = new Map<string, (yes: boolean) => void>()

function answerMove(ask: { requestId: string }, reply: AskReply): void {
  const yes = reply.type === "option" && reply.option === "switch"
  live.store.event({
    type: "ask.close",
    id: ask.requestId,
    outcome: yes ? { status: "allowed" } : { status: "denied", said: "", why: "declined", note: "" },
    at: Date.now(),
  })
  moveWaiting.get(ask.requestId)?.(yes)
  moveWaiting.delete(ask.requestId)
}

// /model and Shift+←→ read the other added providers' models from the catalog, and start one of them.
const modelSource: ModelSource = {
  added: addedProviders,
  listed: listedRows,
  ensure: ensureListed,
  agents: () => definitions().filter((one) => one.active),
  defined: () => definitions().length,
  carry: (id, model) => {
    const row = catalogOf(id).find((one) => one.ref.provider === model.provider && one.ref.id === model.id)
    const label = row?.resolves ? modelName(row.resolves) : (row?.label ?? model.id)
    if (!row?.window)
      return { ok: false, problem: `${label} has no known context window, so the conversation stays here` }
    if (handoffBudget(row.window) === 0)
      return { ok: false, problem: `${label}'s context window is too small for this conversation` }
    return { ok: true, handoff: buildHandoff(live.store.state, row.window, cwd) }
  },
  confirm: (id, model, handoff) => {
    const row = catalogOf(id).find((one) => one.ref.provider === model.provider && one.ref.id === model.id)
    // A Claude alias row is labelled by its alias; the model it resolves to reads as the info line shows it.
    const label = row?.resolves ? modelName(row.resolves) : row?.label
    const name = KNOWN_AGENTS.find((known) => known.id === id)?.name ?? id
    const ask = moveAsk(crypto.randomUUID(), handoff, live.runner.kind.name, name, label ?? model.id)
    live.store.event({ type: "ask.open", ask, at: Date.now() })
    return new Promise((resolve) => moveWaiting.set(ask.id, resolve))
  },
  start: (id, model, first, handoff) => {
    const runner = runnerById(id)
    if (!runner) {
      if (first) switcher.giveBack(first)
      return
    }
    const old = live
    const from = old.runner.kind.name
    // A session left before its first message hands on the conversation it was given.
    const carried = handoff ?? sends.carriedBy(live.store)
    const said = handoff ? movedNote(handoff, from) : "The moved conversation came along"
    switcher
      .startNew(runner, {
        waits: `switch to ${runner.kind.name}`,
        model,
        first,
        inherit: (next) => keepMode(old, next),
        ready: ({ store }) => {
          keepPicked(id, model)
          if (!carried) return
          sends.carry({ store, handoff: carried })
          store.event({ type: "notice", level: "info", text: said, at: Date.now() })
        },
      })
      .catch((error: unknown) => log.error(`cannot start ${id}`, error))
  },
}

// The last look at the installed agents, for /providers.
const [agentChoices, setAgentChoices] = createSignal<ProviderChoice[] | null>(null)
let detecting: Promise<ProviderChoice[]> | null = null

// The running agent is listed even when its binary no longer answers.
function detectAgents(): Promise<ProviderChoice[]> {
  detecting ??= Promise.all(
    runners.map(async ({ kind }): Promise<ProviderChoice[]> => {
      const found = await detect(kind)
      const { id, name } = kind
      if (found.installed) return [{ id, name, version: found.version, blocked: found.blocked }]
      return kind === live.runner.kind ? [{ id, name, version: live.agent.version, blocked: null }] : []
    }),
  )
    .then((lists) => {
      const choices = lists.flat()
      setAgentChoices(choices)
      return choices
    })
    .finally(() => (detecting = null))
  return detecting
}

const agents = {
  known: runners.map(({ kind }) => ({ id: kind.id, name: kind.name })),
  installed: agentChoices,
  detect: detectAgents,
}

// With "Ask first" a message waits for the user, asked the way a permission is.
peers?.holdWith((id, message) => {
  if (settings.peerMessages !== "ask") return false
  live.store.event({ type: "ask.open", ask: peerAsk(id, message), at: Date.now() })
  return true
})

// A broadcast to every session on the machine goes out only once the user lets it.
const everywhereWaiting = new Map<string, (yes: boolean) => void>()
peers?.confirmWith((message) => {
  const id = crypto.randomUUID()
  live.store.event({ type: "ask.open", ask: everywhereAsk(id, message), at: Date.now() })
  return new Promise((resolve) => everywhereWaiting.set(id, resolve))
})

function answerEverywhere(id: string, ask: { requestId: string }, reply: AskReply): void {
  const yes = reply.type === "option" && reply.option === "send"
  live.store.event({
    type: "ask.close",
    id: ask.requestId,
    outcome: yes ? { status: "allowed" } : { status: "denied", said: "", why: "declined", note: "" },
    at: Date.now(),
  })
  everywhereWaiting.get(id)?.(yes)
  everywhereWaiting.delete(id)
}

function answerHeld(id: string, ask: { requestId: string }, reply: AskReply): void {
  const run = reply.type === "option" && reply.option !== "decline"
  if (reply.type === "option" && reply.option === "always") setSessionSettings({ peerMessages: "run" })
  live.store.event({
    type: "ask.close",
    id: ask.requestId,
    outcome: run ? { status: "allowed" } : { status: "denied", said: "", why: "declined", note: "" },
    at: Date.now(),
  })
  peers?.release(id, run)
}

// A tool call another YellowCode was given for this one's session runs in the session running now.
peers?.takeWith((call, signal, claim) => live.agent.take?.(call, signal, claim) ?? Promise.resolve(null))
// A message from another session goes out as a prompt of the session running now.
peers?.sendWith((message) => {
  const text = sessionMessage({ ...message.from, broadcast: message.broadcast, text: message.text })
  return sends.post({ text, images: message.images, to: null }, () => {})
})

// The warning a rewind or /redo left; the next one replaces it, or clears it when it has nothing to say.
let rewindNotice: string | null = null

function noticeRewind(text: string | null): void {
  if (text) setControlProblem({ text })
  else if (rewindNotice !== null && controlProblem()?.text === rewindNotice) setControlProblem(null)
  rewindNotice = text
}

function keptNotice(kept: string[]): string | null {
  if (kept.length === 0) return null
  return kept.length === 1
    ? `1 file kept as it is: ${kept[0]}`
    : `${kept.length} files kept as they are: ${kept.join(", ")}`
}

// Sentences of one notice; with more than one, each ends with a full stop.
const sentences = (parts: (string | null)[]) => {
  const said = parts.filter((part): part is string => part !== null)
  return said.length === 0 ? null : said.length === 1 ? (said[0] ?? null) : `${said.join(". ")}.`
}

// The conversation goes back with the next send; until then the agent hides the turns the rewound prompts' tasks
// start.
function cutConversation(target: Live, rewound: Rewound): void {
  const item = target.store.state.byId[rewound.userId]
  if (item?.kind !== "user" || item.uuid === undefined) return log.warn("rewound prompt has no id; its task turns show")
  void target.agent.cut(item.uuid).then((done) => {
    if (!done.ok) log.warn("cut refused", done.problem)
  })
}

// Enter in the rewind dialog: the background tasks the rewound prompts started stop, their files go back, and only
// then does the session rewind. False when the files could not be touched and nothing was rewound; the ⚠ paths and
// files when they changed since the dialog showed them, so it asks again.
async function rewindLive(target: Live, rewound: Rewound, seen: string[]): Promise<boolean | RewindRecheck> {
  const session = target.store
  const refused = fileRewind.refused(session.state)
  if (refused) {
    noticeRewind(`Cannot rewind the files: ${refused}`)
    return false
  }
  // What comes after it is a turn a kept task started, not one the rewind hides.
  const last = session.state.items.at(-1)
  const tasks = rewoundTasks(session.state, rewound.userId)
  cutConversation(target, rewound)
  const stops = await Promise.all(
    tasks.map((task) =>
      target.agent.tasks.stop(task.id).then((done) => {
        if (done.ok) return null
        log.warn("rewind did not stop a task", done.problem)
        return task.description || task.command || task.name
      }),
    ),
  )
  const failed = stops.filter((name): name is string => name !== null)
  // The subagents the undone turns asked for stop too, before the files go back.
  const undone = new Set(session.state.items.slice(session.state.items.indexOf(rewound.userId)))
  const halted = await target.subagents.rewound(undone)
  const agentsStopped = halted.length > 0 ? `Stopped ${halted.join(", ")}, which /redo does not start again` : null
  const stoppedCount = stops.length - failed.length
  const notStopped = failed.length > 0 ? `Could not stop: ${failed.join(", ")}` : null
  const tasksStopped =
    stoppedCount > 0 ? `Stopped ${stoppedCount} background task${stoppedCount === 1 ? "" : "s"}` : null
  const files = await fileRewind.rewind(session.state, rewound.userId, new Set(seen))
  log.info("rewind files", files.kind === "done" ? { changed: files.paths.length, kept: files.kept.length } : files)
  // The files did not go back, so the cut that already went out is taken back (a no-op on Claude). An earlier rewind
  // still pending is staged again by goBack on the next send.
  if (files.kind === "failed" || files.kind === "changed") void target.agent.undoCut()
  if (files.kind === "failed") {
    noticeRewind(sentences([`Cannot rewind the files: ${files.reason}`, tasksStopped, agentsStopped, notStopped]))
    return false
  }
  if (files.kind === "changed") {
    noticeRewind(sentences([tasksStopped, agentsStopped, notStopped]))
    return files
  }
  session.rewind(
    files.kind === "done"
      ? { ...rewound, last, files: onlyPaths(rewound.files, files.paths) }
      : { ...rewound, last, keptFiles: true },
  )
  const untracked =
    files.kind === "untracked" && files.which
      ? `Files were not rewound: ${files.which === "later" ? "a later" : "this"} prompt was not tracked`
      : null
  const keptFiles = files.kind === "done" ? keptNotice(files.kept) : null
  noticeRewind(sentences([untracked, agentsStopped, notStopped, keptFiles]))
  return true
}

// The session whose files the last /redo could not bring back.
let redoFailed: SessionStore | null = null

// Files that cannot come back leave all as it is for another try; after that the conversation comes back without them.
async function redoLive(target: Live): Promise<void> {
  const files = await fileRewind.redo(target.store.state)
  log.info("redo files", files.kind === "done" ? { changed: files.paths.length, kept: files.kept.length } : files)
  if (files.kind === "failed" && redoFailed !== target.store) {
    redoFailed = target.store
    return noticeRewind(`Cannot bring the files back: ${files.reason} · /redo tries again`)
  }
  redoFailed = null
  target.store.redo()
  const undone = await target.agent.undoCut()
  sends.redone()
  const notUndone = undone.ok ? null : undone.problem
  if (files.kind === "failed") noticeRewind(sentences([`Cannot bring the files back: ${files.reason}`, notUndone]))
  else noticeRewind(sentences([files.kind === "done" ? keptNotice(files.kept) : null, notUndone]))
}

// The session is the App's own; a title for a session left meanwhile is dropped.
function rename(session: SessionStore, title: string): void {
  if (session !== live.store) return
  switcher.named(live)
  void live.agent.rename(title)
}

function notEarlier(error: unknown): void {
  log.error("cannot load earlier conversation", error)
  setControlProblem({ text: `Cannot read the earlier messages: ${problemOf(error)}` })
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
  let cursor = shown.earlier()
  if (cursor === null) return
  const read: AgentEvent[][] = []
  while (read.length < parts && cursor !== null) {
    // oxlint-disable-next-line no-await-in-loop -- each part tells where the next one starts
    const part = await installed.kindOf(shown.entry.ref).history(shown.entry.ref, cursor)
    read.push(part.events)
    cursor = part.earlier
  }
  shown.session.prepend(read.toReversed().flat())
  shown.setEarlier(cursor)
}

// The agents whose sessions /resume and Recent list: those the last look found usable, or a new look. A replay lists
// Claude's.
async function listedKinds(): Promise<SessionKind[]> {
  if (mode.kind !== "live") return [claude]
  const found = agentChoices() ?? (await detectAgents())
  return runners.flatMap(({ kind }) =>
    found.some((choice) => choice.id === kind.id && choice.blocked === null) ? [kind] : [],
  )
}

const storeOf = async () => (await capture?.snapshots)?.store
const saved = createSaved({
  kindOf: ({ agent }) => runners.find(({ kind }) => kind.id === agent)?.kind,
  open: () => [liveRef(), ...listPeers().flatMap(({ agent, session: id }) => (id === null ? [] : [{ agent, id }]))],
  left: (ref) => switcher.left(ref),
  prompts: async ({ id }) => {
    const store = await storeOf()
    return store === undefined ? new Set() : promptsOf(store, id)
  },
  forget: async ({ id }, shared) => {
    const store = await storeOf()
    if (store !== undefined) await backups?.forget(store, id, shared)
  },
  unpin: (ref) => setPinned(cwd, ref, false),
})

const sessions = {
  // The session the agent runs is not one to open. Until the agent reports it, that is the one it was started with;
  // after that the App leaves out the id the session reports, which a /clear changes.
  list: async () => {
    const kinds = await listedKinds()
    const entries = await createRegistry(kinds).sessions(cwd, mode.kind === "live" ? live.runner.kind.id : null)
    const starting = mode.kind === "live" && live.store.state.info === null ? live.agent.session : undefined
    return {
      entries: entries.filter((entry) => !starting || !sameSession(entry.ref, starting)),
      // With one agent listed the rows stay as they were, without a name.
      names: kinds.length > 1 ? Object.fromEntries(kinds.map((kind) => [kind.id, kind.shortName ?? kind.name])) : null,
      pinned: pinned(cwd),
    }
  },
  open: (entry: SessionEntry) => {
    const opened = mode.kind === "live" && values.sessions === undefined ? switcher.open(entry) : open(entry)
    opened.catch((error: unknown) => {
      log.error("cannot open session", error)
      setControlProblem({ text: `Cannot open the session: ${problemOf(error)}` })
    })
  },
  ...(mode.kind === "live" &&
    values.sessions === undefined && {
      manage: {
        search: saved.search,
        removal: saved.removal,
        remove: saved.remove,
        pin: ({ ref }: SessionEntry, pin: boolean) => {
          try {
            setPinned(cwd, ref, pin)
            return null
          } catch (error) {
            return problemOf(error)
          }
        },
      },
    }),
}

const found = await terminalChecked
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
              memoryFolder={mode.kind === "live" ? memoryDir : undefined}
              onTrust={mode.kind === "live" ? () => folderQuestion.ask() : undefined}
              onTidyMemory={tidyMemory}
              oneShot={
                mode.kind === "live" ? live.runner.kind.oneShot : values.titles === true ? claude.oneShot : undefined
              }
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
              onClear={mode.kind === "live" && !live.runner.clears ? clearLive : undefined}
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
                const held = heldOf(ask.requestId)
                if (held !== null) return answerHeld(held, ask, reply)
                if (moveOf(ask.requestId) !== null) return answerMove(ask, reply)
                if (folderQuestion.owns(ask.requestId)) return void folderQuestion.answer(ask.requestId, reply)
                if (trustOf(ask.requestId) !== null) return answerTrust(ask, reply)
                if (importOf(ask.requestId) !== null) return settleImport(ask, reply)
                if (mode.kind === "live" && live.subagents.answer(ask.requestId, reply)) return
                const everywhere = everywhereOf(ask.requestId)
                if (everywhere !== null) return answerEverywhere(everywhere, ask, reply)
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
              children={mode.kind === "live" ? childActions : undefined}
              onTitle={mode.kind === "live" ? (title) => rename(current.session, title) : undefined}
              onShownTitle={mode.kind === "live" ? (title) => peers?.update({ title }) : undefined}
              knobs={mode.kind === "live" ? knobs : undefined}
              models={mode.kind === "live" ? modelSource : undefined}
              info={mode.kind === "live" ? infoReads : undefined}
              limits={mode.kind === "live" ? limitsSource : undefined}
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
                        onRewind: (rewound, seen) => {
                          log.info("rewind", { prompts: rewound.prompts, keptFiles: rewound.keptFiles })
                          const target = live
                          if (rewound.keptFiles)
                            return sends.queueRewind(() => {
                              cutConversation(target, rewound)
                              target.store.rewind(rewound)
                              return Promise.resolve(true)
                            })
                          return sends.queueRewind(() => rewindLive(target, rewound, seen)).catch(() => false)
                        },
                        onRedo: () => {
                          const target = live
                          void sends
                            .queueRewind(() => redoLive(target))
                            .catch((error: unknown) => {
                              log.error("redo failed", error)
                              noticeRewind("Cannot bring the conversation back")
                            })
                        },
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
  if (pickedNotice === null) return
  startNotice = { text: pickedNotice }
  setControlProblem(startNotice)
}

// The themes' selection colour is also that of their bands and tiles; the frame colour stands out on all of them.
createRoot(() => createEffect(() => renderer.setSelectionColors(theme.frame, theme.text)))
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
    { open: firstAsked.open, list: values.resume?.id === null, send: cli.send },
    {
      ready: () => allAsked() && startAsks.ask() === null && !questionOpen(chat().session.state),
      switcher,
      store: () => live.store,
    },
  )
// The terminal check takes its own keys, so early keys there are dropped rather than taken as a choice.
if (terminal === null) setTimeout(() => typeEarly(renderer), 0)
// After the first frame, or a second when the renderer stays busy, so the network never holds up the start.
void Promise.race([renderer.idle(), Bun.sleep(1000)]).then(() => {
  startModUpdates(values["no-mods"])
  if (values.replay === undefined) startUpdater(() => settings.updates ?? defaultChannel())
})
