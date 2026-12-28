import { type UpdateState } from "../update/apply.ts"
import { updateText } from "../update/updater.ts"
import type { RGBA } from "@opentui/core"
import type { ModNotice } from "../mods/mods.ts"
import { inWords } from "../session/stops.ts"
import type { SessionStatus, Usage, Window } from "../session/types.ts"
import { settings } from "../settings/settings.ts"
import { theme } from "../theme/theme.ts"
import { hinted } from "../keys/keymap.ts"
import { formatUntil } from "./format.ts"

export type Span = { text: string; fg: RGBA; bold?: boolean }
// onRight runs when the right side is clicked.
export type Notice = { left: Span[]; right: Span[]; onRight?: () => void }

export type ReplayInfo = {
  file: string
  speed: string
  status: () => "playing" | "waiting" | "finished"
}

type NoticeState = {
  // The running agent's name.
  agent: string
  usage: Usage
  replay: ReplayInfo | null
  readOnly: string | null
  status: SessionStatus
  // Enter starts the agent again once it has exited.
  restartable: boolean
  mcpFailure: string | null
  settingsProblem: string | null
  mod: ModNotice | null
  asking: boolean
  // Seconds the compaction has run, or null when none is going on.
  compacting: number | null
  // The first send after a rewind waits for the agent to go back in the conversation.
  goingBack: boolean
  quitArmed: boolean
  // What quitting stops, in words.
  stops: string[]
  rewindArmed: boolean
  // A short-lived message, such as why a command cannot run now.
  note: string | null
  // Keys are held after the agent took back the ask the user was typing for.
  held: boolean
  interruptible: boolean
  // A foreground command or agent has run long enough to be worth sending to the background.
  backgroundable: boolean
  // A queued message waits behind a foreground command or agent, which Ctrl+Enter sends to the background.
  sendNow?: boolean
  // Shift+Tab changes the permission mode only with the agent running.
  modes: boolean
  // Says what Shift+Tab does in plan mode, in place of the plain hint.
  planHint: string | null
  // F4's switch, under the agent's name for it.
  extraEffort: string | null
  // When the message a limit refused goes out again, while it waits for that.
  limitWait: number | null
  // The agent reports usage limits.
  limits: boolean
  now: number
}

const STATUS_TEXT = {
  playing: "playing",
  waiting: "Enter: next message",
  finished: "finished · Ctrl+C: quit",
} as const

export const quitHint = (stops: string[]): Span => ({
  text: `Press Ctrl+C again to quit${stops.length > 0 ? ` · this stops ${inWords(stops)}` : ""}`,
  fg: theme.muted,
})
const rewindHint = (): Span => ({ text: "Press Esc again to rewind", fg: theme.muted })
export const problemNotice = (problem: string): Span => ({ text: `! ${problem}`, fg: theme.warning, bold: true })
export const modSpan = (notice: ModNotice): Span =>
  notice.error
    ? { text: `✗ ${notice.text}`, fg: theme.error, bold: true }
    : notice.problem
      ? problemNotice(notice.text)
      : { text: notice.text, fg: theme.muted }
export const startingNotice = (agent: string): Span => ({ text: `Starting ${agent}…`, fg: theme.muted })
export const updateSpan = (state: UpdateState): Span => ({
  text: updateText(state),
  fg: state.status === "failed" ? theme.warning : theme.muted,
})

export const recording = process.env["YELLOWCODE_RECORDING"] === "1"
const WARN_AT = 0.85

const LIMIT_NAMES: Record<string, string> = {
  five_hour: "5-hour",
  seven_day: "weekly",
  seven_day_opus: "weekly Opus",
  seven_day_sonnet: "weekly Sonnet",
}

function limitWindow(usage: Usage, type: string): Window | null {
  if (type === "five_hour") return usage.limits.fiveHour
  if (type === "seven_day") return usage.limits.week
  return usage.limits.models[type.replace(/^seven_day_/, "")] ?? null
}

const limitName = (type: string) => LIMIT_NAMES[type] ?? type.replaceAll("_", " ")

function waitText(state: NoticeState, until: number): Span {
  const { warning } = state.usage
  const left = until - state.now
  const time = left < 60_000 ? `${Math.max(0, Math.ceil(left / 1000))}s` : formatUntil(left)
  const limit = warning ? `${limitName(warning.type)} limit` : "Limit"
  return { text: `${limit} reached · continues in ${time} · esc cancels`, fg: theme.warning }
}

function warningText(usage: Usage, now: number): Span | null {
  const warning = usage.warning
  // Past its reset the limit has started over.
  if (!warning || (warning.resetsAt > 0 && warning.resetsAt <= now)) return null
  const name = limitName(warning.type)
  const resets = warning.resetsAt > 0 ? ` · resets in ${formatUntil(warning.resetsAt - now)}` : ""
  if (warning.status === "rejected") return { text: `${name} limit reached${resets}`, fg: theme.error }
  // Claude Code warns once a usage threshold is passed, which can be far below the limit; the sidebar shows the rest.
  const window = limitWindow(usage, warning.type)
  if (!window || window.utilization < WARN_AT) return null
  const used = Math.round(window.utilization * 100)
  const level =
    settings.usageText === "used"
      ? `You've used ${used}% of your ${name} limit`
      : `You have ${Math.max(0, 100 - used)}% of your ${name} limit left`
  return { text: `${level}${resets}`, fg: theme.warning }
}

function leftSpans(state: NoticeState): Span[] {
  if (state.quitArmed) return [quitHint([...state.stops, ...(state.limitWait === null ? [] : ["the wait"])])]
  if (state.rewindArmed) return [rewindHint()]
  if (state.note) return [{ text: state.note, fg: theme.muted }]
  if (state.held) return [{ text: `${state.agent} withdrew the request`, fg: theme.muted }]
  const live = state.replay === null && state.readOnly === null
  if (live && state.status === "ended") {
    const restart = state.restartable ? " · Enter: restart" : ""
    return [{ text: `✗ ${state.agent} exited · Ctrl+C: quit${restart}`, fg: theme.error }]
  }
  if (state.mcpFailure) return [{ text: `✗ ${state.mcpFailure} failed to connect`, fg: theme.error }]
  if (state.settingsProblem) return [problemNotice(state.settingsProblem)]
  if (state.mod) return [modSpan(state.mod)]
  if (state.limitWait !== null) return [waitText(state, state.limitWait)]
  const warning = state.limits ? warningText(state.usage, state.now) : null
  if (warning) return [warning]
  if (state.asking) return []
  if (live && state.goingBack) return [{ text: "Going back in the chat…", fg: theme.muted }]
  if (live && state.compacting !== null) return [{ text: `Compacting chat… ${state.compacting}s`, fg: theme.muted }]
  if (state.readOnly !== null) return [{ text: `${state.readOnly} · read-only chat`, fg: theme.muted }]
  if (live) return state.status === "starting" ? [startingNotice(state.agent)] : []
  const replay = state.replay
  if (replay === null) return []
  return [{ text: `▶ ${replay.file} · ${replay.speed} · ${STATUS_TEXT[replay.status()]}`, fg: theme.muted }]
}

export function noticeFor(state: NoticeState): Notice {
  const ended = state.replay === null && state.readOnly === null && state.status === "ended"
  // With the agent gone the ultracode key has nothing to change.
  const keys = [
    ...(ended || !state.modes ? [] : state.planHint ? [state.planHint] : hinted("mode", "mode")),
    ...hinted("sidebar", "sidebar"),
    ...(state.extraEffort && !ended ? hinted("ultracode", state.extraEffort) : []),
  ]
  const [sendNow] = hinted("send-now", "sends the queued message now")
  const [background] = hinted("background", "runs it in the background")
  const hints =
    state.sendNow && sendNow
      ? sendNow
      : state.backgroundable && background
        ? background
        : [...(state.interruptible ? ["esc interrupt"] : []), ...keys].join(" · ")
  return { left: leftSpans(state), right: state.asking || recording ? [] : [{ text: hints, fg: theme.muted }] }
}
