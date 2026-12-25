import type { Agent, AgentKind, Prompt } from "../agent/agent.ts"
import type { AskReply } from "../agent/ask.ts"
import type { Capabilities } from "../agent/capabilities.ts"
import type { AgentKindId, EffortId, ModeId, ModelRef, Outcome, PromptId } from "../agent/ids.ts"
import type { Knob, McpServerRow, ModelRow, RuleRow } from "../agent/lists.ts"
import { type SharedSession, trustOf } from "../mcp/handover.ts"
import { hasShared, withHeld } from "./mcp/servers.ts"
import {
  favoriteWalk,
  isModelOf,
  matches as modelMatches,
  modelsNamed,
  type PickerGroup,
  type PickerModel,
} from "../models/picker.ts"
import type { Handoff } from "../session/handoff.ts"
import { ModelPicker, pickerModel } from "./model-picker.tsx"
import type { SettingRow, SettingValue } from "../agent/settings.ts"
import { ModDialogView } from "./mod-dialog.tsx"
import { PermissionsDialog } from "./permissions-dialog.tsx"
import { useModEvents } from "./mod-events.ts"
import { Toast } from "./toast.tsx"
import {
  CliRenderEvents,
  decodePasteBytes,
  type KeyEvent,
  type PasteEvent,
  type ScrollBoxRenderable,
  type Selection,
} from "@opentui/core"
import { useKeyboard, useRenderer, useTerminalDimensions } from "@opentui/solid"
import { type Accessor, createEffect, createMemo, createSignal, on, onCleanup, onMount, Show, untrack } from "solid-js"
import { createStore } from "solid-js/store"
import { findCommand, findModCommand, OWN_COMMANDS, untitledCommand } from "../input/commands.ts"
import { type Draft, draftFromMessage, shellDraft } from "../input/draft.ts"
import { planReturn } from "../session/plan-mode.ts"
import type { InputProvider, Mentionable } from "../input/provider.ts"
import type { StartAsk } from "../live/start-asks.ts"
import type { Definition } from "../subagents/definitions.ts"
import { mentionName } from "../subagents/mentions.ts"
import { log } from "../log/log.ts"
import { within } from "../rewind/common.ts"
import { BtwBand, type SideTurn } from "./btw-band.tsx"
import type { Changes } from "../changes/changes.ts"
import { ChangesWindow, type ChangesStart } from "./changes/changes-window.tsx"
import type { Note } from "./changes/notes.ts"
import { uncommittedRows } from "./changes/rows.ts"
import { useChanges } from "./changes/use-changes.ts"
import { ContextDialog } from "./context/context-dialog.tsx"
import { type LimitsSource, UsageDialog } from "./usage/usage-dialog.tsx"
import type { SessionEntry, SessionRef } from "../agent/sessions.ts"
import { currentInfo } from "../session/lists.ts"
import {
  type RewindExtras,
  type RewindPreview,
  type RewindRecheck,
  type Rewound,
  rewindPoints,
  shownItems as itemsShown,
} from "../session/rewind.ts"
import {
  controlProblem,
  effortsOf,
  isFavorite,
  isHidden,
  modelChoices,
  modelIds,
  modelRef,
  modeLabel,
  modeOf,
  nextMode,
  pickEffort,
  pickedMode,
  pickModel,
  providerModelId,
  refreshSettings,
  setControlProblem,
  setKnobs,
  setModelChoices,
  settings,
  stepEffort,
  toggleUltracode,
} from "../session/settings.ts"
import { ChoiceDialog } from "./dialog/choice-dialog.tsx"
import { failedSaves, SAVE_PROBLEM } from "../session/settings-file.ts"
import {
  fileRewindFact,
  hostFacts,
  logTail,
  reportMarkdown,
  folderFact,
  settingsFacts,
  sharedSessionFact,
  terminalFacts,
} from "../report.ts"
import { existsSync, statSync } from "node:fs"
import { resolve } from "node:path"
import { writeClipboard } from "../input/clipboard.ts"
import { editorOpen } from "../input/editor.ts"
import { conversationMarkdown, exportFileName, freeExportName } from "../session/export.ts"
import { skillUses } from "../session/skills.ts"
import { foregroundTasks, runningShellCount, shellNodeId, shellTasks } from "../session/shells.ts"
import type { PushedLists } from "../session/session.ts"
import { type OneShot, type SessionTitle, titleSession } from "../session/titler.ts"
import type { Ask, ChatImage, Session, SessionInfo, UserMessage } from "../session/types.ts"
import { forRows, forWalk, itemsOf } from "../session/walk.ts"
import { setTheme, theme } from "../theme/theme.ts"
import { AgentPanel, childWord, panelNodes, shownNodes } from "./agents/agent-panel.tsx"
import { AgentView } from "./agents/agent-view.tsx"
import {
  type ChildActions,
  type TreeNode,
  childCloses,
  childIdOf,
  childNodes,
  childTakes,
  isAgentCall,
  isWorkflowCall,
  messageable,
  taskIdOf,
  topNodes,
} from "./agents/tree.ts"
import { AskSurface, pendingAsk } from "./ask/ask-surface.tsx"
import { held, heldKey, holdKeys, rushedSubmit, takeTyped } from "./ask/typing.ts"
import { attentionState, useAttention, userAway } from "./attention.ts"
import { ChatView, createRows, holdsSelection, pageScroll, type ScrollState } from "./chat-view.tsx"
import { AgentOfChat } from "./turn-end.tsx"
import { promptNotice } from "./chips.ts"
import type { Submission } from "./completion.ts"
import { type CodeRef, CodeView } from "./dialog/code-view.tsx"
import { ImageView } from "./dialog/image-view.tsx"
import { openFile, openUrl } from "./dialog/open-file.ts"
import { FindBar } from "./find/find-bar.tsx"
import { useFind } from "./find/use-find.ts"
import { modelName, SAVED_NOTICE, windowTitle } from "./format.ts"
import { HelpDialog } from "./help/help-dialog.tsx"
import { hasImage, itemImages, labelId, labelTarget } from "./image-label.tsx"
import { messageFolds } from "./markdown/folds.ts"
import { imagesBefore, isImagePath, messageRefs, messageTargets, refId, refsEpoch, refTarget } from "./markdown/refs.ts"
import {
  EDGE_GAP,
  MIN_CHAT_ROWS,
  MIN_CHAT_WIDTH,
  overrideFor,
  PANE_MIN_HEIGHT,
  PANE_MIN_WIDTH,
  SIDEBAR_GAP,
  SIDEBAR_MIN_WIDTH,
  sidebarShown,
} from "./layout.ts"
import { matches, nameByPosition } from "../keys/keys.ts"
import { hinted, keyHint, pressed } from "../keys/keymap.ts"
import { clearModNotice, modNotice } from "../mods/mods.ts"
import {
  beforeSend,
  emitModEvent,
  focusedPane,
  guarded,
  modDialog,
  modKeys,
  modPanes,
  ownerOf,
  panePaste,
  sendPaneKey,
  type RegisteredPane,
  setAppBridge,
  setAppDialogOpen,
  setAppShown,
  setFocusedPane,
} from "../mods/registry.ts"
import { ModPaneView, setCrowded, shownPane } from "./mod-pane.tsx"
import { modSpan, noticeFor, problemNotice, quitHint, type ReplayInfo, startingNotice, updateSpan } from "./notice.ts"
import { askRows, PromptBar, promptInnerWidth } from "./prompt-bar.tsx"
import { useSessionTitle } from "./session-title.ts"
import { ResumeDialog, type ResumeSessions } from "./resume/resume-dialog.tsx"
import { PaletteDialog } from "./palette/palette-dialog.tsx"
import { type ActionId, type PaletteRow, paletteRows } from "./palette/rows.ts"
import type { SessionList } from "./resume/rows.ts"
import { RewindDialog } from "./rewind/rewind-dialog.tsx"
import { StartAskDialog } from "./rewind/start-ask-dialog.tsx"
import type { AgentSettings } from "./settings/config-tab.tsx"
import { type AgentOption, type SettingsAgent, settingsFor } from "./settings/options.ts"
import { SettingsDialog, type SettingsTab } from "./settings/settings-dialog.tsx"
import type { StatusList } from "./settings/status-tab.tsx"
import { McpDialog } from "./mcp/mcp-dialog.tsx"
import { ThemeDialog } from "./settings/theme-dialog.tsx"
import { relative } from "./tool-call.tsx"
import { ExportDialog } from "./export/export-dialog.tsx"
import { TodoDialog } from "./todos/todo-dialog.tsx"
import { SkillsDialog } from "./skills/skills-dialog.tsx"
import { Sidebar } from "./sidebar.tsx"
import { hasThinkingText } from "./thinking.tsx"
import { useElapsedSeconds } from "./elapsed.ts"
import { animated, useTicker } from "./ticker.ts"
import { loadSidebarWidth, saveSidebarWidth } from "./ui-state.ts"
import { type ProviderChoice, ProvidersDialog } from "./providers-dialog.tsx"
import { AgentsDialog } from "./agents-dialog.tsx"
import { MemoryDialog } from "./memory-dialog.tsx"
import { importOf } from "../memory/import.ts"
import { folderOf } from "../trust/ask.ts"
import { listMemories, MAX_MEMORIES, NEAR_FULL } from "../memory/store.ts"
import { RECENT_ROWS, Welcome, welcomeLayout, type Workspace } from "./welcome.tsx"
import { releasePage, updatedText, updateNotice, updateText } from "../update/updater.ts"

const QUIT_WINDOW = 2000
// Past this the rewind dialog opens without what the snapshots know.
const PREVIEW_MS = 1000
const NOTE_MS = 4000
// What an answer at the start leaves is longer, and nothing else tells of it on the welcome screen.
const START_NOTE_MS = 15_000
const startQuestion = (id: string) => folderOf(id) !== null || trustOf(id) !== null || importOf(id) !== null
const TOAST_MS = 1500
const REPORT_COPIED = "Copied the report"
const namesWithCount = (names: string[]) => (names.length > 0 ? `${names.join(", ")} (${names.length})` : null)

// A bare /rename takes up the title the agent sets this soon after.
const ADOPT_TITLE_MS = 10_000
const BACKGROUND_HINT_MS = 3000
const TITLE_SPIN = ["◐", "◓", "◑", "◒"]
const TITLE_SPIN_MS = 500
// What "Yes, start" sends after a plan the agent reported without asking.
const PLAN_START = "Implement the plan."
// YellowCode's own knob commands, for an agent that has none of its own.
const OWN_KNOBS: Partial<Record<string, Knob>> = { model: "model", effort: "effort" }
const MENTION_MODELS = 6

const SIDE_MS = 120_000
// Each question goes to a fresh copy of the session, which knows nothing of the ones before it.
const sidePrompt = (question: string, earlier: SideTurn[]) => {
  const before = earlier.flatMap((turn) =>
    turn.answer ? [`Side question: ${turn.question}\nYour answer: ${turn.answer}`] : [],
  )
  return (
    `A side question from the user, asked while the conversation goes on. Answer it briefly from what the conversation ` +
    `already holds, and change nothing. Your answer stays out of the conversation.\n\n` +
    (before.length > 0 ? `It follows these:\n\n${before.join("\n\n")}\n\nThe question now: ` : "") +
    question
  )
}

export type AppProps = {
  session: Session
  // The agent whose session this is.
  agent: Pick<AgentKind, "id" | "name" | "shortName" | "settingChange" | "settingMessage">
  // What the agent can do; the UI leaves out the rest.
  caps: Capabilities
  model: () => string | null
  // Stands in for session.info until the real init arrives, and its servers for the session's.
  firstInfo?: SessionInfo | null
  firstServers?: McpServerRow[] | null
  // Live only: the shared MCP servers of the session.
  shared?: Accessor<SharedSession>
  // What the session's agent pushed, kept beside `session`.
  lists: Accessor<PushedLists>
  workspace: Workspace
  replay: ReplayInfo | null
  readOnly?: SessionTitle & { modified: number }
  // A resumed session's listed title, kept until a new message titles it again.
  title?: SessionTitle
  // YellowCode's titler asks it; without it nothing is titled.
  oneShot?: OneShot
  // Live only: the session the agent runs, known before the agent reports it (a resumed session reports it with the
  // first message).
  sessionRef?: () => SessionRef
  // Live only: asks again whether to trust the folder.
  onTrust?: () => void
  // Live only: the folder of the project's memory.
  memoryFolder?: string
  // Runs a tidy-up of the memory; resolves to the line that says how it went.
  onTidyMemory?: () => Promise<string>
  settingsProblem: string | null
  // The archived copy of a broken settings file, opened by a click on the notice.
  settingsBackup?: string | null
  provider: InputProvider
  // Live only; without them the dialogs' actions show a notice.
  extensions?: Pick<Agent, "mcp" | "skills">
  sessions: ResumeSessions
  // Live only: the agents installed here, in the order a start tries them.
  agents?: {
    // Every agent this build can run, installed or not.
    known: { id: AgentKindId; name: string }[]
    // The last look, null before the first.
    installed: () => ProviderChoice[] | null
    // Looks again; never rejects.
    detect(): Promise<ProviderChoice[]>
  }
  earlier?: boolean
  // Reads the part before what is shown, or that many parts.
  onEarlier?: (parts?: number) => void
  // False when the message could not go out; the prompt keeps it.
  // `giveBack` is called when an accepted message could not go out after all.
  onSubmit: (message: Message, giveBack: () => void) => boolean
  // A typed /clear on an agent with no /clear of its own starts a new session of it. False: it cannot start now.
  // `typed` comes back to the prompt when the new session does not start after all.
  onClear?: (typed: Submission) => boolean
  // Goes on in a copy of the session: whole, or up to before the prompt `at`, whose draft goes in the new prompt.
  onFork?: (copy: { title: string; typed: Submission | null; at: { prompt: PromptId; draft: Draft } | null }) => boolean
  // Live only: what is sent while another session starts waits for that one.
  switching?: {
    // Takes it when it has to wait; false: it goes out as usual.
    hold(submission: Submission): boolean
    // One that waited is ready for `run`, which sends it, or puts it back in the prompt when `send` is false, and says
    // whether it went out.
    handed: () => unknown
    takeHanded(run: (submission: Submission, send: boolean) => boolean): void
  }
  // What the prompt holds unsent, for the App of the next session.
  draft?: { current: Draft | undefined }
  // Enter once the agent has exited starts it again and sends what was typed, if anything. Live only.
  onRestart?: (message: Message, giveBack: () => void) => boolean
  onAnswer: (ask: Ask, reply: AskReply) => void
  onQuit: () => void
  // Without it nothing can be interrupted (a replay or a saved conversation).
  onInterrupt?: () => void
  // Runs a `!` command, and stops the one running.
  onShell?: (command: string) => void
  onShellStop?: () => void
  // Takes back a message still waiting behind the turn; false once the agent has taken it in.
  onWithdraw?: (prompt: PromptId) => Promise<boolean>
  // Without them a stop shows that the conversation is saved (a replay or a saved conversation).
  tasks?: Agent["tasks"]
  // Live only: the subagents YellowCode runs for the session, until they close.
  children?: ChildActions
  // The running agent's model, effort, mode and thinking; none in a replay or a saved conversation.
  knobs?: KnobActions
  // Live only: the other added providers' models, from the catalog.
  models?: ModelSource
  // Each new title YellowCode's titler made, so the agent can keep it for the session.
  onTitle?: (title: string) => void
  // The title the session shows, whatever its source.
  onShownTitle?: (title: string) => void
  // The running agent's /context, /usage and settings; none in a replay or a saved conversation.
  info?: Pick<Agent, "context" | "usage" | "settings">
  // Live only: what is left of the limits of every added provider.
  limits?: LimitsSource
  // The first start after an update, until the first message.
  updated?: boolean
  // Live only: the wait for a limit that cut a turn off, null while there is none.
  limitWait?: { waiting: () => { until: number } | null; cancel: () => void }
  // Live only: the rules the agent pushed (null until it does), for /permissions where caps.lists has "rules".
  permissions?: {
    rules: () => RuleRow[] | null
    refresh(): void
    remove: Agent["permissions"]["remove"]
  }
  // Without it the session cannot rewind (a read-only transcript). A live rewind puts the files back first and
  // resolves false when the session was not rewound after all, or with the ⚠ that came up since the dialog showed
  // it. `seen` are the ⚠ paths the dialog showed.
  rewind?: {
    preview: RewindPreview
    // Why files are not tracked (null: they are), undefined when not known.
    offReason?: () => string | null | undefined
    onRewind: (rewound: Rewound, seen: string[]) => RewindAnswer | Promise<RewindAnswer>
    onRedo: () => void
    // A rewind or /redo is still putting files back.
    working?: () => boolean
    // A message waits for the conversation to go back.
    goingBack?: () => boolean
  }
  // Live only: the files the turns, the session and git changed.
  changes?: Changes
  // Live only: a question of the start, while it waits for an answer.
  startAsk?: () => StartAsk | null
}

type RewindAnswer = boolean | RewindRecheck

export type KnobActions = Pick<Agent, "setMode" | "setModel" | "setEffort" | "setExtraEffort" | "setThinking">

export type ModelSource = {
  // In /providers order.
  added: () => { id: AgentKindId; name: string }[]
  // Null while the catalog has no list of the provider.
  listed: (id: AgentKindId) => ModelRow[] | null
  // Lists the provider's models into the catalog; never rejects.
  ensure: (id: AgentKindId) => Promise<unknown>
  // The agents a subagent can run as now.
  agents: () => Pick<Definition, "name" | "description">[]
  // How many agents are defined, those without a usable model included.
  defined: () => number
  // The conversation as text for a new session on the model, or why it cannot go there.
  carry: (provider: AgentKindId, model: ModelRef) => { ok: true; handoff: Handoff } | { ok: false; problem: string }
  // Asks before a message moves the conversation; true when the user lets it.
  confirm: (provider: AgentKindId, model: ModelRef, handoff: Handoff) => Promise<boolean>
  // A new session of the provider on the model takes the screen, with `handoff` ahead of its next message; `first` goes
  // to it once it runs, or back to the prompt.
  start: (provider: AgentKindId, model: ModelRef, first: Submission | null, handoff: Handoff | null) => void
}

// What the user sends; `to` is a running subagent the message is for.
// `now`: the running tools go to the background once the message is out, so the agent reads it at once.
export type Message = Pick<Prompt, "text" | "images" | "to"> & { now?: boolean }

type Focus = "input" | "chat" | "panel" | "shells"
type DialogName =
  | { name: "settings"; tab: SettingsTab; row?: string }
  | { name: "resume" | "theme" | "export" | "tasks" | "providers" | "palette" | "help" }
  // `back`: opened from the Status tab of /settings, where Esc returns to.
  | { name: StatusList; back?: boolean }
  | { name: "rewind"; extras: RewindExtras | null; late: Promise<RewindExtras | null> | null }
  | { name: "image"; images: ChatImage[]; index: number }
  | { name: "code"; refs: CodeRef[]; ids: string[]; index: number }
  | { name: "choice"; kind: "effort" }
  | { name: "model"; query: string }
  | { name: "context" | "usage" }
  | { name: "changes"; start: ChangesStart }
  // The side question's answer and the chat search show in the prompt's place; the dialog holds the app's keys
  // meanwhile.
  | { name: "btw" | "find" }
  // A dialog a mod opened; its request lives in the mod registry.
  | { name: "mod" }
  // Live only: a question of the start.
  | { name: "start" }

// What Shift+←→ walks: the favorites of every provider, or the running provider's models while none is a favorite.
function modelWalk(groups: PickerGroup[]): PickerModel[] {
  const marks = {
    favorite: (one: PickerModel) => isFavorite(one.provider, one.ref),
    hidden: (one: PickerModel) => isHidden(one.provider, one.ref),
  }
  const favorites = favoriteWalk(groups, marks)
  return favorites.length > 0 ? favorites : (groups[0]?.models ?? []).filter((one) => !marks.hidden(one))
}

// Says what the agent refused; false when it did.
async function knobTaken(change: Promise<Outcome> | undefined): Promise<boolean> {
  const done = await change
  if (done && !done.ok) setControlProblem({ text: done.problem })
  return done?.ok !== false
}

export function App(props: AppProps) {
  // The agent's name in short texts, such as the ask bands' notes.
  const called = () => props.agent.shortName ?? props.agent.name
  const agentId = () => props.agent.id
  const [focus, setFocus] = createSignal<Focus>("input")
  const [listOpen, setListOpen] = createSignal(false)
  const [dialog, showDialog] = createSignal<DialogName | null>(null)
  const setDialog = (next: DialogName | null) => {
    // These open on what another window saved meanwhile.
    if (next && ["settings", "model", "providers"].includes(next.name) && untrack(dialog)?.name !== next.name)
      refreshSettings()
    showDialog(next)
  }
  createEffect(
    on(modDialog, (request) => {
      if (request) setDialog({ name: "mod" })
      else if (dialog()?.name === "mod") setDialog(null)
    }),
  )
  // It waits for another dialog, or an ask of the agent, to close.
  createEffect(() => {
    const waits = props.startAsk?.() ?? null
    const open = dialog()
    if (waits && open === null && pendingAsk(props.session) === null) setDialog({ name: "start" })
    else if (!waits && open?.name === "start") setDialog(null)
  })
  // Another dialog taking the screen closes the mod's.
  createEffect(
    on(dialog, (current) => {
      if (current?.name !== "mod") untrack(modDialog)?.close(null)
    }),
  )
  const settingsTab = () => {
    const open = dialog()
    return open?.name === "settings" ? open.tab : null
  }
  const settingsRow = () => {
    const open = dialog()
    return open?.name === "settings" ? open.row : undefined
  }
  // The agent's own settings, read again each time /settings opens.
  const [agentRows, setAgentRows] = createSignal<SettingRow[] | null>(null)
  const [agentSent, setAgentSent] = createSignal(new Map<string, SettingValue>())
  createEffect(
    on(
      () => settingsTab() !== null,
      (open) => {
        if (open && props.agents?.installed() === null) void props.agents.detect()
        if (open && props.caps.lists.includes("rules")) props.permissions?.refresh()
        const info = props.info
        if (!open || !info) return
        setAgentRows(null)
        setAgentSent(new Map())
        info.settings.rows().then(setAgentRows, (error: unknown) => {
          log.warn("settings for /settings failed", String(error))
          // None to wait for: a tab opened on one of them would keep every key but Esc.
          setAgentRows([])
        })
      },
    ),
  )
  // What the default agent can be: the installed agents, or the running one before they were looked for.
  const agentOptions = (): AgentOption[] => {
    const { id, name } = props.agent
    return props.agents?.installed()?.filter((agent) => agent.blocked === null) ?? [{ id, name }]
  }
  const agentSettings = (): AgentSettings | undefined => {
    const info = props.info
    if (!info) return undefined
    return {
      name: props.agent.name,
      rows: agentRows(),
      sent: agentSent(),
      busy: () => props.session.status === "running",
      change: (id, value) =>
        writeSetting(info, id, value).then((done) => {
          if (done.ok) setAgentSent((previous) => new Map(previous).set(id, value))
          return done
        }),
    }
  }
  // An agent that takes its settings as messages gets them the way the user's own messages go out.
  const writeSetting = (info: NonNullable<AppProps["info"]>, id: string, value: SettingValue): Promise<Outcome> => {
    const { name, settingMessage } = props.agent
    if (!settingMessage) return info.settings.write(id, value)
    const text = settingMessage(id, value)
    if (text === null) return Promise.resolve({ ok: false, problem: `${name} has no setting ${id}` })
    const sent = props.onSubmit({ text, images: [], to: null }, () => {})
    return Promise.resolve(sent ? { ok: true, note: null } : { ok: false, problem: `${name} did not take it` })
  }
  const rewindDialog = () => {
    const open = dialog()
    return open?.name === "rewind" && props.rewind ? open : null
  }
  const [fill, setFill] = createSignal<{
    draft: Draft
    seq: number
    ifEmpty?: boolean
    insert?: boolean
    front?: boolean
  }>()
  // The agent the prompt writes to, set by `m` on an agent.
  const [messageTo, setMessageTo] = createSignal<{ id: string; name: string } | null>(null)
  const [shellMode, setShellMode] = createSignal(false)
  const isTodoRow = (id: string) => {
    const item = props.session.byId[id]
    return item?.kind === "tool" && item.toolKind === "todo"
  }
  const shellRunning = () =>
    props.session.items.some((id) => {
      const item = props.session.byId[id]
      return item?.kind === "tool" && item.local !== undefined && item.status === "running"
    })
  createEffect(
    on(fill, (filled) => {
      if (filled?.draft.to) setMessageTo(filled.draft.to)
    }),
  )
  const [selected, setSelected] = createSignal<string | null>(null)
  // The chat shows its selection only while it has the keys, so coming back starts from the newest item again.
  createEffect(
    on(focus, (now) => {
      if (now !== "chat") setSelected(null)
    }),
  )
  // A conditional written in a prop makes a new memo on every read, and the chat reads it outside any owner, on every
  // frame, so those would never be disposed.
  const chatSelected = createMemo(() => (focus() === "chat" ? selected() : null))
  const [agentView, setAgentView] = createSignal<string | null>(null)
  const [expanded, setExpanded] = createStore<Record<string, boolean>>({})
  const [overflowing, setOverflowing] = createStore<Record<string, boolean>>({})
  const [scrollState, setScrollState] = createSignal<ScrollState>(
    { atBottom: true, newLines: 0 },
    { equals: (a, b) => a.atBottom === b.atBottom && a.newLines === b.newLines },
  )
  let scroll: ScrollBoxRenderable | undefined
  const renderer = useRenderer()
  const dimensions = useTerminalDimensions()
  // The welcome screen is for a new session only: a /clear starts over in the chat, under a header. An answered
  // question of the start and what it left do not end it.
  const welcome = createMemo(
    () =>
      props.session.conversation === 0 &&
      props.session.items.every((id) => {
        const item = props.session.byId[id]
        if (item?.kind === "ask") return item.status !== "pending" && startQuestion(item.requestId)
        return item?.kind === "system" && item.brief !== undefined
      }),
  )
  const [startNote, setStartNote] = createSignal<string | null>(null)
  let clearStartNote: ReturnType<typeof setTimeout> | undefined
  onCleanup(() => clearTimeout(clearStartNote))
  const lastBrief = createMemo(() => {
    const id = welcome() ? props.session.items.at(-1) : undefined
    const item = id === undefined ? undefined : props.session.byId[id]
    return item?.kind === "system" ? item : undefined
  })
  createEffect(
    on(lastBrief, (item) => {
      clearTimeout(clearStartNote)
      setStartNote(item?.brief ?? null)
      if (item) clearStartNote = setTimeout(() => setStartNote(null), START_NOTE_MS)
    }),
  )
  const [listed, setListed] = createSignal<SessionList>({ entries: [], names: null })
  // The session the agent is running is not one to go back to; after a /clear its id comes with the next info.
  const notShown = (entry: SessionEntry) =>
    entry.ref.agent !== props.agent.id || entry.ref.id !== props.session.info?.id
  const unlisted = {
    list: () => props.sessions.list().then((list) => ({ ...list, entries: list.entries.filter(notShown) })),
    open: (entry: SessionEntry) => props.sessions.open(entry),
    manage: untrack(() => props.sessions.manage),
  }
  const recents = () => listed().entries.filter(notShown).slice(0, RECENT_ROWS)
  // The welcome screen goes when the first item arrives, and the prompt bar takes over what its input held. A mod
  // wrapping the prompt rebuilds it, and it comes back the same way. Read as a member, so each new input gets the latest.
  const heldDraft = untrack(() => props.draft) ?? { current: undefined }
  const [promptFilled, setPromptFilled] = createSignal(false)
  // The next session has no agent this one's prompt wrote to, and starts out of shell mode.
  onCleanup(() => {
    const draft = heldDraft.current
    if (draft)
      heldDraft.current = shellMode() && draft.text ? shellDraft(draft) : { text: draft.text, chips: draft.chips }
  })
  // The selected row of the welcome screen's recent sessions; null while the tile has the keys.
  const [recent, setRecent] = createSignal<number | null>(null)
  const loadRecents = () =>
    props.sessions
      .list()
      .then((list) => setListed({ ...list, entries: list.entries.slice(0, RECENT_ROWS + 1) }))
      .catch((error: unknown) => log.warn("recent sessions failed to load", String(error)))
  onMount(() => void loadRecents())
  const [sidebarWidth, setSidebarWidth] = createSignal(loadSidebarWidth())
  const [override, setOverride] = createSignal(overrideFor(settings.sidebar))
  createEffect(
    on(
      () => settings.sidebar,
      (value) => setOverride(overrideFor(value)),
      { defer: true },
    ),
  )
  // The agent's own commands (/model, /clear, /context) name no work unless the user's words follow them; a skill
  // or a custom command carries them, so it is titled.
  const runsBuiltin = (text: string) => untitledCommand(props.provider.commands(), text)
  const ownTitle = useSessionTitle(
    () => props.session,
    (prompt, cwd) => props.oneShot?.(prompt, cwd) ?? Promise.resolve(null),
    () => props.oneShot !== undefined && settings.sessionTitle === "yellowcode",
    untrack(() => props.readOnly ?? props.title),
    runsBuiltin,
  )
  // A name given with /rename (or the one the agent makes for a bare /rename) wins over both sources until a /clear.
  const [renamed, setRenamed] = createSignal<string | null>(null)
  const toAgentTitle = (title: string) => {
    if (props.caps.rename) props.onTitle?.(title)
  }
  let adoptTitleUntil = 0
  createEffect(
    on(
      () => props.session.conversation,
      () => {
        setRenamed(null)
        adoptTitleUntil = 0
      },
      { defer: true },
    ),
  )
  // Sent again once the session's id is known: claude takes a title only after it said the id, which can be after the
  // /rename. An agent that never says one takes it at once.
  createEffect(
    on(
      () => [renamed(), props.session.info?.id] as const,
      ([name]) => {
        if (name) toAgentTitle(name)
      },
    ),
  )
  createEffect(
    on(
      () => props.session.agentTitle,
      (text) => {
        if (Date.now() > adoptTitleUntil || !text) return
        adoptTitleUntil = 0
        setRenamed(text)
      },
      { defer: true },
    ),
  )
  createEffect(on(ownTitle, (next) => next && !renamed() && toAgentTitle(next.title), { defer: true }))
  // The agent's own title has no summary, so the sidebar shows the first message under it.
  const agentTitle = () => {
    const text = props.session.agentTitle
    return text === null ? null : { title: text, summary: "" }
  }
  // A resumed session shows the title it was listed under until the agent reports one, or a /clear starts over.
  const listedTitle = untrack(() => props.title) ?? null
  // claude carries a title over into the session a /clear starts, so YellowCode's own source shows only its own.
  // An agent that titles its own sessions shows its titles when YellowCode cannot make them.
  const sourceTitle = () =>
    props.readOnly ||
    (settings.sessionTitle === "yellowcode" && (props.caps.titles === "none" || props.oneShot !== undefined))
      ? ownTitle()
      : (agentTitle() ?? (props.session.conversation === 0 ? listedTitle : null))
  const title = () => {
    const name = renamed()
    return name ? { title: name, summary: sourceTitle()?.summary ?? "" } : sourceTitle()
  }
  createEffect(() => props.onShownTitle?.(title()?.title ?? ""))
  // A bare /rename for an agent that makes no name itself. False: there is nothing to make one from, or with.
  function nameByTitler(): boolean {
    const ask = props.oneShot
    const messages = props.session.items.flatMap((id) => {
      const item = props.session.byId[id]
      return item?.kind === "user" && !item.held && !runsBuiltin(item.text) ? [item.text] : []
    })
    if (!ask || messages.length === 0) {
      waitNotice("Type the name after /rename")
      return false
    }
    const asked = props.session.conversation
    void titleSession(messages, ask)
      .catch(() => null)
      .then((next) => {
        // A name for the conversation before a /clear would name the new one.
        if (asked !== props.session.conversation) return
        if (next) setRenamed(next.title)
        else waitNotice("Could not make a name · type one after /rename")
      })
    return true
  }
  const copyText = (text: string) =>
    writeClipboard(text, (copied) => !editorOpen() && renderer.copyToClipboardOSC52(copied))
  if (!untrack(() => props.readOnly)) {
    useModEvents(
      renderer,
      () => props.session,
      // From the session's own info, so a model alias resolving to its full name is not a change.
      () => (settings.model ?? props.session.info?.model) || null,
    )
    setAppBridge({
      copy: copyText,
      open: (target) => (/^[a-z][a-z0-9+.-]*:\/\//i.test(target) ? openUrl(target) : openFile(target)),
      // After the current key: a mod command inserting text runs before the prompt clears what was sent.
      insert: (text) =>
        queueMicrotask(() =>
          setFill((previous) => ({ draft: { text, chips: [] }, seq: (previous?.seq ?? 0) + 1, insert: true })),
        ),
      session: {
        agent: () => ({ id: props.agent.id, name: props.agent.name }),
        id: () => props.session.info?.id ?? null,
        model: () => settings.model ?? props.model(),
        mode: () =>
          modeOf(props.provider.modes(), props.session.permissionMode ?? props.firstInfo?.permissionMode ?? null),
        running: () => props.session.status === "running",
        asking: () => pendingAsk(props.session) !== null,
      },
      window: { away: () => userAway(renderer) },
    })
    onMount(() => setAppShown(true))
    // A paste goes to the focused element, the prompt; while a mod's pane has the focus it goes to the pane.
    function pasteToPane(event: PasteEvent): void {
      const pane = focusedPane()
      if (pane === null || dialog()) return
      event.preventDefault()
      event.stopPropagation()
      const sink = panePaste(pane)
      if (sink) guarded(ownerOf(pane), () => sink(decodePasteBytes(event.bytes)))
    }
    onMount(() => {
      renderer.keyInput.on("paste", pasteToPane)
      onCleanup(() => renderer.keyInput.off("paste", pasteToPane))
    })
    onCleanup(() => {
      setAppBridge(null)
      setAppShown(false)
    })
  }
  const flagged = untrack(() => props.readOnly)
    ? () => false
    : useAttention(
        renderer,
        () => props.session,
        () => settings.notifications,
        () => called(),
      )
  // While the agent works, the title turns a quarter circle, so a window in the background shows it is busy.
  const agentWorking = createMemo(() => !props.readOnly && attentionState(props.session).state === "working")
  const titleTick = useTicker(() => agentWorking() && animated(), TITLE_SPIN_MS)
  createEffect(() => {
    if (editorOpen()) return
    const mark = agentWorking() ? `${TITLE_SPIN[titleTick() % TITLE_SPIN.length]} ` : flagged() ? "(!) " : ""
    const text = `${mark}${windowTitle(title()?.title ?? "") || "YellowCode"}`
    try {
      renderer.setTerminalTitle(text)
    } catch (error) {
      log.warn("cannot set the window title", error)
    }
  })
  // A drag that starts on the sidebar edge is captured by whatever lies under the pointer at its first step,
  // so the resize follows drags that bubble up to the layout row.
  const [resizing, setResizing] = createSignal(false)
  // A width saved in a wider terminal still has to fit in half of this one.
  const narrow = () => dimensions().width < MIN_CHAT_WIDTH + SIDEBAR_MIN_WIDTH
  const [overlay, setOverlay] = createSignal(false)
  createEffect(on(narrow, () => setOverlay(false), { defer: true }))
  const layout = () => sidebarShown(dimensions().width, sidebarWidth(), override(), overlay())
  const shownWidth = () => layout().width
  const sidebar = () => layout().mode
  const besideSidebar = () => dimensions().width - (sidebar() === "docked" ? shownWidth() : 0)
  // A mod's pane, one per position. It never squeezes the chat below its minimum; without room it is not shown.
  const [paneDrag, setPaneDrag] = createSignal<{ pane: RegisteredPane; size: number } | null>(null)
  const paneSize = (pane: RegisteredPane, max: number, min: number) => {
    const drag = paneDrag()
    const size = drag?.pane === pane ? drag.size : pane.size()
    return max < min ? 0 : Math.min(max, Math.max(min, size))
  }
  const rightWidth = () => {
    const pane = shownPane("right")
    const size = pane ? paneSize(pane, besideSidebar() - MIN_CHAT_WIDTH - 1, PANE_MIN_WIDTH) : 0
    return size > 0 ? size + 1 : 0
  }
  const bottomHeight = () => {
    const pane = shownPane("bottom")
    const size = pane ? paneSize(pane, dimensions().height - MIN_CHAT_ROWS - 1, PANE_MIN_HEIGHT) : 0
    return size > 0 ? size + 1 : 0
  }
  const recentShown = () =>
    welcome() &&
    welcomeLayout(dimensions().width - rightWidth(), dimensions().height - bottomHeight(), recents().length).recent
  createEffect(() => {
    if (!recentShown()) setRecent(null)
  })
  const chatWidth = () => besideSidebar() - rightWidth()
  createEffect(() => {
    const placed = new Set([
      bottomHeight() > 0 ? shownPane("bottom")?.key : undefined,
      rightWidth() > 0 ? shownPane("right")?.key : undefined,
    ])
    setCrowded(
      new Set(
        modPanes()
          .filter((pane) => pane.visible() && !placed.has(pane.key))
          .map((pane) => pane.key),
      ),
    )
    const focusedKey = focusedPane()
    if (focusedKey !== null && !placed.has(focusedKey)) setFocusedPane(null)
  })
  const pending = createMemo(() => pendingAsk(props.session))
  // A question from the agent counts as a dialog for mods: a mod's dialog closes and new ones resolve as cancelled.
  createEffect(() => setAppDialogOpen(dialog() !== null || pending() !== null))
  createEffect(
    on(pending, (ask) => {
      if (!ask) return
      untrack(modDialog)?.close(null)
      // Enter in the palette would run a row behind the ask.
      if (["palette", "find"].includes(untrack(dialog)?.name ?? "")) setDialog(null)
    }),
  )
  createEffect(
    on(
      () => pending() !== null,
      () => setFocus("input"),
      { defer: true },
    ),
  )
  createEffect(() => {
    if (pending()) setAgentView(null)
  })
  const [heldWithdrawn, setHeldWithdrawn] = createSignal(false)
  createEffect(
    on(pending, (now, before) => {
      // Typing meant for the prompt goes on into an ask that just appeared, where a digit or Enter would answer it.
      // An ask that the user's own interrupt or Esc cancelled leaves nothing to hold.
      const withdrawn = before?.status === "cancelled" && !props.session.interrupting && !before.escCloses
      if (!now) {
        // The prompt is back after this; an ask that follows keeps the text until then.
        const typed = heldDraft.current?.text ? takeTyped() : takeTyped().trimStart()
        if (typed)
          queueMicrotask(() =>
            setFill((last) => ({ draft: { text: typed, chips: [] }, seq: (last?.seq ?? 0) + 1, insert: true })),
          )
      }
      if (!now && !withdrawn) return
      holdKeys(() => pending() !== null, !before)
      setHeldWithdrawn(withdrawn)
    }),
  )
  const [mcpFailure, setMcpFailure] = createSignal<string | null>(null)
  // The servers the session has now, else the ones that stand in for them.
  const shownServers = () => props.lists().mcp ?? props.firstServers ?? null
  const failedServers = new Set<string>()

  createEffect(() => {
    const lists = props.lists()
    for (const server of (props.caps.mcp.failNotice ? lists.mcp : lists.infoServers) ?? []) {
      if (server.state !== "failed") {
        failedServers.delete(server.name)
        continue
      }
      if (failedServers.has(server.name)) continue
      failedServers.add(server.name)
      if (untrack(sidebar) === "hidden") setMcpFailure(server.name)
    }
  })

  const userItems = () => itemsOf(props.session, "user")
  // The drafts of messages sent from here, by the index their user item will get, so a recalled message gets its chips
  // back. The text check skips a draft whose message never arrived.
  const drafts = new Map<number, { text: string; draft: Draft }>()
  // What was sent from here, by conversation: a /clear takes the chat's user rows, and ↑ still finds them, /clear too.
  const sent: { conversation: number; draft: Draft }[] = []
  const [cleared, setCleared] = createSignal<Draft[]>([])
  createEffect(
    on(
      () => props.session.conversation,
      (conversation) => {
        const done = sent.filter((entry) => entry.conversation < conversation)
        sent.splice(0, done.length)
        setCleared((before) => [...before, ...done.map((entry) => entry.draft)])
        drafts.clear()
        setMessageTo(null)
        setSelected(null)
        setAgentView(null)
        setFocus("input")
      },
      { defer: true },
    ),
  )
  const userDraft = (item: UserMessage, index: number) => {
    const draft = drafts.get(index)
    return draft?.text === item.text ? draft.draft : draftFromMessage(item.text, item.images, item.to ?? undefined)
  }
  // `!` commands are in it too, where they ran.
  const chatHistory = () => {
    let index = -1
    return props.session.items.flatMap((id) => {
      const item = props.session.byId[id]
      if (item?.kind === "tool" && item.local) return [draftFromMessage(`!${item.summary}`, [])]
      if (item?.kind !== "user") return []
      index++
      return [userDraft(item, index)]
    })
  }
  // A message sent after a /clear and still waiting is in both; the history skips repeats in a row.
  const history = () => [...cleared(), ...chatHistory()]

  // The user's own messages the agent has not taken in yet, `index` among all user messages.
  type WaitingMessage = { id: string; prompt: PromptId; index: number; draft: Draft }
  const waitingMessages = (): WaitingMessage[] =>
    userItems().flatMap((item, index) =>
      item.queue !== "queued" || !item.uuid || item.from || item.to
        ? []
        : [{ id: item.id, prompt: item.uuid, index, draft: userDraft(item, index) }],
    )
  // ↑ asks for each waiting message once; one the agent has taken in by then leaves ↑ to the history.
  const withdrawTried = new Set<PromptId>()
  const lastWaiting = () => waitingMessages().findLast(({ prompt }) => !withdrawTried.has(prompt)) ?? null
  const takeBack = async (message: WaitingMessage): Promise<boolean> => {
    withdrawTried.add(message.prompt)
    if (!(await props.onWithdraw?.(message.prompt))) return false
    const later = [...drafts].filter(([index]) => index > message.index)
    drafts.delete(message.index)
    for (const [index] of later) drafts.delete(index)
    for (const [index, draft] of later) drafts.set(index - 1, draft)
    return true
  }
  const editWaiting = async (message: WaitingMessage) => {
    const taken = await takeBack(message)
    if (taken) setFill((previous) => ({ draft: message.draft, seq: (previous?.seq ?? 0) + 1 }))
    return taken
  }
  const withdrawLast = () => {
    const waiting = props.onWithdraw && lastWaiting()
    if (!waiting) return false
    void editWaiting(waiting)
    return true
  }
  const selectedWaiting = () =>
    props.onWithdraw ? waitingMessages().find((message) => message.id === selected()) : undefined
  // Enter and x on a waiting message of the chat.
  const changeWaiting = async (message: WaitingMessage, change: "edit" | "remove") => {
    if (change === "edit" && promptFilled()) return waitNotice("Send or clear what the prompt holds first")
    const all = waitingMessages()
    const at = all.findIndex(({ id }) => id === message.id)
    const next = all[at + 1] ?? all[at - 1]
    if (change === "edit") {
      setMessageTo(null)
      setShellMode(false)
      setFocus("input")
    }
    if (!(await (change === "edit" ? editWaiting(message) : takeBack(message))))
      return waitNotice(`${called()} already has that message`)
    if (change === "edit" || focus() !== "chat") return
    if (next) setSelected(next.id)
    else setFocus("input")
  }
  // What can be done with a waiting message, after its "queued".
  const waitingHint = (id: string): string | null => {
    const item = props.session.byId[id]
    if (!props.onWithdraw || item?.kind !== "user" || item.queue !== "queued") return null
    const all = waitingMessages()
    if (!all.some((message) => message.id === id)) return null
    if (focus() === "chat") return selected() === id ? "enter edit · x remove" : null
    if (all.at(-1)?.id !== id || promptFilled()) return null
    return ["↑ edit", ...(all.length > 1 ? hinted("focus", "select") : [])].join(" · ")
  }

  const lastUser = createMemo(() => userItems().at(-1)?.id ?? null)
  createEffect(on(lastUser, () => setMcpFailure(null), { defer: true }))

  const [settingsProblem, setSettingsProblem] = createSignal(untrack(() => props.settingsProblem))
  // What the agent refused while a settings file problem was in view.
  let waiting: string | null = null
  // What the agent refused shows until the next Enter; a broken settings file stays past the Enter that leaves the
  // welcome screen (`previous` is undefined on the first run and null on that Enter).
  const refusalShown = () => settingsProblem() !== null && settingsProblem() === controlProblem()?.text
  createEffect(
    on(lastUser, (_, previous) => {
      if (previous || refusalShown()) setSettingsProblem(null)
    }),
  )
  createEffect(
    on(
      () => [
        settings.theme,
        settings.sidebar,
        settings.thinking,
        settings.sessionTitle,
        pickedMode(),
        settings.editor,
        settings.notifications,
      ],
      () => {
        waiting = null
        setSettingsProblem(null)
      },
      { defer: true },
    ),
  )
  createEffect(on(failedSaves, () => setSettingsProblem(SAVE_PROBLEM), { defer: true }))
  // A problem with the settings file stays in view (it may offer the backup); what the agent refused meanwhile waits
  // until it has gone.
  const fileProblemShown = () => {
    const shown = settingsProblem()
    return shown !== null && (shown === props.settingsProblem || shown === SAVE_PROBLEM)
  }
  createEffect(
    on(
      controlProblem,
      (problem, previous) => {
        if (problem && fileProblemShown()) waiting = problem.text
        else if (problem) setSettingsProblem(problem.text)
        // Taken back by the agent: the refused change came true after all.
        else if (previous && waiting === previous.text) waiting = null
        else if (previous && settingsProblem() === previous.text) setSettingsProblem(null)
      },
      { defer: true },
    ),
  )
  createEffect(
    on(settingsProblem, (shown) => {
      if (shown !== null || waiting === null) return
      const text = waiting
      waiting = null
      setSettingsProblem(text)
    }),
  )

  createEffect(on(() => settings.theme, setTheme, { defer: true }))

  createEffect(() => renderer.setBackgroundColor(theme.canvas))

  // The same map, with the new items in it, until the count of one already in it changes: every text reads its own.
  // Without images it stays empty.
  const imageCounts = forRows(
    createMemo((before: Map<string, number>) => {
      const images = new Map(itemsOf(props.session, "user").map((item) => [item.id, item.images.length]))
      if (before.size === 0 && ![...images.values()].some((count) => count > 0)) return before
      const now = imagesBefore(forWalk(props.session).items, (id) => images.get(id) ?? 0)
      if (before.size === 0) return now
      for (const [id, count] of now) if ((before.get(id) ?? count) !== count) return now
      for (const [id, count] of now) before.set(id, count)
      return before
    }, new Map()),
  )
  const imagesOf = (id: string) => imageCounts().get(id) ?? 0
  // A message's folds and references, worked out again only when its text, its open folds, the images before it or
  // the files its references may name change.
  type Parts = { markdown: string; open: string; images: number; epoch: number; ids: string[] }
  const messageParts = new Map<string, Parts>()
  const partsOf = (id: string, markdown: string) => {
    const open = Object.keys(expanded)
      .filter((key) => expanded[key] === true && key.startsWith(`${id}/fold/`))
      .join()
    const known = messageParts.get(id)
    const images = imagesOf(id)
    const epoch = refsEpoch()
    if (known?.markdown === markdown && known.open === open && known.images === images && known.epoch === epoch)
      return known.ids
    const ids = [...messageFolds(markdown, id, expanded), ...messageRefs(markdown, id, process.cwd(), images, expanded)]
    messageParts.set(id, { markdown, open, images, epoch, ids })
    return ids
  }
  const shownItems = () => itemsShown(props.session.items, props.session.rewound)
  const rows = createRows(() => props.session, expanded)
  // A selected row that folds into a run at its turn's end hands the selection to the run.
  createEffect(
    on(rows, (now) => {
      const id = untrack(selected)
      const run = now.find(
        (row) => row.kind === "run" && expanded[row.id] !== true && row.rows.some((inner) => holdsSelection(inner, id)),
      )
      if (run) setSelected(run.id)
    }),
  )
  // The rows' items in order: a hidden thought gives none, a group its own id and, while open, its calls and thoughts.
  const rowItems = () =>
    rows().flatMap((row) => {
      if (row.kind === "group") return [row.id].concat(expanded[row.id] === true ? row.members : [])
      return row.kind === "end" || row.kind === "rewound" ? [] : [row.id]
    })
  const selectableIds = () => {
    const messages = new Set(props.onWithdraw ? waitingMessages().map((message) => message.id) : [])
    return rowItems().flatMap((id) => {
      if (id.endsWith("/group") || id.endsWith("/run")) return [id]
      const item = props.session.byId[id]
      const own =
        item?.kind === "tool" ||
        (item?.kind === "thinking" && hasThinkingText(item)) ||
        overflowing[id] === true ||
        messages.has(id)
          ? [id]
          : []
      const parts = item?.kind === "text" ? partsOf(id, item.markdown) : []
      const labels = itemImages(item, process.cwd()).flatMap((image, index) =>
        hasImage(image) ? [labelId(id, index)] : [],
      )
      return own.concat(parts, labels)
    })
  }

  // Ctrl+F: the search in the chat.
  let lastInView: (() => string | null) | undefined
  const findOpen = createMemo(() => dialog()?.name === "find")
  const find = useFind({
    open: findOpen,
    session: () => props.session,
    rows,
    expanded,
    setExpanded: (id, open) => setExpanded(id, open),
    lastInView: () => lastInView?.() ?? null,
    onEarlier: () => (props.earlier ? props.onEarlier : undefined),
  })
  const openFind = () => {
    if (pending() || welcome() || dialog() !== null || agentView() !== null) return
    setDialog({ name: "find" })
  }

  // The image a `[Image N]` mention points at: image N of the latest user message before it that has one.
  const mentionedImages = (itemId: string, n: number) => {
    if (n < 1) return null
    const before = props.session.items.slice(0, props.session.items.indexOf(itemId))
    for (const id of before.toReversed()) {
      const item = props.session.byId[id]
      if (item?.kind === "user" && item.images.length >= n) return { images: item.images, index: n - 1 }
    }
    return null
  }

  const openRef = (id: string) => {
    const target = refTarget(id)
    const item = target && props.session.byId[target.itemId]
    if (!target || item?.kind !== "text") return
    const all = messageTargets(item.markdown, process.cwd(), imagesOf(target.itemId))
    const picked = all[target.index]
    if (!picked) return
    setSelected(id)
    if (picked.kind === "image") {
      const found = mentionedImages(target.itemId, picked.n)
      if (found) setDialog({ name: "image", ...found })
      return
    }
    if (isImagePath(picked.ref.path)) {
      const { path } = picked.ref
      const name = path.split("/").at(-1) ?? path
      setDialog({ name: "image", images: [{ name, mediaType: "", data: null, path }], index: 0 })
      return
    }
    const files = all.flatMap((entry, index) =>
      entry.kind === "file" && !isImagePath(entry.ref.path)
        ? [{ ref: entry.ref, id: refId(target.itemId, index) }]
        : [],
    )
    setDialog({
      name: "code",
      refs: files.map((file) => file.ref),
      ids: files.map((file) => file.id),
      index: files.findIndex((file) => file.id === id),
    })
  }
  const codeView = () => {
    const open = dialog()
    return open?.name === "code" ? open : null
  }
  const choiceKind = () => {
    const open = dialog()
    return open?.name === "choice" ? open.kind : null
  }
  const modelsQuery = () => {
    const open = dialog()
    return open?.name === "model" ? { text: open.query } : null
  }
  // A pick goes to the agent only when it changed what the knobs show. One the agent turns down goes back to what the
  // session runs.
  const toModel = (id: string | null) => {
    if (id === null || !props.knobs) return
    void props.knobs.setModel(modelRef(id)).then((picked) => {
      if (picked.ok) return
      setControlProblem({ text: picked.problem })
      const running = sessionModel()
      if (running) setKnobs({ model: running })
    })
  }
  // An agent that tells its models, model and effort as events has them in the session, and the knobs show them.
  createEffect(
    on(
      () => props.session.models,
      (groups) => {
        if (groups) setModelChoices(modelChoices(groups.flatMap((group) => group.models)))
      },
    ),
  )
  const sessionModel = () => {
    const ref = props.session.model
    if (ref === undefined || ref === null) return ref
    return ref.provider === null ? ref.id : providerModelId(ref.provider, ref.id)
  }
  createEffect(
    on(sessionModel, (id) => {
      if (id !== undefined) setKnobs({ model: id })
    }),
  )
  createEffect(
    on(
      () => props.session.effort,
      (effort) => {
        if (effort !== undefined) setKnobs({ effort })
      },
    ),
  )
  // A model of another provider, from Shift+←→: the next message switches to it.
  const [pendingModel, setPending] = createSignal<PickerModel | null>(null)
  // The running provider's models come from its own lists, the others' from the catalog: null while one is listed.
  const [catalogs, setCatalogs] = createSignal<ReadonlyMap<AgentKindId, ModelRow[] | null>>(new Map())
  const otherProviders = () => (props.models?.added() ?? []).filter(({ id }) => id !== props.agent.id)
  const readCatalogs = () => new Map(otherProviders().map(({ id }) => [id, props.models?.listed(id) ?? null]))
  const modelGroups = (lists: ReadonlyMap<AgentKindId, ModelRow[] | null>): PickerGroup[] => {
    const own = props.provider.models()
    const running: PickerGroup = {
      provider: props.agent.id,
      name: props.agent.name,
      models: modelIds().map((id) => pickerModel(props.agent.id, id, modelRef(id), own)),
    }
    return [
      running,
      ...otherProviders().map(({ id, name }) => {
        const known = lists.get(id)
        return {
          provider: id,
          name,
          models: known ? modelChoices(known).map((one) => pickerModel(id, one.id, one.ref, known)) : null,
        }
      }),
    ]
  }
  // What `@` lists above the files: the models a subagent can run on, favorites first, then the agents.
  const mentionables = (query: string): Mentionable[] => {
    const models = props.models
    if (!models || props.caps.clientTools === "none") return []
    const groups = modelGroups(readCatalogs())
    const names = new Map(groups.map((group) => [group.provider, group.name]))
    const all = groups.flatMap((group) => group.models ?? []).filter((one) => !isHidden(one.provider, one.ref))
    const choices = all.map((model) => ({ provider: { id: model.provider }, row: model, model }))
    const found = choices.filter(({ model }) => modelMatches(model, query))
    const favorite = ({ model }: (typeof choices)[number]) => isFavorite(model.provider, model.ref)
    const shown = [...found.filter(favorite), ...found.filter((one) => !favorite(one))].slice(0, MENTION_MODELS)
    const needle = query.trim().toLowerCase()
    return [
      ...shown.map((choice) => ({
        name: mentionName(choice, choices),
        note: [names.get(choice.model.provider), choice.model.ref.provider].filter(Boolean).join(" · "),
      })),
      ...models
        .agents()
        .filter((one) => one.name.toLowerCase().includes(needle))
        .map((one) => ({ name: one.name, note: one.description })),
    ]
  }
  const promptProvider = createMemo((): InputProvider => ({ ...props.provider, mentionables }))
  // As the picker opens, a provider the catalog has no list of, or one listed by another version, is listed again.
  const openModels = (query = "") => {
    listCatalogs()
    setDialog({ name: "model", query })
  }
  const openList = (name: StatusList, back = false) => {
    if (name === "agents") listCatalogs()
    if (name === "permissions") props.permissions?.refresh()
    setDialog({ name, back })
  }
  const closeList = () => {
    const open = dialog()
    const back = open !== null && "back" in open && open.back
    setDialog(back ? { name: "settings", tab: "status", row: open.name } : null)
  }
  const canRunAgents = () => props.models !== undefined && props.caps.clientTools !== "none"
  const subagentFact = () => {
    if (!props.models || !canRunAgents()) return undefined
    const idle = props.models.defined() - props.models.agents().length
    return { count: props.models.defined(), problem: idle > 0 ? `${idle} without a model` : "" }
  }
  const memoryFact = () => {
    if (settings.memory !== "on" || props.memoryFolder === undefined) return undefined
    const count = listMemories(props.memoryFolder).length
    return { count, problem: count >= NEAR_FULL ? `near its limit of ${MAX_MEMORIES}` : "" }
  }
  const listsRules = () => props.caps.lists.includes("rules") && props.permissions !== undefined
  const settingsAgent = (): SettingsAgent => ({
    id: props.agent.id,
    name: props.agent.name,
    caps: props.caps,
    makesTitles: props.oneShot !== undefined,
  })
  const listCatalogs = () => {
    const lists = readCatalogs()
    setCatalogs(lists)
    for (const id of lists.keys())
      void props.models
        ?.ensure(id)
        .then(() => setCatalogs((now) => new Map(now).set(id, props.models?.listed(id) ?? [])))
  }
  const currentModel = () => {
    const id = settings.model ?? props.model()
    return id === null ? null : { provider: props.agent.id, id }
  }
  // A model of the running provider switches in place; another provider's starts a new session on it, which the
  // conversation moves to as text. A message sent on a pending choice asks first.
  const chooseModel = (model: PickerModel, first: Submission | null = null): boolean => {
    if (model.provider === props.agent.id) {
      setPending(null)
      toModel(pickModel(model.id))
      return true
    }
    const models = props.models
    if (!models) return false
    const start = (handoff: Handoff | null) => {
      setPending(null)
      models.start(model.provider, model.ref, first, handoff)
    }
    if (userItems().every((item) => item?.kind === "user" && item.held)) {
      start(null)
      return true
    }
    const carried = models.carry(model.provider, model.ref)
    if (!carried.ok) {
      setControlProblem({ text: carried.problem })
      return false
    }
    if (!first) {
      start(carried.handoff)
      return true
    }
    void models.confirm(model.provider, model.ref, carried.handoff).then((yes) => {
      if (yes) start(carried.handoff)
      else refill(first.draft)
    })
    return true
  }
  // Another provider's model waits as the pending choice until a message is sent.
  const stepModel = (step: 1 | -1) => {
    const walk = modelWalk(modelGroups(readCatalogs()))
    const now = pendingModel() ?? currentModel()
    const at = walk.findIndex((one) => now !== null && isModelOf(one, now))
    const next = walk[at === -1 ? 0 : (at + step + walk.length) % walk.length]
    if (!next) return
    if (next.provider === props.agent.id) {
      setPending(null)
      toModel(pickModel(next.id))
    } else setPending(next)
  }
  const pendingText = () => {
    const model = pendingModel()
    if (!model) return null
    const name = props.models?.added().find(({ id }) => id === model.provider)?.name ?? model.provider
    return `${model.label} · ${name}`
  }
  // The levels of the model the session uses; `levels` leaves out the ones the agent sets from a message.
  const efforts = () => effortsOf(props.provider.models(), settings.model ?? props.model())
  const levels = () => efforts().filter((level) => level.message === undefined)
  const toEffort = (level: EffortId | null) => {
    if (level === null || !props.caps.effort) return
    void knobTaken(props.knobs?.setEffort(level)).then((taken) => {
      // Shows again what the session still runs with.
      const effort = props.session.effort
      if (!taken && effort !== undefined) setKnobs({ effort })
    })
  }
  // The Config tab saves these; the running session takes them too.
  createEffect(
    on(
      () => settings.thinking,
      (thinking) => {
        if (props.caps.thinking) void knobTaken(props.knobs?.setThinking(thinking !== "hidden"))
      },
      { defer: true },
    ),
  )
  createEffect(
    on(
      pickedMode,
      (picked) => {
        if (picked?.agent === props.agent.id && picked.mode !== null) void knobTaken(props.knobs?.setMode(picked.mode))
      },
      { defer: true },
    ),
  )
  // A knob command with a value YellowCode knows picks it here. Any other value goes on to the agent's own command, and
  // where the agent has none, YellowCode's own /model and /effort say why instead.
  // YellowCode's own commands, knobs and mod commands run in the session they are typed in.
  // /timeline is the unlisted second name of /rewind.
  const ownCommand = (name: string) =>
    OWN_COMMANDS.some((own) => own.name === name) ||
    name === "timeline" ||
    OWN_KNOBS[name] !== undefined ||
    props.provider.knob(name) !== null ||
    findModCommand(props.provider.commands(), name) !== undefined
  const typedKnob = (name: string, value: string): boolean => {
    const agentKnob = props.provider.knob(name)
    const knob = agentKnob ?? OWN_KNOBS[name]
    if (!props.knobs || knob === undefined) return false
    if (knob === "effort" && !props.caps.effort) return false
    const untaken = (problem: string) => {
      if (agentKnob !== null) return false
      waitNotice(problem)
      return true
    }
    // A model without effort levels: the agent's own command says so.
    if (knob === "effort" && settings.effort === null) return untaken("This model has no effort levels")
    if (knob === "model") {
      if (!value) {
        openModels()
        return true
      }
      const named = modelsNamed(modelGroups(readCatalogs()), value)
      const [only] = named
      if (named.length > 1) openModels(value)
      else if (only) chooseModel(only)
      else return untaken(`No added provider has a model ${value}`)
      return true
    }
    if (!value) {
      setDialog({ name: "choice", kind: knob })
      return true
    }
    const level = levels().find((known) => known.id === value.toLowerCase())
    if (!level) return untaken(`${props.agent.name} has no effort ${value} for this model`)
    toEffort(pickEffort(level.id))
    return true
  }

  const imageView = () => {
    const open = dialog()
    return open?.name === "image" ? open : null
  }
  const openImage = (id: string) => {
    const target = labelTarget(id)
    if (!target) return
    const all = itemImages(props.session.byId[target.itemId], process.cwd())
    const label = all[target.index]
    if (!label || !hasImage(label)) return
    // A missing file has nothing to show, so the view skips it.
    const images = all.filter(hasImage)
    setSelected(id)
    setDialog({ name: "image", images, index: images.indexOf(label) })
  }

  const toggle = (id: string) => {
    setSelected(id)
    setExpanded(id, (open) => !open)
  }

  const isAgentRow = (id: string) => {
    const item = props.session.byId[id]
    return item?.kind === "tool" && (isAgentCall(item) || isWorkflowCall(item))
  }

  const openAgentView = (id: string) => {
    if (!pending()) setAgentView(id)
  }

  const toggleAgentView = () => {
    if (agentView() !== null) {
      setAgentView(null)
      return
    }
    const top = topNodes(props.session)
    const target = top.findLast((node) => node.state === "running") ?? top.at(-1)
    if (target) openAgentView(target.id)
    else openShells()
  }

  const shellCount = createMemo(() => runningShellCount(props.session))
  createEffect(() => {
    if (focus() === "shells" && (shellCount() === 0 || pending())) setFocus("input")
  })
  const openShells = () => {
    const first = shellTasks(props.session)[0]
    if (!first) return
    setFocus("input")
    openAgentView(shellNodeId(first.id))
  }

  const children = createMemo(() => childNodes(props.children?.list() ?? [], topNodes(props.session).length))
  // Agents the resumed conversation left unfinished stay in the panel until closed there.
  const [closedUnfinished, setClosedUnfinished] = createSignal<ReadonlySet<string>>(new Set())
  const unfinishedCloses = (node: TreeNode) =>
    node.state !== "running" && props.session.unfinished.includes(node.id) && !closedUnfinished().has(node.id)
  const panel = createMemo(() =>
    pending() ? [] : panelNodes(props.session, children()).filter((node) => !closedUnfinished().has(node.id)),
  )
  const [panelPick, setPanelPick] = createSignal<string | null>(null)
  const panelShown = () => shownNodes(panel(), focus() === "panel" ? panelPick() : null)
  const panelIds = () => panelShown().map((node) => node.id)
  const docked = createMemo(() => new Set(panelShown().flatMap((node) => (node.state === "running" ? [node.id] : []))))
  const panelSelected = () => {
    if (focus() !== "panel") return null
    const ids = panelIds()
    const pick = panelPick()
    return pick !== null && ids.includes(pick) ? pick : (ids[0] ?? null)
  }
  createEffect(() => {
    if (focus() === "panel" && panel().length === 0) setFocus("input")
  })
  const enterPanel = () => {
    const first = panelIds()[0]
    if (!first) return
    setPanelPick(first)
    setFocus("panel")
  }
  const takesMessages = () => props.caps.features.includes("agentMessages")
  // Starts a message to an agent, or says why it cannot be. Both the panel and the agent view come here.
  const startMessage = (id: string): string | null => {
    const child = children().find((entry) => entry.id === id)
    if (child) {
      if (!childTakes(child)) return `${child.name} is ${childWord(child)}; it cannot take messages`
      setMessageTo({ id, name: child.name })
      setAgentView(null)
      setFocus("input")
      return null
    }
    if (!takesMessages()) return null
    const tool = props.session.byId[id]
    const node = topNodes(props.session).find((entry) => entry.id === id)
    if (!node || node.kind !== "agent" || tool?.kind !== "tool") return null
    if (!live()) return SAVED_NOTICE
    if (!messageable(props.session, node)) return `${node.name} was stopped; it cannot take messages`
    const taskId = taskIdOf(props.session, node)
    if (!taskId) return null
    setMessageTo({ id: taskId, name: node.name })
    setAgentView(null)
    setFocus("input")
    return null
  }
  const closePanelNode = (id: string) => {
    const node = panel().find((entry) => entry.id === id)
    const childId = node ? childIdOf(node) : null
    if (node && unfinishedCloses(node)) setClosedUnfinished((closed) => new Set([...closed, id]))
    else if (node && childId && childCloses(node)) void props.children?.close(childId)
  }
  const openFromPanel = (id: string) => {
    setFocus("input")
    openAgentView(id)
  }
  const panelKey = (name: string | undefined) => {
    const ids = panelIds()
    const at = ids.indexOf(panelSelected() ?? "")
    if (name === "up") {
      if (at <= 0) setFocus(shellCount() > 0 ? "shells" : "input")
      else setPanelPick(ids[at - 1] ?? null)
    } else if (name === "down") setPanelPick(ids[Math.min(at + 1, ids.length - 1)] ?? null)
    else if (name === "return") {
      const id = panelSelected()
      if (id) openFromPanel(id)
    }
  }

  const jumpDown = () => scroll?.scrollTo(scroll.scrollHeight)

  const moveSelection = (step: 1 | -1) => {
    const ids = selectableIds()
    if (ids.length === 0) return
    const current = ids.indexOf(selected() ?? "")
    const next = current === -1 ? ids.length - 1 : Math.min(ids.length - 1, Math.max(0, current + step))
    setSelected(ids[next] ?? null)
  }

  const interruptible = () =>
    props.onInterrupt !== undefined && props.session.turn !== null && !props.session.interrupting
  // The hint waits until a foreground command or agent has run a few seconds as a task.
  const foreground = () => (props.caps.backgroundNow ? foregroundTasks(props.session) : [])
  const backgroundTick = useTicker(() => foreground().length > 0, 500)
  const backgroundable = () => {
    backgroundTick()
    const now = Date.now()
    return foreground().some((task) => task.startedAt !== null && now - task.startedAt >= BACKGROUND_HINT_MS)
  }
  // Ctrl+C interrupts once per turn, so an agent that refuses the interrupt can still be quit; Esc can try again.
  let interruptedByCtrlC = false
  createEffect(
    on(
      () => props.session.turn,
      (turn) => {
        if (turn === null) interruptedByCtrlC = false
      },
    ),
  )

  const waitingFor = () => props.limitWait?.waiting() ?? null

  // The first Ctrl+C only warns, so a stray press does not end the session.
  const [quitArmed, setQuitArmed] = createSignal(false)
  let disarm: ReturnType<typeof setTimeout> | undefined
  const pressQuit = () => {
    if (quitArmed()) return props.onQuit()
    setQuitArmed(true)
    clearTimeout(disarm)
    disarm = setTimeout(() => setQuitArmed(false), QUIT_WINDOW)
  }
  onCleanup(() => clearTimeout(disarm))

  // Esc on an empty idle prompt arms the rewind; a second Esc within the window opens it.
  const [rewindArmed, setRewindArmed] = createSignal(false)
  let disarmRewind: ReturnType<typeof setTimeout> | undefined
  // No rewind while a turn runs, one the agent started by itself included.
  const canRewind = () =>
    props.rewind !== undefined &&
    props.session.status !== "running" &&
    !pending() &&
    shownItems().some((id) => props.session.byId[id]?.kind === "user")
  const [rewindNote, setRewindNote] = createSignal<string | null>(null)
  let clearRewindNote: ReturnType<typeof setTimeout> | undefined
  onCleanup(() => clearTimeout(clearRewindNote))
  let previewing = false
  const exportText = () =>
    conversationMarkdown(props.session, {
      title: title()?.title || "Conversation",
      model: modelName(settings.model ?? props.model() ?? ""),
      cwd: process.cwd(),
      date: new Date(),
      agent: called(),
    })
  const exportTo = async (name: string, replace: boolean) => {
    setDialog(null)
    const path = resolve(process.cwd(), name)
    if (!replace && existsSync(path)) return waitNotice(`${name} exists, nothing saved`)
    try {
      await Bun.write(path, exportText())
      waitNotice(`Exported to ${relative(path, process.cwd())}`)
    } catch (error) {
      waitNotice(`Could not save ${name}: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
  const exportToClipboard = async () => {
    setDialog(null)
    const copied = await copyText(exportText())
    waitNotice(copied ? "Conversation copied" : "Could not copy the conversation")
  }
  const reportVersions = async (info: SessionInfo | null) => {
    const installed = props.agents ? (props.agents.installed() ?? (await props.agents.detect())) : []
    return (props.agents?.known ?? [props.agent]).map(({ id, name }) => ({
      name,
      version:
        (id === props.agent.id ? info?.cliVersion : undefined) ??
        installed.find((choice) => choice.id === id)?.version ??
        null,
    }))
  }
  // ctrl+o shows the copied report.
  let copiedReport = ""
  const copyReport = async () => {
    const info = currentInfo(props.session, props.firstInfo ?? null)
    const servers = shownServers() ?? []
    // What the session loaded, where the provider says it; its own built-in ones are left out.
    const plugins = (info?.plugins ?? []).filter((plugin) => !plugin.source?.endsWith("@builtin"))
    const mode = props.session.permissionMode ?? props.firstInfo?.permissionMode ?? null
    const text = reportMarkdown({
      environment: [...hostFacts(await reportVersions(info)), ...terminalFacts(renderer.capabilities)],
      settings: [
        ...settingsFacts(
          settings,
          { id: props.agent.id, name: props.agent.name, modes: props.provider.modes() },
          props.agents?.known ?? [props.agent],
          settingsProblem(),
        ),
        folderFact(process.cwd()),
      ],
      session: [
        ["Model", modelName(settings.model ?? props.model() ?? "")],
        ["Effort", settings.effort],
        ["Permission mode", mode === null ? null : modeLabel(props.provider.modes(), mode)],
        ["Skills", String(props.provider.skills()?.length ?? 0)],
        ["Tools", info ? String(info.tools.length) : null],
        ["File rewind", fileRewindFact(props.rewind?.offReason?.())],
      ],
      extensions: [
        ["MCP", namesWithCount(servers.map((server) => server.name))],
        sharedSessionFact(props.shared?.()),
        ["Plugins", namesWithCount(plugins.map((plugin) => plugin.name))],
      ],
      log: logTail(50),
    })
    const copied = await copyText(text)
    copiedReport = copied ? text : ""
    waitNotice(copied ? [REPORT_COPIED, ...hinted("report", "view")].join(" · ") : "Could not copy the report")
  }
  const busy = () =>
    props.rewind !== undefined && props.replay === null && !props.readOnly && props.session.status === "running"
  // A side question goes to a copy of the session the agent does not keep; the conversation never sees it.
  const [side, setSide] = createSignal<SideTurn[] | null>(null)
  const askNext = (question: string, earlier: SideTurn[]) => {
    const asked: SideTurn = { question, answer: undefined }
    setSide([...earlier, asked])
    void askSide(question, earlier).then((said) => {
      // Nothing but blanks would leave the question with an empty space under it.
      if (said !== null && !said.trim()) log.warn("a side question got an empty answer")
      const answer = said?.trim() ? said : null
      setSide((shown) => shown?.map((turn) => (turn === asked ? { question, answer } : turn)) ?? null)
    })
  }
  const sideQuestion = (question: string): boolean => {
    if (!question) {
      waitNotice("Type the question after /btw")
      return false
    }
    if (!props.oneShot || props.replay !== null || props.readOnly || !sideRef()) {
      waitNotice(props.readOnly ? SAVED_NOTICE : `Not available with ${props.agent.name} yet`)
      return false
    }
    // The prompt clears first; the band takes its place after.
    queueMicrotask(() => {
      askNext(question, [])
      setDialog({ name: "btw" })
    })
    return true
  }
  const closeSide = () => {
    setSide(null)
    if (dialog()?.name === "btw") setDialog(null)
  }
  // The id the session reports, which a /clear changes, else the one the agent started with.
  const sideRef = (): SessionRef | null => {
    const id = props.session.info?.id
    return id ? { agent: props.agent.id, id } : (props.sessionRef?.() ?? null)
  }
  const askSide = (question: string, earlier: SideTurn[]): Promise<string | null> => {
    const from = sideRef()
    const model = settings.model ?? props.model()
    if (!props.oneShot || !from) return Promise.resolve(null)
    return props.oneShot(sidePrompt(question, earlier), process.cwd(), {
      from,
      model: model ? modelRef(model) : null,
      timeoutMs: SIDE_MS,
    })
  }
  const waitNotice = (text = `Rewind waits until ${props.agent.name} is idle`) => {
    setRewindNote(text)
    clearTimeout(clearRewindNote)
    clearRewindNote = setTimeout(() => setRewindNote(null), NOTE_MS)
  }
  const [toast, setToast] = createSignal<string | null>(null)
  let clearToast: ReturnType<typeof setTimeout> | undefined
  onCleanup(() => clearTimeout(clearToast))
  const showToast = (text: string) => {
    setToast(text)
    clearTimeout(clearToast)
    clearToast = setTimeout(() => setToast(null), TOAST_MS)
  }
  const copySelection = (selection: Selection) => {
    const text = selection.getSelectedText()
    if (!text.trim()) return
    void copyText(text).then((copied) => {
      if (!copied) return waitNotice("Could not copy the selection")
      showToast("Copied")
    })
  }
  renderer.on(CliRenderEvents.SELECTION, copySelection)
  onCleanup(() => renderer.off(CliRenderEvents.SELECTION, copySelection))
  // A timeline opened while the agent worked has no file changes yet; once the turn ends it opens again with them.
  let timelineWhileBusy = false
  createEffect(
    on(busy, (running) => {
      if (untrack(dialog)?.name !== "rewind") return
      if (!running) {
        if (!timelineWhileBusy) return
        timelineWhileBusy = false
        const from = timelineFrom
        setDialog(null)
        void openRewind(from)
        return
      }
      setDialog(null)
      waitNotice()
    }),
  )
  const changesOpen = () => {
    const open = dialog()
    return open?.name === "changes" ? open : null
  }
  const changes = useChanges(
    () => props.changes,
    () => props.session,
    () => sidebar() !== "hidden" && !welcome() && changesOpen() === null,
  )
  const changedFiles = createMemo(() => {
    const [state, source] = [changes.uncommitted(), props.changes]
    return state && source ? uncommittedRows(state, process.cwd(), source) : []
  })
  const sidebarChanges = () => ({
    files: changedFiles(),
    onOpen: (path: string | null) => openChanges({ view: "uncommitted", path: path ?? undefined }),
  })
  // Notes on lines of diffs, until they go to the prompt.
  const [notes, setNotes] = createSignal<Note[]>([])
  // The latest turn, or what git has before there is one.
  const openChanges = (start?: ChangesStart): boolean => {
    if (!props.changes) {
      waitNotice(props.readOnly ? SAVED_NOTICE : `Not available with ${props.agent.name}`)
      return false
    }
    if (pending()) return false
    const prompted = shownItems().some((id) => props.session.byId[id]?.kind === "user")
    setDialog({ name: "changes", start: start ?? { view: prompted ? "turn" : "uncommitted" } })
    return true
  }
  // Where the chat was when the timeline opened; Esc goes back there.
  let timelineFrom: number | null = null
  const openTimeline = (
    extras: RewindExtras | null,
    late: Promise<RewindExtras | null> | null,
    from?: number | null,
  ) => {
    timelineFrom = from ?? scroll?.scrollTop ?? null
    setDialog({ name: "rewind", extras, late })
  }
  const closeTimeline = () => {
    timelineWhileBusy = false
    if (timelineFrom !== null) scroll?.scrollTo(timelineFrom)
    timelineFrom = null
    setDialog(null)
  }
  const openRewind = async (from?: number | null) => {
    setRewindArmed(false)
    const rewind = props.rewind
    const prompts = shownItems().some((id) => props.session.byId[id]?.kind === "user")
    if (rewind && !prompts) return waitNotice("Nothing to rewind")
    if (!rewind || pending() || previewing || dialog() !== null) return
    // While the agent works the list still opens; only rewinding waits.
    if (busy() || rewind.working?.() || !canRewind()) {
      timelineWhileBusy = busy()
      return openTimeline(null, null, from)
    }
    previewing = true
    // The dialog opens on the newest prompt an earlier rewind did not hide.
    const users = userItems()
    const hidden = users.findIndex((item) => item?.id === props.session.rewound?.userId)
    const newest = (hidden === -1 ? users.length : hidden) - 1
    const working = rewind.preview(props.session, newest).catch((error: unknown) => {
      log.warn("rewind preview failed", String(error))
      return null
    })
    const extras = await within(working, PREVIEW_MS).finally(() => {
      previewing = false
    })
    if (extras === undefined) log.warn("rewind preview too slow", { ms: PREVIEW_MS })
    // Something may have opened while the preview was worked out.
    if (dialog() === null && !pending()) openTimeline(extras ?? null, extras === undefined ? working : null, from)
  }
  const pressEscape = () => {
    if (shellRunning()) {
      props.onShellStop?.()
      return
    }
    if (shellMode()) {
      setShellMode(false)
      return
    }
    if (messageTo()) {
      setMessageTo(null)
      return
    }
    if (!canRewind()) return
    if (rewindArmed()) {
      void openRewind()
      return
    }
    setRewindArmed(true)
    clearTimeout(disarmRewind)
    disarmRewind = setTimeout(() => setRewindArmed(false), QUIT_WINDOW)
  }
  onCleanup(() => clearTimeout(disarmRewind))
  const rewind = async (rewound: Rewound, seen: string[]): Promise<RewindRecheck | null> => {
    if (busy()) {
      waitNotice()
      return null
    }
    if (props.rewind?.working?.()) {
      waitNotice("Rewind waits until the files are back")
      return null
    }
    timelineFrom = null
    const index = userItems().findIndex((item) => item.id === rewound.userId)
    const user = userItems()[index]
    const draft = user ? userDraft(user, index) : undefined
    const answer = await props.rewind?.onRewind(rewound, seen)
    // Typed meanwhile, the draft stays.
    if (draft && answer === true) setFill((previous) => ({ draft, seq: (previous?.seq ?? 0) + 1, ifEmpty: true }))
    return typeof answer === "object" ? answer : null
  }
  const forkFrom = (userId: string) => {
    const index = userItems().findIndex((item) => item.id === userId)
    const user = userItems()[index]
    if (!user?.uuid) return waitNotice("This prompt cannot be copied from")
    closeTimeline()
    props.onFork?.({
      title: title()?.title ?? "",
      typed: null,
      at: { prompt: user.uuid, draft: userDraft(user, index) },
    })
  }
  const redo = () => {
    if (!props.session.rewound) return waitNotice("Nothing to redo")
    props.rewind?.onRedo()
  }

  const sendToBackground = () =>
    void props.tasks?.background().then((done) => {
      if (!done.ok) setControlProblem({ text: done.problem })
    })
  const toggleSidebar = () => {
    if (narrow()) setOverlay(!overlay())
    else setOverride(sidebar() === "hidden" ? "open" : "closed")
  }
  const moveEffort = (by: 1 | -1) => {
    if (props.caps.effort)
      toEffort(
        stepEffort(
          levels().map((level) => level.id),
          by,
        ),
      )
  }
  const switchUltracode = () => {
    const ultracode = toggleUltracode()
    void knobTaken(props.knobs?.setExtraEffort(ultracode)).then((taken) => {
      if (!taken) setKnobs({ ultracode: !ultracode })
    })
  }
  const toNextMode = () => {
    const next = nextMode(props.provider.modes(), props.session.permissionMode)
    if (props.knobs && !ended() && next !== null) chooseMode(next)
  }

  const pageChat = (key: KeyEvent): boolean => {
    const page = pressed("page-up", key) ? -1 : pressed("page-down", key) ? 1 : null
    // An open suggestion list pages itself.
    if (page === null || listOpen() || welcome() || !scroll) return false
    key.preventDefault()
    pageScroll(scroll, page)
    return true
  }

  // Who gets a key: an open dialog takes every one, and Ctrl+C is its Esc. While the agent asks, the keys are the
  // ask's, and the app keeps the ones that move around the chat or stop or background what runs. A focused mod pane
  // takes all but the mods' shortcuts. Registered before any ask view mounts, so stopPropagation keeps these keys from
  // an open ask.
  useKeyboard((key) => {
    // Only two Escapes in a row open the rewind; any other key in between starts over.
    if (key.name !== "escape") setRewindArmed(false)
    // A focused mod pane gets what was typed, so only a key with a modifier is renamed for it.
    if (key.ctrl || key.meta || key.super || focusedPane() === null || dialog()) nameByPosition(key)
    if (heldKey(key)) {
      key.preventDefault()
      key.stopPropagation()
      return
    }
    // A focused mod pane takes every key but the shortcuts mods registered, even while the agent asks something: keys
    // typed for the pane must not answer the ask. Other mods' shortcuts wait for the answer, as they do outside a pane.
    // The leave-pane key, a click on the chat or the pane's own key leaves it.
    const pane = focusedPane()
    if (pane !== null && !dialog()) {
      key.preventDefault()
      key.stopPropagation()
      if (pressed("leave-pane", key)) {
        setFocusedPane(null)
        return
      }
      const owner = ownerOf(pane)
      const shortcut = modKeys().find(
        (entry) => (entry.mod === owner || (entry.when !== "pane" && !pending())) && matches(entry.binding, key),
      )
      if (shortcut) void shortcut.run()
      else sendPaneKey(pane, key)
      return
    }
    if (key.ctrl && key.name === "c" && shellRunning()) {
      key.preventDefault()
      key.stopPropagation()
      props.onShellStop?.()
      return
    }
    if (key.ctrl && key.name === "c") {
      // A turn the user started is interrupted first, whatever is open; the draft stays. A turn the agent started on
      // its own (Esc interrupts it) is not what the user meant to stop, so Ctrl+C clears or quits there.
      if (interruptible() && props.session.turn === "user" && !interruptedByCtrlC) {
        interruptedByCtrlC = true
        key.preventDefault()
        key.stopPropagation()
        props.onInterrupt?.()
        return
      }
      // The dialog reads it as Esc, so it closes and no quit arms behind it.
      if (dialog()) {
        Object.assign(key, { name: "escape", ctrl: false, sequence: "\x1b" })
        return
      }
      // A focused prompt takes it: it clears its text, or calls pressQuit when empty.
      if (input().focused && !pending()) return
      key.stopPropagation()
      pressQuit()
      return
    }
    if (dialog()) return
    if (pressed("background", key) && foreground().length > 0) {
      key.preventDefault()
      key.stopPropagation()
      sendToBackground()
      return
    }
    const modKey = !pending() && modKeys().find((entry) => entry.when !== "pane" && matches(entry.binding, key))
    if (modKey) {
      key.preventDefault()
      key.stopPropagation()
      void modKey.run()
      return
    }
    if (pressed("report", key) && copiedReport && !pending()) {
      key.preventDefault()
      key.stopPropagation()
      setDialog({ name: "code", refs: [{ path: "report.md", text: copiedReport }], ids: [], index: 0 })
      return
    }
    if (pressed("agents", key)) {
      key.preventDefault()
      key.stopPropagation()
      // The welcome screen has no agent view.
      if (!pending() && !welcome()) toggleAgentView()
      return
    }
    if (pressed("palette", key) && !pending() && agentView() === null) {
      key.preventDefault()
      key.stopPropagation()
      openPalette()
      return
    }
    if (agentView() !== null) return
    if (pressed("search", key) && !pending() && !welcome()) {
      key.preventDefault()
      key.stopPropagation()
      openFind()
      return
    }
    const row = recent()
    if (row !== null) {
      // ↑ and Esc give the tile its focus back within this event, so no key may go on to it.
      key.stopPropagation()
      key.preventDefault()
      if (key.ctrl || key.meta || key.shift) return
      if (key.name === "up") setRecent(row === 0 ? null : row - 1)
      else if (key.name === "down") setRecent(Math.min(row + 1, recents().length - 1))
      else if (key.name === "escape") setRecent(null)
      else if (key.name === "return") {
        const entry = recents()[row]
        if (entry) props.sessions.open(entry)
      }
      return
    }
    if (pressed("sidebar", key)) {
      key.preventDefault()
      key.stopPropagation()
      if (!welcome()) toggleSidebar()
      return
    }
    if (pressed("changes", key)) {
      key.preventDefault()
      key.stopPropagation()
      if (!pending()) openChanges()
      return
    }
    if (sidebar() === "overlay" && (key.name === "escape" || key.sequence.startsWith("\x1b\x1b"))) {
      key.preventDefault()
      key.stopPropagation()
      setOverlay(false)
      return
    }
    const asked = pending()
    if (asked) {
      // The plan band scrolls the plan with these keys.
      if (asked.toolKind !== "plan") pageChat(key)
      return
    }
    // An Esc read together with the next sequence (a second Esc, a focus or mouse report) parses as one meta key.
    if (
      (focus() === "panel" || focus() === "shells") &&
      (key.name === "escape" || key.sequence.startsWith("\x1b\x1b"))
    ) {
      key.preventDefault()
      key.stopPropagation()
      setFocus("input")
      return
    }
    if (focus() === "panel" && !key.ctrl && !key.meta && !key.shift && key.name === "c") {
      key.preventDefault()
      key.stopPropagation()
      const id = panelSelected()
      if (id) closePanelNode(id)
      return
    }
    if (focus() === "panel" && !key.ctrl && !key.meta && !key.shift && key.name === "m") {
      key.preventDefault()
      key.stopPropagation()
      const id = panelSelected()
      const why = id ? startMessage(id) : null
      if (why) waitNotice(why)
      return
    }
    if (
      focus() === "panel" &&
      !key.ctrl &&
      !key.meta &&
      !key.shift &&
      (key.name === "up" || key.name === "down" || key.name === "return")
    ) {
      key.preventDefault()
      key.stopPropagation()
      panelKey(key.name)
      return
    }
    if (
      focus() === "shells" &&
      !key.ctrl &&
      !key.meta &&
      !key.shift &&
      (key.name === "up" || key.name === "down" || key.name === "return")
    ) {
      key.preventDefault()
      key.stopPropagation()
      if (key.name === "down") enterPanel()
      else if (key.name === "return") openShells()
      else setFocus("input")
      return
    }
    // Esc interrupts only when nothing else takes it; the draft stays.
    if (key.name === "escape" && !listOpen() && shellRunning()) {
      key.preventDefault()
      key.stopPropagation()
      props.onShellStop?.()
      return
    }
    if (key.name === "escape" && !listOpen() && waitingFor() !== null) {
      key.preventDefault()
      key.stopPropagation()
      props.limitWait?.cancel()
      waitNotice("Nothing goes on by itself · ↑ brings your message back")
      return
    }
    if (key.name === "escape" && !listOpen() && interruptible()) {
      key.preventDefault()
      key.stopPropagation()
      props.onInterrupt?.()
      return
    }
    // With the agent gone there is nothing to change.
    const effort = pressed("effort-up", key) ? 1 : pressed("effort-down", key) ? -1 : null
    const model = pressed("model-next", key) ? 1 : pressed("model-previous", key) ? -1 : null
    const ultracode = pressed("ultracode", key)
    if ((effort !== null || model !== null || ultracode) && ended()) {
      key.preventDefault()
      return
    }
    // A saved conversation goes to no agent, so its model and ultracode stay as they are.
    if (props.readOnly && (model !== null || ultracode)) {
      key.preventDefault()
      return
    }
    if (effort !== null) {
      key.preventDefault()
      moveEffort(effort)
      return
    }
    if (model !== null) {
      key.preventDefault()
      stepModel(model)
      return
    }
    if (ultracode) {
      key.preventDefault()
      if (!props.caps.extraEffort) return waitNotice(`Not available with ${props.agent.name}`)
      switchUltracode()
      return
    }
    if (pageChat(key)) return
    if (pressed("bottom", key) && !welcome() && !scrollState().atBottom) {
      key.preventDefault()
      jumpDown()
      return
    }
    if (pressed("mode", key)) {
      key.preventDefault()
      toNextMode()
      return
    }
    if (pressed("focus", key)) {
      if (listOpen() || welcome()) return
      key.preventDefault()
      const next = focus() === "input" ? "chat" : "input"
      setFocus(next)
      if (next === "chat" && selected() === null) moveSelection(-1)
      // A chat with nothing to select would take the keys with no sign of it.
      if (next === "chat" && selected() === null) setFocus("input")
      return
    }
    if (focus() !== "chat") return
    // Esc gives the keys back to the prompt.
    if (key.name === "escape") {
      key.preventDefault()
      setFocus("input")
      return
    }
    if (key.name === "up") moveSelection(-1)
    else if (key.name === "down") moveSelection(1)
    else if ((key.name === "x" || key.name === "delete") && !key.ctrl && !key.meta && !key.shift) {
      const message = selectedWaiting()
      if (message) void changeWaiting(message, "remove")
    } else if (key.name === "return") {
      const id = selected()
      const message = selectedWaiting()
      if (message) void changeWaiting(message, "edit")
      else if (id && labelTarget(id)) openImage(id)
      else if (id && refTarget(id)) openRef(id)
      else if (id && isAgentRow(id)) setAgentView(id)
      else if (id && isTodoRow(id)) setDialog({ name: "tasks" })
      else if (id) toggle(id)
    }
  })

  const live = () => props.replay === null && !props.readOnly
  const ended = () => live() && props.session.status === "ended"

  const planBack = planReturn()
  createEffect(
    on(
      () => props.session.permissionMode,
      (mode) => {
        const target = mode ? planBack.seen(mode, props.provider.modes()) : null
        if (target) void knobTaken(props.knobs?.setMode(target))
      },
    ),
  )
  const chooseMode = (mode: ModeId) => {
    planBack.cancel()
    void knobTaken(props.knobs?.setMode(mode))
  }
  const planMode = () => {
    const plan = props.provider.modes().find((mode) => mode.kind === "plan")
    if (props.knobs && plan) chooseMode(plan.id)
  }
  // A plan the agent reported without asking: "Yes, start" switches to the mode to go on in, then asks for the plan in
  // the chat. A failed switch sends nothing.
  const goOnFromPlan = async (next: ModeId | null, reply: AskReply) => {
    if (reply.type !== "option" || reply.option !== "yes") return
    if (next !== null && props.knobs) {
      planBack.cancel()
      const switched = await props.knobs.setMode(next)
      if (!switched.ok) {
        setControlProblem({ text: switched.problem })
        return
      }
    }
    submit({ text: PLAN_START, images: [], draft: { text: PLAN_START, chips: [] } })
  }
  // An agent that reports plans by itself says how to leave plan mode once none came, when Shift+Tab goes to build.
  const planHint = () => {
    if (props.caps.planSignal !== "file" && props.caps.planSignal !== "item") return null
    const modes = props.provider.modes()
    const current = props.session.permissionMode
    if (modes.find((mode) => mode.id === current)?.kind !== "plan") return null
    const start = modes.find((mode) => mode.id === nextMode(modes, current))
    const key = keyHint("mode")
    return start?.kind === "auto" && key !== null ? `${key} ${start.label} to start` : null
  }

  // Unless something else was typed there meanwhile.
  const refill = (draft: Draft) => setFill((previous) => ({ draft, seq: (previous?.seq ?? 0) + 1, ifEmpty: true }))

  // The message a mod's before-send takes its time over. It is out of the prompt meanwhile, and no other goes ahead of it.
  let atMods: Draft | null = null
  onCleanup(() => {
    if (atMods) heldDraft.current = atMods
  })
  const waitForMods = (next: Promise<string | null>, submission: Submission, to: ReturnType<typeof messageTo>) => {
    const kept = to ? { ...submission.draft, to } : submission.draft
    const from = props.session
    const { conversation } = from
    atMods = kept
    if (to) setMessageTo(null)
    waitNotice("A mod is checking your message…")
    void next.then((text) => {
      if (atMods !== kept) return
      atMods = null
      const same = props.session === from && from.conversation === conversation
      if (text === null) waitNotice("A mod stopped this message")
      if (text !== null && same) {
        const writingTo = messageTo()
        setMessageTo(to)
        const gone = submit({ ...submission, text, checked: true })
        setMessageTo(writingTo)
        if (gone) return
      }
      // ↑ brings it back when something else was typed meanwhile.
      sent.push({ conversation, draft: kept })
      refill(kept)
    })
  }

  const submit = ({ text, images, draft, now = false, checked = false }: Submission): boolean => {
    if (!checked && rushedSubmit()) return false
    if (atMods) {
      waitNotice("A mod is still checking your last message")
      return false
    }
    clearModNotice()
    const to = messageTo()
    if (!to && (text.trim() || images.length > 0)) {
      const typed =
        shellMode() && !checked
          ? { text: `!${text}`, images, draft: shellDraft(draft) }
          : { text, images, draft, now, checked }
      if (props.switching?.hold(typed)) {
        setShellMode(false)
        jumpDown()
        return true
      }
    }
    // An empty Ctrl+Enter lets the agent read the messages already waiting.
    if (now && !to && !text.trim() && images.length === 0) {
      if (lastWaiting() !== null && foreground().length > 0) sendToBackground()
      return false
    }
    // A mod changed a checked text, which makes it no command.
    const command = to || checked ? "" : text.trim()
    if (to && images.length > 0) {
      waitNotice("Images cannot go to an agent")
      return false
    }
    if (to && !text.trim()) return false
    const child = to ? children().find((entry) => entry.id === to.id) : undefined
    if (to && child) {
      const given = props.children?.send(childIdOf(child) ?? "", text.trim())
      if (!given?.ok) {
        waitNotice(given ? `Cannot message ${child.name}: ${given.problem}` : SAVED_NOTICE)
        return false
      }
      setMessageTo(null)
      showToast(`Sent to ${child.name}`)
      return true
    }
    if (!to && !checked && (shellMode() || command.startsWith("!"))) {
      const line = shellMode() ? text.trim() : command.slice(1).trim()
      if (!line) return false
      if (!props.onShell) {
        waitNotice(SAVED_NOTICE)
        return false
      }
      if (shellRunning()) {
        waitNotice("A shell command is still running · Esc stops it")
        return false
      }
      setShellMode(false)
      // The input clears first: the row the command adds closes the welcome screen, which hands its text on.
      const run = props.onShell
      queueMicrotask(() => run(line))
      jumpDown()
      sent.push({ conversation: props.session.conversation, draft: { ...draft, text: `!${line}` } })
      return true
    }
    const [, commandName = "", commandArgs = ""] = /^\/(\S+)\s*([\s\S]*)$/.exec(command) ?? []
    if (props.provider.blocked(commandName)) {
      waitNotice("Not available in YellowCode")
      return false
    }
    if (commandName === "btw") return sideQuestion(commandArgs.trim())
    // An agent's command on a pending model of another provider runs in that provider's new session.
    const elsewhere = to ? null : pendingModel()
    if (elsewhere && commandName && !ownCommand(commandName)) return chooseModel(elsewhere, { text, images, draft })
    if (typedKnob(commandName, commandArgs.trim())) return true
    if (commandName === "rename" && props.onTitle && props.caps.rename) {
      const name = commandArgs.trim()
      if (name) {
        setRenamed(name)
        return true
      }
      if (!props.caps.namesItself) return nameByTitler()
      // The agent makes the name; its title change brings it here.
      adoptTitleUntil = Date.now() + ADOPT_TITLE_MS
    }
    if (command === "/reload-skills" && props.extensions && props.caps.skills.reload) {
      void props.extensions.skills
        .reload()
        .then((done) =>
          waitNotice(done.ok ? (done.note ?? "Skills reloaded") : `Could not reload the skills: ${done.problem}`),
        )
      return true
    }
    // Bare, a command with a setting opens its row in /settings; with a value it goes to the agent as typed.
    const setting = command === `/${commandName}` ? props.provider.setting(commandName) : null
    if (setting && props.info) {
      setDialog({ name: "settings", tab: "config", row: `agent:${setting}` })
      return true
    }
    const named = command === `/${commandName}` ? findCommand(props.provider.commands(), commandName) : null
    if ((command === "/clear" || named?.name === "clear") && props.onClear)
      return props.onClear({ text, images, draft })
    if (command === "/fork" && props.onFork)
      return props.onFork({ title: title()?.title ?? "", typed: { text, images, draft }, at: null })
    // An agent that fills the rules list has the dialog, which reads them again as it opens.
    if (command === "/permissions" && listsRules()) {
      openList("permissions")
      return true
    }
    // Claude keeps its rules in its own files and answers /permissions only in its own screen.
    if (command === "/permissions" && props.agent.id === "claude") {
      waitNotice("Claude Code's rules are in .claude/settings.local.json and ~/.claude/settings.json")
      return true
    }
    const report = command === "/usage" || (command === "/context" && props.caps.context !== "none")
    if (report && props.info) {
      setDialog({ name: command === "/context" ? "context" : "usage" })
      return true
    }
    // Nothing runs to report on, and in a replay the message would play the next recorded turn.
    if (report && !live()) {
      waitNotice(props.readOnly ? SAVED_NOTICE : `Not available with ${props.agent.name}`)
      return false
    }
    if (command === "/diff") return openChanges()
    const rewinding = command === "/rewind" || command === "/timeline" || command === "/redo"
    const planning = command === "/plan" || command.startsWith("/plan ")
    if (
      (rewinding && !props.rewind) ||
      (planning && (!props.onInterrupt || !props.provider.modes().some((mode) => mode.kind === "plan"))) ||
      (command === "/providers" && !props.agents) ||
      (command === "/fork" && !props.onFork) ||
      (command === "/agents" && !canRunAgents()) ||
      (command === "/memory" && props.memoryFolder === undefined) ||
      (command === "/trust" && !props.onTrust)
    ) {
      waitNotice(props.readOnly ? SAVED_NOTICE : `Not available with ${props.agent.name}`)
      return false
    }
    const [, typed = "", args = ""] = /^\/(\S+)\s*([\s\S]*)$/.exec(command) ?? []
    const modCommand = typed ? findModCommand(props.provider.commands(), typed) : undefined
    if (modCommand) {
      void modCommand.run(args.trim())
      return true
    }
    // A dialog of a list the agent does not fill gives way to the agent's own command of that name. /mcp has the
    // shared servers to show.
    const fills = (list: "mcp" | "skills") =>
      props.caps.lists.includes(list) || (list === "mcp" && hasShared(props.shared?.()))
    const yields = (list: "mcp" | "skills") =>
      !fills(list) && props.provider.commands().some((row) => row.name === list && !OWN_COMMANDS.includes(row))
    // A list the agent does not fill and has no command for would open empty.
    const empty = (["mcp", "skills"] as const).find((list) => command === `/${list}` && !fills(list) && !yields(list))
    if (empty) {
      waitNotice(`Not available with ${props.agent.name}`)
      return false
    }
    if (command === "/report") void copyReport()
    else if (command === "/help") setDialog({ name: "help" })
    else if (command === "/settings") setDialog({ name: "settings", tab: "config" })
    else if (command === "/resume") setDialog({ name: "resume" })
    else if (command === "/providers") setDialog({ name: "providers" })
    else if (command === "/agents") openList("agents")
    else if (command === "/memory") openList("memory")
    else if (command === "/trust") props.onTrust?.()
    else if (command === "/theme") setDialog({ name: "theme" })
    else if (command === "/mcp" && !yields("mcp")) openList("mcp")
    else if (command === "/skills" && !yields("skills")) openList("skills")
    else if (command === "/mods") setDialog({ name: "settings", tab: "mods" })
    else if (command === "/rewind" || command === "/timeline") void openRewind()
    else if (command === "/redo") redo()
    else if (command === "/export") setDialog({ name: "export" })
    else if (command === "/plan") planMode()
    else if (command.startsWith("/export ")) void exportTo(command.slice("/export ".length).trim(), false)
    else {
      // Mods see what the user typed, not the commands the agent runs.
      // A path such as /Users/me/x.ts is a message; a command name has no second slash.
      const message = text.trim() !== "" && (checked || !/^\/[^\s/]+(\s|$)/.test(text.trim()))
      const changed = message && !checked ? beforeSend(text) : text
      if (changed instanceof Promise) {
        waitForMods(changed, { text, images, draft, now }, to)
        return true
      }
      if (changed === null) {
        waitNotice("A mod stopped this message")
        return false
      }
      const planned = command.startsWith("/plan ") ? command.slice("/plan ".length).trim() : null
      // A name with a slash in it is a path, which goes out as text.
      const notListed = /^[^/]+$/.test(typed) && findCommand(props.provider.commands(), typed) === null
      if (props.provider.listedOnly?.() && planned === null && notListed) {
        waitNotice(`${props.agent.name} has no /${typed} command`)
        return false
      }
      // The mode changes before the message goes out, so the message runs in it; a refused send puts it back,
      // except a default-kind mode, which stays in plan.
      const modeBefore = props.provider
        .modes()
        .find((mode) => mode.id === props.session.permissionMode && mode.kind !== "default")?.id
      if (planned !== null) planMode()
      const index = shownItems().filter((id) => props.session.byId[id]?.kind === "user").length
      const out: Message = to
        ? { text: changed, images, to: { task: to.id, name: to.name } }
        : { text: planned ?? changed, images, to: null, now }
      const kept = to ? { ...draft, to } : draft
      // A message that cannot go out comes back to the prompt.
      const back = () => refill(kept)
      if (elsewhere && message) return chooseModel(elsewhere, { text: changed, images, draft, now, checked: true })
      const accepted = ended() ? (props.onRestart?.(out, back) ?? false) : props.onSubmit(out, back)
      if (!accepted) {
        if (planned !== null && modeBefore) chooseMode(modeBefore)
        return false
      }
      if (message) emitModEvent("message-sent", { text: changed })
      jumpDown()
      if (to) setMessageTo(null)
      if (draft.chips.length > 0) drafts.set(index, { text, draft })
      // An empty Enter (a restart, a replay's next message) leaves nothing to recall.
      if (text.trim() || images.length > 0) sent.push({ conversation: props.session.conversation, draft: kept })
    }
    return true
  }
  const takeWaited = (submission: Submission, send: boolean): boolean => {
    if (send && submit(submission)) return true
    refill(submission.draft)
    return false
  }
  createEffect(() => {
    if (props.switching?.handed()) untrack(() => props.switching?.takeHanded(takeWaited))
  })

  // Ctrl+P: the palette. Its rows are what the keys and the lists can do now.
  const [paletteSessions, setPaletteSessions] = createSignal<SessionList>({ entries: [], names: null })
  const openPalette = () => {
    listCatalogs()
    unlisted
      .list()
      .then(setPaletteSessions)
      .catch((error: unknown) => log.warn("sessions for the palette failed to load", String(error)))
    setDialog({ name: "palette" })
  }
  const paletteActions: Record<ActionId, () => void> = {
    search: openFind,
    sidebar: toggleSidebar,
    changes: () => openChanges(),
    ultracode: switchUltracode,
    agents: toggleAgentView,
    mode: toNextMode,
    "effort-up": () => moveEffort(1),
    "effort-down": () => moveEffort(-1),
    background: sendToBackground,
  }
  const paletteSource = (): PaletteRow[] => {
    const knobs = props.knobs !== undefined && !ended()
    const groups = modelGroups(catalogs())
    const names = new Map(groups.map((group) => [group.provider, group.name]))
    const now = pendingModel() ?? currentModel()
    const actions: Record<ActionId, boolean> = {
      search: !welcome(),
      sidebar: !welcome(),
      changes: props.changes !== undefined,
      ultracode: knobs && !props.readOnly && Boolean(props.caps.extraEffort),
      agents: !welcome(),
      mode: knobs && nextMode(props.provider.modes(), props.session.permissionMode) !== null,
      "effort-up": knobs && props.caps.effort && levels().length > 1,
      "effort-down": knobs && props.caps.effort && levels().length > 1,
      background: foreground().length > 0,
    }
    return paletteRows({
      commands: props.provider.commands(),
      actions,
      models: (knobs && !props.readOnly ? modelWalk(groups) : []).map((model) => ({
        model,
        provider: names.get(model.provider) ?? model.provider,
        current: now !== null && isModelOf(model, now),
      })),
      sessions: paletteSessions(),
      settings: settingsFor(settingsAgent(), props.provider.modes()),
      now: Date.now(),
    })
  }
  const runPalette = ({ target }: PaletteRow) => {
    setDialog(null)
    if (target.kind === "action") paletteActions[target.action]()
    else if (target.kind === "model") chooseModel(target.model)
    else if (target.kind === "session") props.sessions.open(target.entry)
    else if (target.kind === "setting") setDialog({ name: "settings", tab: "config", row: target.row })
    else {
      // The command is for the session, whatever the prompt was writing to.
      setMessageTo(null)
      setShellMode(false)
      const text = `/${target.name}`
      if (target.fill) {
        setFocus("input")
        setRecent(null)
        setFill((previous) => ({ draft: { text: `${text} `, chips: [] }, seq: (previous?.seq ?? 0) + 1, front: true }))
      } else submit({ text, images: [], draft: { text, chips: [] } })
    }
  }

  const input = () => ({
    agent: agentId(),
    focused:
      focus() === "input" && dialog() === null && recent() === null && agentView() === null && focusedPane() === null,
    messageTo: messageTo(),
    shell: shellMode(),
    permissionMode: props.onInterrupt ? props.session.permissionMode : null,
    onBang: () => {
      if (messageTo() || !props.onShell) return false
      setShellMode(true)
      return true
    },
    onUpEmpty: withdrawLast,
    onBackspaceEmpty: () => {
      if (shellMode()) {
        setShellMode(false)
        return true
      }
      if (!messageTo()) return false
      setMessageTo(null)
      return true
    },
    onRecall: setMessageTo,
    placeholder: shellMode()
      ? "Run a shell command"
      : messageTo()
        ? `Message @${messageTo()?.name}…`
        : props.readOnly
          ? "Read-only · a saved conversation"
          : props.replay
            ? "Enter sends the next recorded message"
            : ended()
              ? props.onRestart
                ? `${props.agent.name} is not running · Enter restarts it`
                : `${props.agent.name} is not running`
              : `Message ${props.agent.name}`,
    model: pendingText() ?? settings.model ?? props.model(),
    provider: promptProvider(),
    onSubmit: submit,
    onQuit: pressQuit,
    onEscape: pressEscape,
    fill: fill(),
  })

  // One band for all its questions, so what is typed there stays when an answer comes.
  const sideOpen = createMemo(() => side() !== null && dialog()?.name === "btw")
  const sideView = createMemo(() => {
    if (!sideOpen()) return undefined
    return (
      <BtwBand
        turns={side() ?? []}
        agent={called()}
        width={promptInnerWidth(chatWidth())}
        onCopy={(text) =>
          void copyText(text).then((copied) => {
            if (!copied) return waitNotice("Could not copy the answer")
            showToast("Copied")
          })
        }
        onAsk={(question) => askNext(question, side() ?? [])}
        onClose={closeSide}
      />
    )
  })

  const findView = createMemo(() => {
    if (!findOpen()) return undefined
    return (
      <FindBar
        query={find.query()}
        state={find.state()}
        width={promptInnerWidth(chatWidth())}
        onQuery={find.setQuery}
        onStep={find.step}
        onPage={(page) => scroll && pageScroll(scroll, page)}
        onClose={() => setDialog(null)}
      />
    )
  })

  const welcomeNotice = () => {
    if (quitArmed()) return quitHint()
    const problem = promptNotice() ?? settingsProblem()
    if (problem) return problemNotice(problem)
    const left = rewindNote() === null ? startNote() : null
    if (left) return { text: left, fg: theme.muted }
    const mod = modNotice()
    if (mod) return modSpan(mod)
    const note = rewindNote()
    if (note) return { text: note, fg: theme.muted }
    if (ended()) {
      const restart = props.onRestart ? " · Enter: restart" : ""
      return { text: `✗ ${props.agent.name} exited · Ctrl+C: quit${restart}`, fg: theme.error }
    }
    if (live() && props.session.status === "starting") return startingNotice(props.agent.name)
    const update = updateNotice()
    if (update) return updateSpan(update)
    return props.updated ? { text: updatedText(props.workspace.version), fg: theme.muted } : null
  }
  const openBackup = () => {
    const backup = props.settingsBackup
    if (!backup || quitArmed() || promptNotice() || settingsProblem() !== props.settingsProblem) return undefined
    return () => void openFile(backup)
  }
  const copyCommand = (command: string) =>
    void copyText(command).then((copied) => {
      if (copied) showToast("Copied")
    })
  // A note that shows a command copies it when clicked.
  const copyUpdate = () => {
    const update = updateNotice()
    return update && update.status !== "ready" ? () => copyCommand(update.command) : undefined
  }
  const welcomeClick = () => {
    const update = updateNotice()
    const { version } = props.workspace
    if (props.updated && welcomeNotice()?.text === updatedText(version)) return () => void openUrl(releasePage(version))
    const shown = update && welcomeNotice()?.text === updateText(update)
    return shown ? copyUpdate() : openBackup()
  }

  const clock = useTicker(() => props.session.usage.warning !== null, 30_000)
  const waitClock = useTicker(() => waitingFor() !== null, 1000)
  const compactingFor = useElapsedSeconds(() => props.session.compacting)
  // Armed quit and rewind hints sit on the notice row, so the pill gives way to them.
  const newLines = () => {
    const { atBottom, newLines: lines } = scrollState()
    if (atBottom || lines <= 0 || quitArmed() || rewindArmed() || rewindNote()) return undefined
    return { lines, onClick: jumpDown }
  }
  const notice = () => {
    clock()
    waitClock()
    const base = noticeFor({
      agent: props.agent.name,
      usage: props.session.usage,
      replay: props.replay,
      readOnly: props.readOnly?.title ?? null,
      status: props.session.status,
      restartable: props.onRestart !== undefined,
      mcpFailure: mcpFailure(),
      settingsProblem: promptNotice() ?? settingsProblem(),
      mod: modNotice(),
      asking: pending() !== null,
      compacting: props.session.compacting ? compactingFor() : null,
      goingBack: props.rewind?.goingBack?.() ?? false,
      quitArmed: quitArmed(),
      rewindArmed: rewindArmed(),
      note: rewindNote(),
      held: held() && heldWithdrawn(),
      interruptible: interruptible(),
      backgroundable: backgroundable(),
      sendNow: foreground().length > 0 && lastWaiting() !== null,
      // An agent whose modes cannot be stepped through, such as Pi's one, has nothing for Shift+Tab to do.
      modes:
        props.onInterrupt !== undefined &&
        !(props.provider.modes().length > 0 && props.provider.modes().every((mode) => !mode.cycle)),
      planHint: planHint(),
      extraEffort: props.readOnly ? null : props.caps.extraEffort,
      limitWait: waitingFor()?.until ?? null,
      limits: props.caps.limits,
      now: Date.now(),
    })
    // An update note takes the hints' place on the right; while an ask is open that side stays empty.
    const update = updateNotice()
    if (!update || base.right.length === 0) return base
    return { left: base.left, right: [updateSpan(update)], onRight: copyUpdate() }
  }

  // Built once per request, so a resize or a sidebar toggle keeps the view's cursor. A session may start with
  // one open, so what it reads comes before it.
  const askView = createMemo(
    on(
      () => pending()?.requestId,
      () => {
        const ask = pending()
        if (!ask) return undefined
        return (
          <AskSurface
            ask={ask}
            width={promptInnerWidth(chatWidth())}
            rows={askRows(dimensions().height, true, notice().left.length > 0)}
            caps={props.caps}
            agent={called()}
            onAnswer={(answered, reply) => {
              props.onAnswer(answered, reply)
              if (answered.ownPlan) void goOnFromPlan(answered.ownPlan.next, reply)
            }}
            onPlanApproved={ask.ownPlan || ask.agent ? undefined : () => planBack.approve()}
            onOpenImages={(images, index) => setDialog({ name: "image", images, index })}
            onOpenText={(refs) => setDialog({ name: "code", refs, ids: [], index: 0 })}
          />
        )
      },
    ),
  )

  // A drag that started on a pane's edge; false when none is going on.
  const movePane = (event: { x: number; y: number }) => {
    const drag = paneDrag()
    if (!drag) return false
    const size = drag.pane.position() === "bottom" ? dimensions().height - event.y - 1 : besideSidebar() - event.x - 1
    setPaneDrag({ pane: drag.pane, size })
    return true
  }
  const endPaneDrag = () => {
    const drag = paneDrag()
    if (!drag) return false
    // The size the pane shows at the end of the drag, kept within its limits.
    const size = drag.pane.position() === "bottom" ? bottomHeight() - 1 : rightWidth() - 1
    setPaneDrag(null)
    if (size > 0) guarded(drag.pane.mod, () => drag.pane.onResize?.(size))
    return true
  }
  const BottomPane = (paneProps: { width: number }) => (
    <Show when={bottomHeight() > 0 ? shownPane("bottom") : undefined} keyed>
      {(pane) => (
        <ModPaneView
          pane={pane}
          width={paneProps.width}
          height={bottomHeight()}
          onResizeStart={() => setPaneDrag({ pane, size: bottomHeight() - 1 })}
        />
      )}
    </Show>
  )
  const RightPane = () => (
    <Show when={rightWidth() > 0 ? shownPane("right") : undefined} keyed>
      {(pane) => (
        <ModPaneView
          pane={pane}
          width={rightWidth()}
          height={dimensions().height}
          onResizeStart={() => setPaneDrag({ pane, size: rightWidth() - 1 })}
        />
      )}
    </Show>
  )

  return (
    <box flexDirection="column" flexGrow={1}>
      <Show
        when={!welcome()}
        fallback={
          <box
            flexDirection="row"
            flexGrow={1}
            onMouseDrag={(event) => void movePane(event)}
            onMouseUp={() => void endPaneDrag()}
          >
            <box
              flexDirection="column"
              width={dimensions().width - rightWidth()}
              onMouseDown={() => setFocusedPane(null)}
            >
              <Welcome
                input={{
                  ...input(),
                  onLeaveDown: () => {
                    if (recentShown()) setRecent(0)
                  },
                  onDraft: (next) => (heldDraft.current = next),
                  draft: heldDraft.current,
                  history,
                }}
                workspace={props.workspace}
                notice={welcomeNotice()}
                onNotice={welcomeClick()}
                recent={{ entries: recents(), names: listed().names, selected: recent() }}
                efforts={props.caps.effort && (props.provider.models().length === 0 || levels().length > 1)}
                width={dimensions().width - rightWidth()}
                height={dimensions().height - bottomHeight()}
              />
              <BottomPane width={dimensions().width - rightWidth()} />
            </box>
            <RightPane />
          </box>
        }
      >
        <Show when={agentView()}>
          {(id) => (
            <AgentView
              session={props.session}
              selected={id()}
              onSelect={setAgentView}
              onClose={() => setAgentView(null)}
              tasks={props.tasks}
              children={children()}
              childActions={props.children}
              messageChild={props.children ? startMessage : undefined}
              canStop={props.caps.stopTask}
              onMessage={takesMessages() ? startMessage : undefined}
              width={dimensions().width}
              height={dimensions().height}
            />
          )}
        </Show>
        <box
          flexDirection="row"
          flexGrow={1}
          visible={agentView() === null}
          onMouseDown={() => setResizing(false)}
          onMouseDrag={(event) => {
            if (movePane(event)) return
            if (!resizing() || event.isDragging) return
            const width = dimensions().width
            const half = Math.floor(width / 2)
            const max = Math.max(SIDEBAR_MIN_WIDTH, Math.min(half, width - MIN_CHAT_WIDTH))
            const gap = sidebar() === "docked" ? SIDEBAR_GAP : 0
            setSidebarWidth(Math.min(max, Math.max(SIDEBAR_MIN_WIDTH, width - event.x + gap)))
          }}
          onMouseUp={() => {
            if (endPaneDrag()) return
            if (!resizing()) return
            setResizing(false)
            saveSidebarWidth(sidebarWidth())
          }}
        >
          <box flexDirection="column" width={chatWidth()} onMouseDown={() => setFocusedPane(null)}>
            <AgentOfChat.Provider value={agentId}>
              <ChatView
                rows={rows}
                session={props.session}
                workspace={props.workspace}
                model={settings.model ?? props.model()}
                commands={props.provider.commands()}
                settingChange={props.agent.settingChange}
                width={chatWidth()}
                selected={chatSelected()}
                expanded={expanded}
                onOverflow={(id, value) => setOverflowing(id, value)}
                onToggle={(id) => setExpanded(id, (open) => !open)}
                onOpenAgent={openAgentView}
                onOpenImage={openImage}
                onOpenRef={openRef}
                docked={(id) => docked().has(id)}
                waitingHint={waitingHint}
                imagesBefore={imagesOf}
                earlier={props.earlier ?? false}
                onReachTop={() => props.onEarlier?.()}
                onScrollState={setScrollState}
                scrollRef={(element) => (scroll = element)}
                find={find.marks()}
                lastInViewRef={(read) => (lastInView = read)}
                onRedo={redo}
                changedBy={changes.changedBy}
                onChanges={(ends) => openChanges({ view: "turn", turn: changes.promptOf(ends) })}
              />
            </AgentOfChat.Provider>
            <PromptBar
              {...input()}
              draft={heldDraft.current}
              onDraft={(next) => (heldDraft.current = next)}
              spaced
              width={chatWidth()}
              notice={notice()}
              newLines={newLines()}
              context={props.session.usage.context}
              ask={askView() ?? sideView() ?? findView()}
              history={history}
              onListOpen={setListOpen}
              onFilled={setPromptFilled}
              onLeaveDown={() => (shellCount() > 0 ? setFocus("shells") : enterPanel())}
              agents={panel().length > 0}
              shells={{ count: shellCount(), selected: focus() === "shells", onOpen: openShells }}
            />
            <Show when={panel().length > 0}>
              {/* The selection bar sits in the last gap cell, so the marks line up with the prompt. */}
              <box paddingLeft={EDGE_GAP - 1} flexShrink={0}>
                <AgentPanel
                  nodes={panel()}
                  selected={panelSelected()}
                  width={chatWidth() - 2 * EDGE_GAP + 1}
                  onOpen={openFromPanel}
                  canMessage={(() => {
                    const node = panel().find((entry) => entry.id === panelSelected())
                    if (node?.kind === "child") return childTakes(node)
                    return takesMessages() && node !== undefined && messageable(props.session, node)
                  })()}
                  canClose={(() => {
                    const node = panel().find((entry) => entry.id === panelSelected())
                    if (!node) return false
                    return node.kind === "child" ? childCloses(node) : unfinishedCloses(node)
                  })()}
                />
              </box>
            </Show>
            <BottomPane width={chatWidth()} />
            <Show when={toast()}>{(text) => <Toast text={text()} width={chatWidth()} />}</Show>
          </box>
          <RightPane />
          <Show when={sidebar() !== "hidden"}>
            <Sidebar
              session={props.session}
              title={title()}
              workspace={props.workspace}
              modified={props.readOnly?.modified}
              model={settings.model ?? props.model()}
              servers={withHeld(props.lists().mcp ?? null, props.shared?.())}
              caps={props.caps}
              width={shownWidth()}
              overlay={sidebar() === "overlay"}
              resizing={resizing()}
              onResizeStart={() => setResizing(true)}
              changes={sidebarChanges()}
            />
          </Show>
        </box>
      </Show>
      <Show when={settingsTab()}>
        {(tab) => (
          <SettingsDialog
            tab={tab()}
            info={currentInfo(props.session, props.firstInfo ?? null)}
            servers={shownServers()}
            shared={props.shared?.()}
            caps={props.caps}
            subagents={subagentFact()}
            memory={memoryFact()}
            rules={listsRules() ? (props.permissions?.rules()?.length ?? null) : undefined}
            permissionMode={props.session.permissionMode ?? props.firstInfo?.permissionMode ?? null}
            title={title()?.title ?? null}
            model={settings.model ?? props.model()}
            version={props.workspace.version}
            provider={props.provider}
            row={settingsRow()}
            agent={settingsAgent()}
            agents={agentOptions()}
            agentSettings={agentSettings()}
            onTab={(next) => setDialog({ name: "settings", tab: next })}
            onOpen={(list) => openList(list, true)}
            onClose={() => setDialog(null)}
          />
        )}
      </Show>
      <Show when={dialog()?.name === "mcp"}>
        <McpDialog
          servers={shownServers()}
          shared={props.shared?.()}
          actions={props.extensions?.mcp}
          can={props.caps.mcp}
          onClose={closeList}
        />
      </Show>
      <Show when={dialog()?.name === "mod" && modDialog()}>{(request) => <ModDialogView request={request()} />}</Show>
      <Show when={dialog()?.name === "theme"}>
        <ThemeDialog onClose={() => setDialog(null)} />
      </Show>
      <Show when={dialog()?.name === "tasks"}>
        <TodoDialog session={props.session} onClose={() => setDialog(null)} />
      </Show>
      <Show when={dialog()?.name === "export"}>
        <ExportDialog
          fileName={freeExportName(process.cwd(), exportFileName(title()?.title ?? "", new Date()))}
          exists={(name) => statSync(resolve(process.cwd(), name), { throwIfNoEntry: false })?.isFile() ?? false}
          onCopy={() => void exportToClipboard()}
          onSave={(name) => void exportTo(name, true)}
          onClose={() => setDialog(null)}
        />
      </Show>
      <Show when={dialog()?.name === "skills"}>
        <SkillsDialog
          skills={props.provider.skills() ?? []}
          uses={skillUses(props.session, props.provider.skills() ?? [])}
          actions={props.extensions?.skills}
          toggles={props.caps.skills.toggle}
          agent={props.agent.name}
          onUse={(command) => {
            setDialog(null)
            setFill((previous) => ({ draft: { text: `/${command} `, chips: [] }, seq: (previous?.seq ?? 0) + 1 }))
          }}
          onClose={closeList}
        />
      </Show>
      <Show when={imageView()}>
        {(view) => (
          <ImageView
            images={view().images}
            index={view().index}
            onIndex={(index) => setDialog({ ...view(), index })}
            onClose={() => setDialog(null)}
          />
        )}
      </Show>
      <Show when={changesOpen()} keyed>
        {(open) => (
          <Show when={props.changes}>
            {(source) => (
              <ChangesWindow
                changes={source()}
                session={props.session}
                cwd={process.cwd()}
                branch={props.workspace.branch}
                agent={called()}
                start={open.start}
                version={changes.version()}
                notes={notes()}
                onNotes={setNotes}
                asked={pending() !== null}
                onMoved={changes.touched}
                onSend={(text) => {
                  setDialog(null)
                  setNotes([])
                  setFocus("input")
                  // After the current key, which the prompt would type.
                  queueMicrotask(() =>
                    setFill((last) => ({ draft: { text, chips: [] }, seq: (last?.seq ?? 0) + 1, insert: true })),
                  )
                }}
                onClose={() => setDialog(null)}
              />
            )}
          </Show>
        )}
      </Show>
      <Show when={dialog()?.name === "context" && props.info}>
        {(info) => (
          <ContextDialog
            load={() => info().context()}
            total={props.caps.context === "total" ? called() : undefined}
            onClose={() => setDialog(null)}
          />
        )}
      </Show>
      <Show when={dialog()?.name === "usage" && props.limits}>
        {(source) => (
          <UsageDialog
            source={source()}
            inUse={props.agent.id}
            report={props.caps.usageReport ? props.info?.usage : undefined}
            session={{
              costUsd: props.caps.cost ? props.session.usage.costUsd : null,
              context: props.session.usage.context,
            }}
            onClose={() => setDialog(null)}
          />
        )}
      </Show>
      <Show when={dialog()?.name === "permissions" && props.permissions}>
        {(permissions) => (
          <PermissionsDialog
            agent={props.agent.name}
            rules={permissions().rules()}
            onRemove={(id) => permissions().remove(id)}
            onClose={closeList}
          />
        )}
      </Show>
      <Show when={modelsQuery()} keyed>
        {(query) => (
          <ModelPicker
            groups={modelGroups(catalogs())}
            current={currentModel()}
            initialQuery={query.text}
            onPick={(model) => chooseModel(model)}
            onClose={() => setDialog(null)}
          />
        )}
      </Show>
      <Show when={choiceKind() === "effort"}>
        <ChoiceDialog
          title="Effort"
          choices={efforts()}
          current={settings.effort}
          onChoose={(id) => {
            const level = efforts().find((known) => known.id === id)
            if (level?.message !== undefined) props.onSubmit({ text: level.message, images: [], to: null }, () => {})
            else if (level) toEffort(pickEffort(level.id))
          }}
          onClose={() => setDialog(null)}
        />
      </Show>
      <Show when={codeView()}>
        {(view) => (
          <CodeView
            refs={view().refs}
            index={view().index}
            onIndex={(index) => {
              const id = view().ids[index]
              if (id) setSelected(id)
              setDialog({ ...view(), index })
            }}
            onClose={() => setDialog(null)}
            onCopy={copyText}
          />
        )}
      </Show>
      <Show when={dialog()?.name === "providers" && props.agents}>
        {(agents) => (
          <ProvidersDialog inUse={props.agent.id} detect={() => agents().detect()} onClose={() => setDialog(null)} />
        )}
      </Show>
      <Show when={dialog()?.name === "agents"}>
        <AgentsDialog cwd={process.cwd()} groups={modelGroups(catalogs())} onClose={closeList} />
      </Show>
      <Show when={dialog()?.name === "palette"}>
        <PaletteDialog rows={paletteSource()} onRun={runPalette} onClose={() => setDialog(null)} />
      </Show>
      <Show when={dialog()?.name === "help"}>
        <HelpDialog
          commands={props.provider.commands()}
          rewinds={props.rewind !== undefined}
          onRun={(name) => {
            setDialog(null)
            setMessageTo(null)
            setShellMode(false)
            submit({ text: `/${name}`, images: [], draft: { text: `/${name}`, chips: [] } })
          }}
          onOpen={(url) => {
            setDialog(null)
            void openUrl(url)
          }}
          onClose={() => setDialog(null)}
        />
      </Show>
      <Show when={dialog()?.name === "memory" && props.memoryFolder}>
        {(folder) => (
          <MemoryDialog
            folder={folder()}
            onClose={closeList}
            onCopy={copyText}
            onTidy={() => props.onTidyMemory?.() ?? Promise.resolve("Not available here")}
          />
        )}
      </Show>
      <Show when={dialog()?.name === "start" && props.startAsk?.()} keyed>
        {(ask) => <StartAskDialog ask={ask} />}
      </Show>
      <Show when={dialog()?.name === "resume"}>
        <ResumeDialog sessions={unlisted} onClose={() => setDialog(null)} onRemoved={() => void loadRecents()} />
      </Show>
      <Show when={rewindDialog()}>
        {(open) => {
          // Nothing can change the points while the dialog is open, so they are worked out once.
          const points = untrack(() => rewindPoints(props.session, open().extras))
          const late = untrack(open).late?.then((extras) =>
            extras ? { points: rewindPoints(props.session, extras), dryRun: extras.dryRun } : null,
          )
          return (
            <RewindDialog
              agent={called()}
              points={points}
              dryRun={open().extras?.dryRun}
              late={late}
              onRewind={rewind}
              onFocus={(userId) => scroll?.scrollChildIntoView(userId)}
              onGo={() => {
                timelineFrom = null
                setDialog(null)
              }}
              onCopy={(text) => {
                closeTimeline()
                void copyText(text).then((copied) => waitNotice(copied ? "Prompt copied" : "Could not copy the prompt"))
              }}
              onFork={props.onFork && forkFrom}
              onClose={closeTimeline}
            />
          )
        }}
      </Show>
    </box>
  )
}
