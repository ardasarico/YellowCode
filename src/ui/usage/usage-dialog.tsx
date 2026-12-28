import type { KeyEvent, RGBA } from "@opentui/core"
import { useTerminalDimensions } from "@opentui/solid"
import { createSignal, onMount, untrack } from "solid-js"
import type { AccountLimits, AccountWindow, UsageReport } from "../../agent/agent.ts"
import type { AgentKindId } from "../../agent/ids.ts"
import { errorText } from "../../errors.ts"
import { cut } from "../../text.ts"
import { theme } from "../../theme/theme.ts"
import { Dialog, panelWidth } from "../dialog/dialog.tsx"
import { PAD_X } from "../dialog/list-view.tsx"
import type { DialogItem } from "../dialog/list.ts"
import { formatClock, formatSpan, formatTokens, formatUntil, modelName, pad, plural } from "../format.ts"
import { levelColor, limitText } from "../meters.tsx"
import type { Span } from "../notice.ts"
import { resetTime } from "../sidebar.tsx"

const WIDTH = 80
const NAME = 16
const BAR = 22
const DAY = 24 * 60
const NAMES = new Map([
  [300, "5 hours"],
  [7 * DAY, "Week"],
  [30 * DAY, "Month"],
])

// The limits a provider last told, and when.
export type SeenLimits = { limits: AccountLimits; at: number }

// The account limits of every added provider. Nothing of them is kept past the run.
export type LimitsSource = {
  // The one in use first. `short`: the name for a tab.
  providers: () => { id: AgentKindId; name: string; short: string }[]
  // `never`: it has none to tell. `session`: it tells them only with an answer in a session of its own.
  reads: (id: AgentKindId) => "now" | "session" | "never"
  seen: (id: AgentKindId) => SeenLimits | null
  // Asks the provider now; rejects with why it did not say.
  read: (id: AgentKindId) => Promise<SeenLimits>
}

// What the session on the screen used, for an agent that has no report of its own.
export type SessionUse = { costUsd: number | null; context: { used: number; window: number | null } }

// `used`: from 0 to 1. `resetsAt` is null before the first use and after a start over.
type Limit = { name: string; used: number; resetsAt: number | null }

const line = (...spans: Span[]): DialogItem => ({ id: "line", spans })
const dim = (text: string): Span => ({ text, fg: theme.panelMuted })
const value = (text: string): Span => ({ text, fg: theme.text })
const gap = () => line()

function windowName({ minutes, model }: AccountWindow): string {
  const plain = minutes % DAY === 0 ? plural(minutes / DAY, "day") : plural(Math.round(minutes / 60), "hour")
  const length = NAMES.get(minutes) ?? plain
  return model === null ? length : `${model.charAt(0).toUpperCase()}${model.slice(1)} ${length.toLowerCase()}`
}

function limitOf(window: AccountWindow, now: number): Limit {
  // One that has started over since it was read is full again.
  const over = window.resetsAt !== null && window.resetsAt <= now
  const used = over ? 0 : Math.min(1, Math.max(0, window.utilization))
  return { name: windowName(window), used, resetsAt: over ? null : window.resetsAt }
}

// A week or more away, a weekday would not tell which.
const resetDay = (resetsAt: number, now: number) =>
  resetsAt - now < 7 * DAY * 60_000
    ? resetTime(resetsAt, now)
    : new Date(resetsAt).toLocaleDateString("en-US", { month: "short", day: "numeric" })

// The rows of `limits` in columns they share: name, a bar of what is used, the number, and when it starts over, as a
// time of day with `clock`. A narrow dialog gives up the bar's length and the word "resets" first.
function limitRows(limits: Limit[], now: number, room: number, clock: boolean, nameColor: RGBA) {
  const reset = ({ resetsAt }: Limit, words: boolean) => {
    if (resetsAt === null) return ""
    const when = clock ? resetDay(resetsAt, now) : formatUntil(resetsAt - now)
    return words ? `resets ${clock ? "" : "in "}${when}` : when
  }
  const longest = Math.max(0, ...limits.map(({ name }) => Bun.stringWidth(name)))
  const widest = (words: boolean) => Math.max(0, ...limits.map((limit) => reset(limit, words).length))
  let name = Math.max(NAME, longest + 2)
  let number = 11
  let bar = Math.min(BAR, room - name - number - widest(true) - 1)
  const words = bar >= 8
  if (!words) {
    number = 9
    const rest = number + widest(false) + 1
    name = Math.min(longest + 1, room - rest)
    bar = Math.min(BAR, room - name - rest)
    if (bar < 4) bar = 0
  }
  return limits.map((limit): DialogItem => {
    const percent = Math.round(limit.used * 100)
    // Full and empty only when it is so.
    const part = Math.max(1, Math.min(bar - 1, Math.round((bar * percent) / 100)))
    const filled = percent === 100 ? bar : percent === 0 || bar === 0 ? 0 : part
    const color = levelColor(limit.used)
    const said = limitText(limit.used).padStart(number)
    const when = reset(limit, words)
    const space = Math.max(1, room - name - bar - said.length - when.length)
    return line(
      { text: pad(cut(limit.name, name - 1), name), fg: nameColor },
      { text: "━".repeat(filled), fg: color },
      { text: "━".repeat(bar - filled), fg: theme.frame },
      { text: said, fg: color, bold: true },
      dim(when && `${" ".repeat(space)}${when}`),
    )
  })
}

// The tabs that fit in `room`, a run that holds the chosen one; "‹" and "›" mark the rest.
function tabSpans(labels: string[], chosen: number, room: number): Span[] {
  const last = labels.length - 1
  const widthOf = (from: number, to: number) =>
    labels.slice(from, to + 1).join("   ").length + (from > 0 ? 2 : 0) + (to < last ? 2 : 0)
  let from = chosen
  let to = chosen
  for (;;) {
    if (to < last && widthOf(from, to + 1) <= room) to++
    else if (from > 0 && widthOf(from - 1, to) <= room) from--
    else break
  }
  const tabs = labels.slice(from, to + 1).flatMap((label, index): Span[] => {
    const on = from + index === chosen
    return [dim(index === 0 ? "" : "   "), on ? { text: label, fg: theme.accent, bold: true } : dim(label)]
  })
  return [dim(from > 0 ? "‹ " : ""), ...tabs, dim(to < last ? " ›" : "")]
}

// Why a provider that was not asked, or answered, shows no limits.
function noneOf(name: string, reads: "now" | "session" | "never", answered: boolean): string | null {
  if (reads === "never") return `${name} reports no limits`
  if (answered) return `${name} reports no limits for this account`
  return reads === "session" ? `${name} reports limits only in a session of its own` : null
}

const planName = (plan: string) => (plan.includes(" ") ? plan : `${plan.charAt(0).toUpperCase()}${plan.slice(1)} plan`)

// The session's own numbers; the label column widens for a long model name.
function sessionRows(usage: UsageReport | null, session: SessionUse, room: number): DialogItem[] {
  const models = usage?.models.map((model) => ({ ...model, name: modelName(model.model) })) ?? []
  const column = Math.min(Math.max(NAME, ...models.map(({ name }) => name.length + 2)), Math.max(NAME, room - 16))
  const row = (label: string, ...values: Span[]) => line(dim(pad(cut(label, column - 1), column)), ...values)
  const costUsd = usage ? usage.costUsd : session.costUsd
  const cost = costUsd === null ? [] : [row("Cost", value(`$${costUsd.toFixed(2)}`))]
  if (!usage) {
    const { used, window } = session.context
    const of = window ? ` of ${formatTokens(window)}` : ""
    return [...cost, row("Context", value(`${formatTokens(used)}${of} tokens`))]
  }
  const { wallMs, linesAdded, linesRemoved } = usage
  return [
    ...cost,
    ...(wallMs === null ? [] : [row("Time", value(formatSpan(wallMs)))]),
    ...(linesAdded === null || linesRemoved === null
      ? []
      : [row("Lines", { text: `+${linesAdded}`, fg: theme.success }, { text: ` −${linesRemoved}`, fg: theme.error })]),
    ...models.map(({ name, input, output }) =>
      row(name, value(`${formatTokens(input)} in, ${formatTokens(output)} out`)),
    ),
  ]
}

// How far the limits are, of every added provider at once and of each on its own tab; for the one in use what the
// session used too.
export function UsageDialog(props: {
  source: LimitsSource
  // The provider in use.
  inUse: AgentKindId
  // Its own report of the session, limits included; absent where it has none.
  report?: () => Promise<UsageReport>
  session: SessionUse
  onClose: () => void
}) {
  const providers = () => props.source.providers()
  // The provider of the tab shown; null for All.
  const [shown, setShown] = createSignal(untrack(() => (providers().length > 1 ? null : props.inUse)))
  const [usage, setUsage] = createSignal<UsageReport | null>(null)
  // By provider: its limits, or why they could not be read; absent while it is asked.
  const [read, setRead] = createSignal<ReadonlyMap<AgentKindId, SeenLimits | string>>(new Map())
  const settle = (id: AgentKindId, result: SeenLimits | string) => setRead((all) => new Map(all).set(id, result))
  const dimensions = useTerminalDimensions()
  const room = () => panelWidth(dimensions().width, WIDTH) - 2 * PAD_X

  // Each is asked once, all at once.
  onMount(() => {
    const { inUse } = props
    for (const { id } of providers()) {
      if ((id === inUse && props.report) || props.source.reads(id) !== "now") continue
      props.source.read(id).then(
        (seen) => settle(id, seen),
        (error: unknown) => settle(id, errorText(error)),
      )
    }
    props.report?.().then(
      (report) => {
        setUsage(report)
        settle(inUse, { limits: report.account, at: Date.now() })
      },
      (error: unknown) => settle(inUse, errorText(error)),
    )
  })

  const step = (by: 1 | -1) => {
    const ids = [null, ...providers().map(({ id }) => id)]
    const next = ids[(ids.indexOf(shown()) + by + ids.length) % ids.length]
    if (next !== undefined) setShown(() => next)
  }
  const onKey = (key: KeyEvent) => {
    if (key.ctrl || key.meta || providers().length < 2) return false
    if (key.name === "right" || (key.name === "tab" && !key.shift)) step(1)
    else if (key.name === "left" || key.name === "tab") step(-1)
    else return false
    return true
  }

  // A provider's limits as far as they are known now.
  const known = ({ id, name }: { id: AgentKindId; name: string }, now: number) => {
    const result = read().get(id)
    const fresh = typeof result === "object"
    const last = fresh ? result : props.source.seen(id)
    const reads = props.source.reads(id)
    const limits = last?.limits.windows.map((window) => limitOf(window, now)) ?? []
    return {
      name,
      limits,
      plan: last?.limits.plan ?? null,
      asOf: !fresh && last && limits.length > 0 ? formatClock(last.at) : null,
      pending: result === undefined && (reads === "now" || (id === props.inUse && props.report !== undefined)),
      failed: typeof result === "string" ? `Couldn't read the limits: ${result}` : null,
      reads,
      fresh,
    }
  }

  const all = (now: number): DialogItem[] => {
    const blocks = providers()
      .map((provider) => known(provider, now))
      .filter(({ limits, pending, failed }) => limits.length > 0 || pending || failed)
    if (blocks.length === 0) return [line(dim("None of your providers has limits to show"))]
    const rows = limitRows(
      blocks.flatMap(({ limits }) => limits),
      now,
      room(),
      false,
      theme.panelMuted,
    )
    const lines: DialogItem[] = []
    for (const { name, limits, asOf, pending, failed } of blocks) {
      if (lines.length > 0) lines.push(gap())
      lines.push(line({ text: name, fg: theme.text, bold: true }, dim(asOf ? `  as of ${asOf}` : "")))
      lines.push(...rows.splice(0, limits.length))
      if (failed) lines.push(line(dim(failed)))
      // Holds the place of the usual two rows, so that an answer moves little.
      if (pending && limits.length === 0) lines.push(line(dim("Reading…")), gap())
    }
    return lines
  }

  const providerOf = (id: AgentKindId) => providers().find((one) => one.id === id) ?? { id, name: id }

  const one = (id: AgentKindId, now: number): DialogItem[] => {
    const { name, limits, asOf, pending, failed, reads, fresh } = known(providerOf(id), now)
    const why = failed ?? (pending ? "Reading…" : limits.length > 0 ? null : noneOf(name, reads, fresh))
    const note = [asOf && `As of ${asOf}`, why].filter(Boolean).join(" · ")
    const top = [
      ...limitRows(limits, now, room(), true, theme.text),
      ...(note ? [line(dim(note))] : []),
      ...(pending && limits.length === 0 ? [gap()] : []),
    ]
    if (id !== props.inUse) return top
    const waiting = props.report && usage() === null && !read().has(id)
    const rows = waiting ? [line(dim("Reading…"))] : sessionRows(usage(), props.session, room())
    return [...top, gap(), line({ text: "This session", fg: theme.accent, bold: true }), ...rows]
  }

  // The tabs, with the plan of the one shown at their right; a single provider has only that line, for its plan.
  const head = (now: number): DialogItem[] => {
    const id = shown()
    const list = providers()
    const plan = id === null ? null : known(providerOf(id), now).plan
    const labels = ["All", ...list.map(({ short }) => short)]
    const chosen = list.findIndex((provider) => provider.id === id) + 1
    const spans =
      list.length > 1 ? tabSpans(labels, chosen, room()) : plan ? [{ text: list[0]?.name ?? "", fg: theme.text }] : []
    if (spans.length === 0) return []
    const space = room() - spans.reduce((sum, span) => sum + span.text.length, 0)
    const right = plan ? planName(plan) : ""
    const fits = right && space >= right.length + 2
    return [line(...spans, dim(fits ? right.padStart(space) : "")), gap()]
  }

  const rows = () => {
    const now = Date.now()
    const id = shown()
    return [...head(now), ...(id === null ? all(now) : one(id, now))]
  }

  return (
    <Dialog
      title="Usage"
      width={WIDTH}
      sections={[{ title: "", rows: rows() }]}
      footer={[...(providers().length > 1 ? [{ key: "←→", action: "provider" }] : []), { key: "esc", action: "close" }]}
      search={false}
      view={`usage:${shown() ?? ""}`}
      onEnter={() => {}}
      onKey={onKey}
      onEscape={props.onClose}
    />
  )
}
