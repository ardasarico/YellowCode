import { useKeyboard, useTerminalDimensions } from "@opentui/solid"
import { createMemo, createSignal, Index, Show } from "solid-js"
import { theme } from "../../theme/theme.ts"
import { pressed } from "../../keys/keymap.ts"
import { panelWidth } from "../dialog/dialog.tsx"
import { Frame } from "../dialog/frame.tsx"
import { type DialogLine, jumpStep, scrollWindow } from "../dialog/list.ts"
import { useListMouse } from "../dialog/list-mouse.ts"
import { Footer, Line, onAccent, PAD_X } from "../dialog/list-view.tsx"
import { SearchField } from "../dialog/search-field.tsx"
import { clearsSearch, editText, usePastedLine } from "../dialog/typing.ts"
import { cut } from "../../text.ts"
import { type PaletteRow, type RankedRow, rankRows } from "./rows.ts"

const WIDTH = 88
const LIST_ROWS = 14
// The title and the blank under it, the search field and its blank, the blank over the footer, the footer, and one
// padding row on each side.
const FIXED_ROWS = 2 + 3 + 2 + 2
const KIND_WIDTH = "command".length
const GAP = 2

const FOOTER = [
  { key: "↑↓", action: "select", needsRow: true },
  { key: "enter", action: "run", needsRow: true },
  { key: "esc", action: "close" },
]

const width = (text: string) => Bun.stringWidth(text)

// The name with its matched run apart, the description cut to the room left, and the right end: the kind, then the
// shortcut in a column the rows share.
function rowParts(ranked: RankedRow, room: number, shortcutWidth: number) {
  const { row, match, alias } = ranked
  const slash = row.target.kind === "command" ? "/" : ""
  const shortcut = shortcutWidth > 0 ? " ".repeat(GAP) + (row.shortcut ?? "").padStart(shortcutWidth) : ""
  const right = row.target.kind.padEnd(KIND_WIDTH) + shortcut
  const left = Math.max(0, room - width(right) - GAP)
  const shown = alias ?? row.name
  const run = match ?? { start: 0, end: 0 }
  const pieces =
    alias === undefined
      ? [`${slash}${shown.slice(0, run.start)}`, shown.slice(run.start, run.end), shown.slice(run.end)]
      : [
          `${slash}${row.name} (${shown.slice(0, run.start)}`,
          shown.slice(run.start, run.end),
          `${shown.slice(run.end)})`,
        ]
  const name = cut(pieces.join(""), left)
  const [before = "", strong = ""] = pieces
  const descriptionRoom = left - width(name) - GAP
  const description = row.description && descriptionRoom > 3 ? cut(row.description, descriptionRoom) : ""
  const used = width(name) + (description ? GAP + width(description) : 0)
  return {
    before: name.slice(0, before.length),
    strong: name.slice(before.length, before.length + strong.length),
    after: name.slice(before.length + strong.length),
    description: description ? " ".repeat(GAP) + description : "",
    gap: " ".repeat(Math.max(0, room - used - width(right))),
    right,
  }
}

// One search over everything the user can do. Enter hands the selected row to `onRun`.
export function PaletteDialog(props: { rows: PaletteRow[]; onRun: (row: PaletteRow) => void; onClose: () => void }) {
  const dimensions = useTerminalDimensions()
  const [query, setQuery] = createSignal("")
  // The row's id, so the selection stays on it when the rows change under the dialog.
  const [chosen, setChosen] = createSignal<string | null>(null)
  const ranked = createMemo(() => rankRows(props.rows, query()))
  const selected = createMemo(() =>
    Math.max(
      0,
      ranked().findIndex(({ row }) => row.id === chosen()),
    ),
  )
  const choose = (index: number) => setChosen(ranked()[index]?.row.id ?? null)
  const search = (text: string) => {
    setQuery(text)
    setChosen(null)
  }

  const panel = () => panelWidth(dimensions().width, WIDTH)
  const inner = () => Math.max(0, panel() - PAD_X * 2)
  const listRows = () => Math.max(1, Math.min(LIST_ROWS, dimensions().height - 2 - FIXED_ROWS))
  const height = () => FIXED_ROWS + listRows()
  const shortcutWidth = createMemo(() => Math.max(0, ...props.rows.map((row) => width(row.shortcut ?? ""))))

  const lines = createMemo(() =>
    ranked().map(({ row }): DialogLine => ({ kind: "row", row: { id: row.id, label: row.name } })),
  )
  const mouse = useListMouse({
    selected: () => ranked()[selected()]?.row.id,
    pick: () => (id) => setChosen(id),
    count: () => lines().length,
    rows: listRows,
    view: () => scroll(),
    reset: query,
  })
  const scroll = createMemo<ReturnType<typeof scrollWindow>>((previous) => {
    const at = mouse.wheeled() ?? selected()
    return scrollWindow(lines(), listRows(), at, at, previous?.start ?? 0)
  })
  const shown = () => ranked().slice(scroll().start, scroll().end)

  usePastedLine((line) => search(query() + line))

  useKeyboard((key) => {
    key.stopPropagation()
    key.preventDefault()
    const jump = jumpStep(key, listRows() - 1)
    if (pressed("palette", key)) props.onClose()
    else if (key.name === "escape") {
      if (query()) search("")
      else props.onClose()
    } else if (jump !== null) choose(Math.max(0, Math.min(ranked().length - 1, selected() + jump)))
    else if (key.name === "up") choose(Math.max(0, selected() - 1))
    else if (key.name === "down") choose(Math.min(ranked().length - 1, selected() + 1))
    else if (key.name === "return") {
      const row = ranked()[selected()]?.row
      if (row) props.onRun(row)
    } else {
      const text = editText(query(), key)
      if (text !== null) search(text)
    }
  })

  const footer = () => {
    const items = FOOTER.filter((item) => !item.needsRow || ranked().length > 0)
    return query() ? clearsSearch(items) : items
  }

  const Row = (rowProps: { ranked: RankedRow; selected: boolean }) => {
    const parts = () => rowParts(rowProps.ranked, inner(), shortcutWidth())
    return (
      <Show
        when={rowProps.selected}
        fallback={
          <box height={1} paddingLeft={PAD_X} onMouseDown={(event) => mouse.click(event, rowProps.ranked.row.id)}>
            <text wrapMode="none">
              <span style={{ fg: theme.text }}>{parts().before}</span>
              <span style={{ fg: theme.text, bold: true }}>{parts().strong}</span>
              <span style={{ fg: theme.text }}>{parts().after}</span>
              <span style={{ fg: theme.panelMuted }}>{parts().description}</span>
              {parts().gap}
              <span style={{ fg: theme.panelMuted }}>{parts().right}</span>
            </text>
          </box>
        }
      >
        <box
          height={1}
          marginLeft={PAD_X - 3}
          width={inner() + 6}
          paddingLeft={1}
          backgroundColor={theme.accent}
          onMouseDown={(event) => mouse.click(event, rowProps.ranked.row.id)}
        >
          <text wrapMode="none">
            <span style={{ fg: onAccent(), bold: true }}>{`● ${parts().before}${parts().strong}${parts().after}`}</span>
            <span style={{ fg: onAccent() }}>{`${parts().description}${parts().gap}${parts().right}`}</span>
          </text>
        </box>
      </Show>
    )
  }

  return (
    <Frame
      panel={{
        x: Math.floor((dimensions().width - panel()) / 2),
        y: Math.max(0, Math.floor((dimensions().height - height()) / 2)),
        width: panel(),
        height: height(),
      }}
    >
      <Line
        left={{ text: "Command palette", fg: theme.text }}
        right={{ text: "esc", fg: theme.panelMuted }}
        bold
        width={inner()}
      />
      <box height={1} />
      <SearchField
        query={query()}
        placeholder="Search commands, actions, models, sessions and settings"
        focused
        width={inner()}
      />
      <box height={1} />
      <box height={listRows() + 1} flexDirection="column" overflow="hidden" onMouseScroll={mouse.wheel}>
        <Show when={ranked().length === 0}>
          <Line left={{ text: `Nothing matches "${query()}".`, fg: theme.panelMuted }} width={inner()} />
        </Show>
        <Show when={scroll().start > 0}>
          <Line left={{ text: `↑ ${scroll().above} more`, fg: theme.panelFaint }} width={inner()} />
        </Show>
        <Index each={shown()}>
          {(row, index) => <Row ranked={row()} selected={scroll().start + index === selected()} />}
        </Index>
        <Show when={scroll().end < ranked().length}>
          <Line left={{ text: `↓ ${scroll().below} more`, fg: theme.panelFaint }} width={inner()} />
        </Show>
      </box>
      <Footer items={footer()} width={inner()} />
    </Frame>
  )
}
