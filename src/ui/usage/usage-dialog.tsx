import type { KeyEvent } from "@opentui/core"
import { createEffect, createSignal, on, onMount, untrack } from "solid-js"
import type { AccountLimits, AccountWindow, UsageReport } from "../../agent/agent.ts"
import type { AgentKindId } from "../../agent/ids.ts"
import { theme } from "../../theme/theme.ts"
import { Dialog } from "../dialog/dialog.tsx"
import type { DialogItem, DialogSection } from "../dialog/list.ts"
import { formatClock, formatDuration, formatTokens, formatUntil, modelName } from "../format.ts"
import { levelColor } from "../meters.tsx"
import type { Span } from "../notice.ts"
import { resetTime } from "../sidebar.tsx"
import { errorText } from "../../errors.ts"

const WIDTH = 72
const BAR = 12
const LABEL = 16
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
  // The one in use first.
  providers: () => { id: AgentKindId; name: string }[]
  // `never`: it has none to tell. `session`: it tells them only with an answer in a session of its own.
  reads: (id: AgentKindId) => "now" | "session" | "never"
  seen: (id: AgentKindId) => SeenLimits | null
  // Asks the provider now; rejects with why it did not say.
  read: (id: AgentKindId) => Promise<SeenLimits>
}

// What the session on the screen used, for an agent that has no report of its own.
export type SessionUse = { costUsd: number | null; context: { used: number; window: number | null } }

const line = (id: string, label: string, value: string): DialogItem => ({
  id,
  spans: [
    { text: label.padEnd(LABEL), fg: theme.panelMuted },
    { text: value, fg: theme.text },
  ],
})

const note = (id: string, text: string): DialogItem => ({ id, spans: [{ text, fg: theme.panelMuted }] })

function windowName({ minutes, model }: AccountWindow): string {
  const plain = minutes % DAY === 0 ? `${minutes / DAY} days` : `${Math.round(minutes / 60)} hours`
  const length = NAMES.get(minutes) ?? plain
  return model === null ? length : `${model.charAt(0).toUpperCase()}${model.slice(1)} ${length.toLowerCase()}`
}

function windowRow(window: AccountWindow, now: number, column: number): DialogItem {
  // One that has started over since it was read is full again.
  const over = window.resetsAt !== null && window.resetsAt <= now
  const used = over ? 0 : Math.min(1, Math.max(0, window.utilization))
  const filled = Math.round(used * BAR)
  const name = windowName(window)
  const reset =
    window.resetsAt === null || over
      ? ""
      : ` · ${formatUntil(window.resetsAt - now)} · ${resetTime(window.resetsAt, now)}`
  return {
    id: `limit:${name}`,
    spans: [
      { text: name.padEnd(column), fg: theme.panelMuted },
      { text: "▇".repeat(filled), fg: levelColor(used) },
      { text: "▁".repeat(BAR - filled), fg: theme.panelFaint },
      { text: `  ${100 - Math.round(used * 100)}% left`, fg: levelColor(used) },
      { text: reset, fg: theme.panelMuted },
    ],
  }
}

function reportSections(usage: UsageReport): DialogSection[] {
  const { costUsd, wallMs, apiMs, linesAdded, linesRemoved } = usage
  const session = [
    ...(costUsd === null ? [] : [line("cost", "Cost", `$${costUsd.toFixed(2)}`)]),
    ...(wallMs === null
      ? []
      : [line("time", "Time", `${formatDuration(wallMs)}${apiMs === null ? "" : ` · API ${formatDuration(apiMs)}`}`)]),
    ...(linesAdded === null || linesRemoved === null
      ? []
      : [line("lines", "Lines", `+${linesAdded} −${linesRemoved}`)]),
  ]
  const models = usage.models.flatMap((model): DialogItem[] => [
    line(
      `model:${model.model}`,
      modelName(model.model),
      `in ${formatTokens(model.input)} · out ${formatTokens(model.output)}`,
    ),
    line(
      `cache:${model.model}`,
      "",
      `cache read ${formatTokens(model.cacheRead)} · write ${formatTokens(model.cacheWrite)}`,
    ),
  ])
  return [{ title: "This session", rows: session }, ...(models.length > 0 ? [{ title: "Models", rows: models }] : [])]
}

function sessionSection({ costUsd, context }: SessionUse): DialogSection {
  const window = context.window ? ` of ${formatTokens(context.window)}` : ""
  return {
    title: "This session",
    rows: [
      ...(costUsd === null ? [] : [line("cost", "Cost", `$${costUsd.toFixed(2)}`)]),
      line("context", "Context", `${formatTokens(context.used)}${window} tokens`),
    ],
  }
}

// What is left of the limits of the provider in use, the others one key away; for the one in use what the session used
// too.
export function UsageDialog(props: {
  source: LimitsSource
  // The provider in use.
  inUse: AgentKindId
  // Its own report of the session, limits included; absent where it has none.
  report?: () => Promise<UsageReport>
  session: SessionUse
  onClose: () => void
}) {
  const [shown, setShown] = createSignal(untrack(() => props.inUse))
  const [usage, setUsage] = createSignal<UsageReport | null>(null)
  // By provider: its limits, or why they could not be read; absent while it is asked.
  const [read, setRead] = createSignal<ReadonlyMap<AgentKindId, SeenLimits | string>>(new Map())
  const settle = (id: AgentKindId, result: SeenLimits | string) => setRead((all) => new Map(all).set(id, result))

  createEffect(
    on(shown, (id) => {
      if (read().has(id) || (id === props.inUse && props.report) || props.source.reads(id) !== "now") return
      props.source.read(id).then(
        (seen) => settle(id, seen),
        (error: unknown) => settle(id, errorText(error)),
      )
    }),
  )
  onMount(() => {
    const { inUse } = props
    props.report?.().then(
      (report) => {
        setUsage(report)
        settle(inUse, { limits: report.account, at: Date.now() })
      },
      (error: unknown) => settle(inUse, errorText(error)),
    )
  })

  const providers = () => props.source.providers()
  const step = (by: 1 | -1) => {
    const ids = providers().map(({ id }) => id)
    const next = ids[(ids.indexOf(shown()) + by + ids.length) % ids.length]
    if (next !== undefined) setShown(next)
  }
  const onKey = (key: KeyEvent) => {
    if (key.ctrl || key.meta) return false
    if (key.name === "right" || (key.name === "tab" && !key.shift)) step(1)
    else if (key.name === "left" || key.name === "tab") step(-1)
    else return false
    return true
  }

  const names = (): DialogSection[] => {
    if (providers().length < 2) return []
    const spans = providers().flatMap(({ id, name }, index): Span[] => [
      { text: index === 0 ? "" : "   ", fg: theme.panelMuted },
      id === shown() ? { text: name, fg: theme.accent, bold: true } : { text: name, fg: theme.panelMuted },
    ])
    return [
      {
        title: "",
        rows: [
          { id: "providers", spans },
          { id: "gap", spans: [] },
        ],
      },
    ]
  }

  const limits = (now: number): DialogSection => {
    const id = shown()
    const name = providers().find((one) => one.id === id)?.name ?? id
    const result = read().get(id)
    const fresh = typeof result === "object"
    const last = fresh ? result : props.source.seen(id)
    const plan = last?.limits.plan
    const title = plan ? `Limits · ${plan.charAt(0).toUpperCase()}${plan.slice(1)}` : "Limits"
    const windows = last?.limits.windows ?? []
    // A long name, such as Copilot's, moves every bar over.
    const column = Math.max(LABEL, ...windows.map((window) => windowName(window).length + 2))
    const rows = windows.map((window) => windowRow(window, now, column))
    if (fresh) return { title, rows: rows.length > 0 ? rows : [note("none", `${name} has none for this account`)] }
    const reads = props.source.reads(id)
    const why =
      typeof result === "string"
        ? `Could not read them: ${result}`
        : reads === "never"
          ? `${name} does not tell any`
          : reads === "session"
            ? `${name} tells them with an answer in a session of its own`
            : "Reading them…"
    const old = last && rows.length > 0 ? [note("as-of", `As of ${formatClock(last.at)}`)] : []
    return { title, rows: [...rows, ...old, note("why", why)] }
  }

  const sections = (): DialogSection[] => {
    const report = usage()
    const session = report ? reportSections(report) : [sessionSection(props.session)]
    return [...names(), limits(Date.now()), ...(shown() === props.inUse ? session : [])]
  }

  return (
    <Dialog
      title="Usage"
      width={WIDTH}
      sections={sections()}
      footer={[...(providers().length > 1 ? [{ key: "←→", action: "provider" }] : []), { key: "esc", action: "close" }]}
      search={false}
      view="usage"
      onEnter={() => {}}
      onKey={onKey}
      onEscape={props.onClose}
    />
  )
}
