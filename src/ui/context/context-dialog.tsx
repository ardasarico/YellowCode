import type { RGBA } from "@opentui/core"
import { useTerminalDimensions } from "@opentui/solid"
import { createSignal, onMount } from "solid-js"
import type { ContextReport } from "../../agent/agent.ts"
import { tildePath } from "../../rewind/common.ts"
import { theme } from "../../theme/theme.ts"
import { Dialog, panelWidth } from "../dialog/dialog.tsx"
import { PAD_X } from "../dialog/list-view.tsx"
import type { DialogItem, DialogRow, DialogSection } from "../dialog/list.ts"
import { mix } from "../color.ts"
import { formatTokens, modelName } from "../format.ts"

const WIDTH = 80
const message = (text: string): DialogSection[] => [
  { title: "", rows: [{ id: "message", spans: [{ text, fg: theme.panelMuted }] }] },
]

const percent = (tokens: number, max: number) => `${max > 0 ? Math.round((tokens / max) * 100) : 0}%`

type Category = ContextReport["categories"][number]

// What claude keeps out of the window until a tool search asks for it.
const DEFERRED = / \(deferred\)$/

// The files or tools a category holds; a category opens only when it has some.
const entriesOf = (usage: ContextReport, category: Category) =>
  category.holds === "files"
    ? usage.files.map((file) => [tildePath(file.path), file.tokens] as const)
    : category.holds === "tools"
      ? usage.tools
          .filter((tool) => tool.loaded !== DEFERRED.test(category.name))
          .map((tool) => [`${tool.server} · ${tool.name}`, tool.tokens] as const)
      : []

// Every category its own colour: the theme's agent colours and its error colour, then paler ones of the same. The accent
// is the selected row's.
function colorAt(index: number): RGBA {
  const base = [...theme.agents, theme.error].filter((color) => !color.equals(theme.accent))
  const color = base[index % base.length] ?? theme.accent
  return index < base.length ? color : mix(color, theme.muted, 0.5)
}

const LABEL_COLUMN = 27
const VALUE_WIDTH = 11
const MAX_BAR = 26

const bySize = (kept: Category[]) => kept.toSorted((a, b) => b.tokens - a.tokens)
const sum = (kept: Category[]) => formatTokens(kept.reduce((total, category) => total + category.tokens, 0))

function sectionsOf(usage: ContextReport, open: ReadonlySet<string>, width: number): DialogSection[] {
  const used = bySize(usage.categories.filter((category) => category.kind === "used"))
  const deferred = bySize(usage.categories.filter((category) => DEFERRED.test(category.name)))
  const rest = usage.categories.filter((category) => category.kind !== "used" && !deferred.includes(category))
  const largest = used[0]?.tokens ?? 0
  const room = Math.max(1, Math.min(MAX_BAR, width - LABEL_COLUMN - VALUE_WIDTH))

  const total = `${formatTokens(usage.used)} of ${formatTokens(usage.window)} tokens`
  const model = modelName(usage.model)
  const filled =
    usage.window > 0
      ? Math.min(width, Math.max(usage.used > 0 ? 1 : 0, Math.round((usage.used / usage.window) * width)))
      : 0
  const rows = (kept: Category[], bars: boolean): DialogItem[] =>
    kept.flatMap((category, index): DialogItem[] => {
      const entries = entriesOf(usage, category)
      const opened = open.has(category.id)
      const color = bars ? colorAt(index) : undefined
      const cells = largest > 0 ? Math.max(1, Math.round((category.tokens / largest) * room)) : 0
      return [
        {
          id: category.id,
          label: category.name.replace(DEFERRED, ""),
          detail: bars ? "█".repeat(cells) : "",
          detailColor: color,
          value: `${formatTokens(category.tokens)}${entries.length === 0 ? "  " : opened ? " ▾" : " ›"}`,
          marker: color ? { text: "■", fg: color } : undefined,
          labelColor: color ? undefined : theme.panelMuted,
        },
        ...(opened
          ? entries
              .toSorted(([, a], [, b]) => b - a)
              .map(([name, tokens]) => ({
                id: `${category.id}:${name}`,
                indent: 4,
                spans: [
                  { text: `${formatTokens(tokens).padStart(6)}  `, fg: theme.panelMuted },
                  { text: name, fg: theme.text },
                ],
              }))
          : []),
      ]
    })
  return [
    {
      title: "",
      rows: [
        {
          id: "total",
          spans: [
            { text: total, fg: theme.text, bold: true },
            { text: model.padStart(Math.max(model.length + 2, width - total.length)), fg: theme.panelMuted },
          ],
        },
        {
          id: "bar",
          spans: [
            { text: "━".repeat(filled), fg: theme.accent },
            { text: "━".repeat(width - filled), fg: theme.frame },
          ],
        },
        { id: "gap", spans: [] },
      ],
    },
    { title: `In use · ${formatTokens(usage.used)}`, rows: rows(used, true) },
    ...(deferred.length > 0
      ? [{ title: `Loaded only when needed · ${sum(deferred)}`, rows: rows(deferred, false) }]
      : []),
    {
      title: "",
      rows: [
        {
          id: "rest",
          spans: [
            {
              text: rest.map((category) => `${category.name} ${formatTokens(category.tokens)}`).join(" · "),
              fg: theme.panelMuted,
            },
          ],
        },
      ],
    },
  ]
}

// The bar and the total, for an agent that counts no categories.
function totalOf(usage: ContextReport, agent: string, barWidth: number): DialogSection[] {
  const bar = barWidth - 6
  const filled = usage.window > 0 ? Math.min(bar, Math.round((usage.used / usage.window) * bar)) : 0
  const used = formatTokens(usage.used)
  return [
    {
      title: "",
      rows: [
        {
          id: "bar",
          spans: [
            { text: "█".repeat(filled), fg: theme.accent },
            { text: "░".repeat(bar - filled), fg: theme.panelFaint },
            { text: `  ${percent(usage.used, usage.window)}`, fg: theme.text },
          ],
        },
        { id: "gap", spans: [] },
        {
          id: "total",
          spans: [
            {
              text: `${usage.window > 0 ? `${used} of ${formatTokens(usage.window)}` : used} tokens used`,
              fg: theme.text,
            },
          ],
        },
        { id: "note", spans: [{ text: `${agent} doesn't break this down further.`, fg: theme.panelMuted }] },
      ],
    },
  ]
}

// What fills the context window, from the agent's own count. `total` names the agent when it counts no categories.
export function ContextDialog(props: { load: () => Promise<ContextReport>; total?: string; onClose: () => void }) {
  const [usage, setUsage] = createSignal<ContextReport | null>(null)
  const [problem, setProblem] = createSignal<string | null>(null)
  const [open, setOpen] = createSignal(new Set<string>())
  // The bar fills the dialog, which narrows with a narrow terminal.
  const dimensions = useTerminalDimensions()
  const bar = () => Math.max(8, panelWidth(dimensions().width, WIDTH) - 2 * PAD_X)
  onMount(() => {
    props.load().then(setUsage, (error: unknown) => setProblem(error instanceof Error ? error.message : String(error)))
  })
  const opens = (row: DialogRow | undefined) => {
    const shown = usage()
    const category = shown?.categories.find((entry) => entry.id === row?.id)
    return shown !== null && category !== undefined && entriesOf(shown, category).length > 0
  }
  return (
    <Dialog
      title={(() => {
        const shown = usage()
        return props.total !== undefined && shown ? `Context · ${shown.model}` : "Context"
      })()}
      width={WIDTH}
      sections={(() => {
        const shown = usage()
        if (shown && props.total !== undefined) return totalOf(shown, props.total, bar())
        if (shown) return sectionsOf(shown, open(), bar())
        const failed = problem()
        return message(failed ? `Could not read the context: ${failed}` : "Reading the context…")
      })()}
      footer={
        props.total === undefined
          ? (row) => [
              { key: "↑↓", action: "select", needsRow: true },
              ...(opens(row) ? [{ key: "enter", action: open().has(row?.id ?? "") ? "fold" : "open" }] : []),
              { key: "esc", action: "close" },
            ]
          : [{ key: "esc", action: "close" }]
      }
      search={false}
      view="context"
      onEnter={(row) => {
        if (!opens(row)) return
        setOpen((previous) => {
          const next = new Set(previous)
          if (!next.delete(row.id)) next.add(row.id)
          return next
        })
      }}
      onKey={() => false}
      onEscape={props.onClose}
    />
  )
}
