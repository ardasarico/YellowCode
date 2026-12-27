import { RGBA, TextAttributes } from "@opentui/core"
import { createEffect, createMemo, Index, Show } from "solid-js"
import { theme } from "../../theme/theme.ts"
import { cutStart } from "../format.ts"
import { cut } from "../../text.ts"
import type { Span } from "../notice.ts"
import { useListMouse } from "./list-mouse.ts"
import {
  type DialogLine,
  type DialogRow,
  type DialogSection,
  type DialogText,
  isRow,
  MORE_MIN_ROWS,
  scrollWindow,
} from "./list.ts"

// An action that works on the selected row is hidden while no row matches.
export type FooterAction = { action: string; key: string; needsRow?: boolean }

export const PAD_X = 4

export const fill = () => theme.background ?? theme.tile ?? theme.canvas
export const onAccent = () => theme.background ?? RGBA.fromIndex(0)
const width = (text: string) => Bun.stringWidth(text)

// What a value may take: a long one leaves the label its own width, up to half the row.
const valueRoom = (label: string, room: number) =>
  label ? Math.max(0, room - Math.min(width(label), Math.floor(room / 2)) - 1) : room

function spread(left: string, right: string, room: number) {
  const value = cut(right, valueRoom(left, room))
  const label = cut(left, Math.max(0, room - width(value) - 1))
  return { label, gap: " ".repeat(Math.max(0, room - width(label) - width(value))), value }
}

function rowParts(row: DialogRow, value: string, room: number, tagColumn: number) {
  const cutValue = () =>
    row.typing ? cutStart(value, Math.max(0, room - width(row.label) - 1)) : cut(value, valueRoom(row.label, room))
  const right = value ? cutValue() : ""
  const left = Math.max(0, room - width(right) - (right ? 1 : 0))
  let label = row.typing && !value ? cutStart(row.label, left) : cut(row.label, left)
  let tag = ""
  if (row.mark && left > width(row.mark) + 2) {
    tag = `  ${row.mark}`
    label = cut(row.label, left - width(tag))
  } else if (row.tag && tagColumn > 0 && left > tagColumn) {
    label = cut(row.label, Math.min(left, tagColumn - 2))
    tag = cut(`${" ".repeat(tagColumn - width(label))}${row.tag}`, left - width(label))
  }
  const gap = " ".repeat(Math.max(0, room - width(label) - width(tag) - width(right)))
  return { label, tag, pad: "", detail: "", gap, value: right }
}

function detailParts(row: DialogRow, value: string, room: number, column: number) {
  const right = value ? cut(value, valueRoom(row.label, room)) : ""
  const left = Math.max(0, room - width(right) - (right ? 1 : 0))
  const head = Math.min(column - 1, left)
  const label = cut(row.label, head)
  const tag = row.tag && head - width(label) > 1 ? cut(` ${row.tag}`, head - width(label)) : ""
  const detail = row.detail && left > column ? cut(row.detail, left - column) : ""
  const pad = detail ? " ".repeat(Math.max(0, column - width(label) - width(tag))) : ""
  const gap = " ".repeat(Math.max(0, room - width(label) - width(tag) - width(pad) - width(detail) - width(right)))
  return { label, tag, pad, detail, gap, value: right }
}

function cutSpans(spans: Span[], room: number): Span[] {
  const kept: Span[] = []
  let left = room
  for (const span of spans) {
    if (left <= 0) break
    const text = cut(span.text, left)
    kept.push({ ...span, text })
    left -= width(text)
  }
  return kept
}

export function Line(props: { left: Span; right?: Span; bold?: boolean; width: number; pad?: number }) {
  const parts = () => spread(props.left.text, props.right?.text ?? "", props.width)
  return (
    <box height={1} paddingLeft={props.pad ?? PAD_X}>
      <text wrapMode="none">
        <span style={{ fg: props.left.fg, bold: props.bold }}>{parts().label}</span>
        {parts().gap}
        <span style={{ fg: props.right?.fg }}>{parts().value}</span>
      </text>
    </box>
  )
}

const Cursor = () => <span style={{ bg: theme.text }}> </span>

// A line of text being typed, with the cursor at its end; the placeholder while it is empty.
export function InputRow(props: { text: string; placeholder: string; width: number }) {
  return (
    <box height={1}>
      <Show
        when={props.text}
        fallback={
          <text wrapMode="none">
            <Cursor />
            <span style={{ fg: theme.panelMuted }}>{props.placeholder}</span>
          </text>
        }
      >
        <text wrapMode="none">
          <span style={{ fg: theme.text }}>{cutStart(props.text, Math.max(0, props.width - 1))}</span>
          <Cursor />
        </text>
      </Show>
    </box>
  )
}

const SEPARATOR = " · "

const actionsWidth = (items: FooterAction[]) =>
  items.reduce((sum, item, index) => sum + width(`${item.key} ${item.action}`) + (index ? SEPARATOR.length : 0), 0)

// The actions that fit, a "…" for the others. Esc is the way out, so it goes last.
function fitActions(items: FooterAction[], room: number): FooterAction[] {
  if (actionsWidth(items) <= room) return items
  const esc = items.filter((item) => item.key === "esc")
  const kept = items.filter((item) => item.key !== "esc")
  const shown = () => [...kept, { key: "…", action: "" }, ...esc]
  while (kept.length > 0 && actionsWidth(shown()) > room) kept.pop()
  return shown()
}

// The notice sits at the right end, and takes the whole line when it does not fit next to the actions.
export function Footer(props: { items: FooterAction[]; notice?: string; width: number }) {
  const fitted = () => fitActions(props.items, props.width)
  const itemsWidth = () => actionsWidth(fitted())
  const crowded = () => Boolean(props.notice) && props.width - itemsWidth() - 2 < width(props.notice ?? "")
  const items = () => (crowded() ? [] : fitted())
  const hintsWidth = () => (crowded() ? 0 : itemsWidth())
  const notice = () => {
    const room = props.width - hintsWidth() - 2
    return props.notice && room > 0 ? cut(props.notice, room) : ""
  }
  return (
    <box height={1} paddingLeft={PAD_X}>
      <text wrapMode="none">
        <Index each={items()}>
          {(item, index) => (
            <>
              <span style={{ fg: theme.panelFaint }}>{index === 0 ? "" : SEPARATOR}</span>
              <span style={{ fg: theme.text }}>{item().key}</span>
              <span style={{ fg: theme.panelMuted }}>{` ${item().action}`}</span>
            </>
          )}
        </Index>
        <Show when={notice()}>
          {" ".repeat(Math.max(0, props.width - hintsWidth() - width(notice())))}
          <span style={{ fg: theme.warning }}>{notice()}</span>
        </Show>
      </text>
    </box>
  )
}

const BarText = (barProps: { head: string; parts: ReturnType<typeof rowParts>; detailColor?: RGBA }) => (
  <text wrapMode="none">
    <span style={{ fg: onAccent(), bold: true }}>{`${barProps.head}${barProps.parts.label}`}</span>
    <span style={{ fg: onAccent() }}>{barProps.parts.tag}</span>
    <span style={{ fg: onAccent(), bold: true }}>
      {barProps.parts.pad}
      <span style={{ fg: barProps.detailColor }}>{barProps.parts.detail}</span>
      {`${barProps.parts.gap}${barProps.parts.value}`}
    </span>
  </text>
)

export type ListViewProps = {
  // Every row of the view, so the shared columns stay put while a search narrows the lines.
  sections: DialogSection[]
  lines: DialogLine[]
  selected: string | undefined
  // A new view starts scrolled to the top.
  view: string
  rows: number
  width: number
  pad?: number
  detailColumn?: number
  inset?: boolean
  // A line to keep in view in place of the selected row.
  reveal?: number
  // A click on a row that is not selected selects it; one on the selected row is Enter.
  onPick?: (id: string) => void
  // Told which lines are in view.
  onShown?: (shown: { start: number; end: number }) => void
}

// The selected row's bar reaches three columns past the text on both sides and draws ● for a row with no marker.
// With `inset` it spans just the text and the marker stays outside it.
export function ListView(props: ListViewProps) {
  const pad = () => props.pad ?? PAD_X
  const tagColumn = createMemo(() => {
    const rows = props.sections.flatMap((section) => section.rows).filter(isRow)
    if (!rows.some((row) => row.tag)) return 0
    return Math.min(Math.max(...rows.map((row) => width(row.label))) + 2, Math.floor(props.width / 2))
  })
  const detailColumn = createMemo(() => {
    if (props.detailColumn !== undefined) return props.detailColumn
    const rows = props.sections
      .flatMap((section) => section.rows)
      .filter(isRow)
      .filter((row) => row.detail !== undefined)
    if (rows.length === 0) return 0
    const widest = Math.max(...rows.map((row) => width(row.label) + (row.tag ? 1 + width(row.tag) : 0)))
    return Math.min(widest + 3, Math.floor(props.width * 0.45))
  })

  // The last row also brings the lines under it into view, as far as they fit.
  const focus = () => {
    const index = props.lines.findIndex((line) => line.kind === "row" && line.row.id === props.selected)
    if (index === -1) return { from: 0, to: 0 }
    // With too few rows the row itself stays in view: its title and notes give way first.
    const more = props.lines.length > props.rows && props.rows >= MORE_MIN_ROWS ? 2 : 0
    const fit = Math.max(1, props.rows - more)
    // The first row brings the lines above it back, such as a heading with a bar.
    const top = index < fit && props.lines.findIndex((line) => line.kind === "row") === index
    const from = top ? 0 : props.lines[index - 1]?.kind === "title" && fit > 1 ? index - 1 : index
    let to = index
    while (props.lines[to + 1]?.kind === "note") to++
    const last = props.lines.findLastIndex((line) => line.kind === "row") === index
    const end = last ? Math.max(to, Math.min(props.lines.length - 1, from + props.rows - 2)) : to
    return { from, to: Math.min(end, from + fit - 1) }
  }
  const mouse = useListMouse({
    selected: () => props.selected,
    pick: () => props.onPick,
    count: () => props.lines.length,
    rows: () => props.rows,
    view: () => scroll().window,
    reset: () => `${props.view} ${props.reveal}`,
  })
  const scroll = createMemo<{ view: string; window: ReturnType<typeof scrollWindow> }>((previous) => {
    const start = previous?.view === props.view ? previous.window.start : 0
    const wanted = mouse.wheeled() ?? props.reveal
    const at = wanted === undefined ? undefined : Math.min(wanted, props.lines.length - 1)
    const { from, to } = at === undefined ? focus() : { from: at, to: at }
    return { view: props.view, window: scrollWindow(props.lines, props.rows, from, to, start) }
  })
  createEffect(() => props.onShown?.(scroll().window))
  const shown = () => props.lines.slice(scroll().window.start, scroll().window.end)

  const TextLine = (textProps: { text: DialogText }) => {
    const indent = () => textProps.text.indent ?? 0
    return (
      <box height={1} paddingLeft={pad() + indent()}>
        <text wrapMode="none">
          <Index each={cutSpans(textProps.text.spans, props.width - indent())}>
            {(span) => <span style={{ fg: span().fg, bold: span().bold }}>{span().text}</span>}
          </Index>
        </text>
      </box>
    )
  }

  const Row = (rowProps: { row: DialogRow }) => {
    const selected = () => rowProps.row.id === props.selected
    const value = () => (selected() ? (rowProps.row.selectedValue ?? rowProps.row.value) : rowProps.row.value) ?? ""
    const parts = () =>
      rowProps.row.detail !== undefined
        ? detailParts(rowProps.row, value(), props.width, detailColumn())
        : rowParts(rowProps.row, value(), props.width, tagColumn())
    return (
      <Show
        when={selected()}
        fallback={
          <box height={1} paddingLeft={pad() - 2} onMouseDown={(event) => mouse.click(event, rowProps.row.id)}>
            <text wrapMode="none">
              <span style={{ fg: rowProps.row.marker?.fg }}>{`${rowProps.row.marker?.text ?? " "} `}</span>
              <span style={{ fg: rowProps.row.labelColor ?? theme.text }}>{parts().label}</span>
              <span style={{ fg: theme.panelFaint }}>{parts().tag}</span>
              <Show when={parts().detail}>
                {parts().pad}
                <span style={{ fg: rowProps.row.detailColor ?? rowProps.row.valueColor ?? theme.panelMuted }}>
                  {parts().detail}
                </span>
              </Show>
              {parts().gap}
              <span style={{ fg: rowProps.row.valueColor ?? theme.panelMuted }}>{parts().value}</span>
            </text>
          </box>
        }
      >
        <Show
          when={props.inset}
          fallback={
            <box
              height={1}
              marginLeft={pad() - 3}
              width={props.width + 6}
              paddingLeft={1}
              backgroundColor={theme.accent}
              onMouseDown={(event) => mouse.click(event, rowProps.row.id)}
            >
              <BarText
                head={`${rowProps.row.marker?.text ?? "●"} `}
                parts={parts()}
                detailColor={rowProps.row.detailColor}
              />
            </box>
          }
        >
          <box
            height={1}
            paddingLeft={pad() - 2}
            flexDirection="row"
            onMouseDown={(event) => mouse.click(event, rowProps.row.id)}
          >
            <text width={2} wrapMode="none">
              <span style={{ fg: rowProps.row.marker?.fg }}>{`${rowProps.row.marker?.text ?? " "} `}</span>
            </text>
            <box width={props.width} backgroundColor={theme.accent}>
              <BarText head="" parts={parts()} />
            </box>
          </box>
        </Show>
      </Show>
    )
  }

  const lineView = (line: DialogLine) => {
    if (line.kind === "row") return <Row row={line.row} />
    if (line.kind === "text") return <TextLine text={line.text} />
    if (line.kind === "note")
      return <Line left={{ text: line.text, fg: theme.panelMuted }} width={props.width} pad={pad()} />
    if (line.kind === "gap") return <box height={1} />
    return (
      <box height={1} paddingLeft={pad()}>
        <text fg={theme.accent} attributes={TextAttributes.BOLD} wrapMode="none">
          {cut(line.text, props.width)}
        </text>
      </box>
    )
  }

  return (
    <box flexDirection="column" flexShrink={0} onMouseScroll={mouse.wheel}>
      <Show when={scroll().window.start > 0 && props.rows >= MORE_MIN_ROWS}>
        <Line
          left={{ text: `↑ ${scroll().window.above} more`, fg: theme.panelFaint }}
          width={props.width}
          pad={pad()}
        />
      </Show>
      <Index each={shown()}>{(line) => <>{lineView(line())}</>}</Index>
      <Show when={scroll().window.end < props.lines.length && props.rows >= MORE_MIN_ROWS}>
        <Line
          left={{ text: `↓ ${scroll().window.below} more`, fg: theme.panelFaint }}
          width={props.width}
          pad={pad()}
        />
      </Show>
    </box>
  )
}
