import type { MouseEvent } from "@opentui/core"
import { createEffect, createMemo, createSignal, For, on, Show } from "solid-js"
import { syntaxStyle, theme } from "../../theme/theme.ts"
import type { DiffRow } from "../diff.ts"
import { cutStart } from "../format.ts"
import { shownText } from "../../text.ts"
import { chunks, type Line } from "./notes.ts"

const SIGN = { add: "+", del: "-", ctx: " " } as const
const WHEEL = 3

const text = (row: Line) => shownText(row.text.replaceAll("\t", "  "))

export const lineAt = (rows: readonly DiffRow[], at: number): Line | undefined => {
  const row = rows[at]
  return row && row.kind !== "gap" ? row : undefined
}

// Where `step` lines on from `from` leads, over the gaps.
export function moveLine(rows: readonly DiffRow[], from: number, step: number): number {
  const way = Math.sign(step)
  let next = from
  for (let at = from + way, left = Math.abs(step); left > 0 && rows[at]; at += way)
    if (lineAt(rows, at)) {
      next = at
      left--
    }
  return next
}

// The rows of a diff that fit, each line with the note under it. With a cursor, its line stays in view.
export function DiffLines(props: {
  rows: readonly DiffRow[]
  filetype: string | undefined
  width: number
  height: number
  // Null while the focus is on the files.
  cursor: number | null
  noteOf: (line: Line) => string
  // The note being typed at the cursor.
  draft: string | null
  onPick: (at: number) => void
}) {
  const digits = createMemo(
    () => String(props.rows.reduce((most, row) => Math.max(most, row.kind === "gap" ? 0 : row.number), 0)).length,
  )
  const gutter = () => digits() + 5
  const room = () => Math.max(1, props.width - gutter())
  const noteRows = (row: Line) => {
    const note = props.noteOf(row)
    return note ? chunks(note, Math.max(1, room() - 2)) : []
  }
  const wrapped = createMemo(() => props.rows.map((row) => (row.kind === "gap" ? 1 : chunks(text(row), room()).length)))
  // The screen rows a diff row takes, with its note or the one typed under it.
  const heightOf = (at: number) => {
    const row = lineAt(props.rows, at)
    const under = row === undefined ? 0 : props.draft !== null && props.cursor === at ? 1 : noteRows(row).length
    return (wrapped()[at] ?? 1) + under
  }
  // The first row from which `last` still fits.
  const firstFor = (last: number) => {
    let first = last
    for (let used = heightOf(last); first > 0 && used + heightOf(first - 1) <= props.height; first--)
      used += heightOf(first - 1)
    return first
  }
  const [top, setTop] = createSignal(0)
  createEffect(() => {
    const at = props.cursor
    if (at === null) return
    const first = firstFor(at)
    setTop((now) => Math.max(first, Math.min(now, at)))
  })
  // Another width or a shorter diff never leaves the end behind.
  createEffect(
    on(
      () => firstFor(Math.max(0, props.rows.length - 1)),
      (end) => setTop((now) => Math.min(now, end)),
    ),
  )
  const visible = () => {
    const shown: number[] = []
    for (let at = top(), used = 0; at < props.rows.length && used < props.height; used += heightOf(at++)) shown.push(at)
    return shown
  }
  const wheel = (event: MouseEvent) => {
    const step = event.scroll?.direction === "up" ? -WHEEL : event.scroll?.direction === "down" ? WHEEL : 0
    if (step === 0) return
    event.stopPropagation()
    if (props.cursor !== null) return props.onPick(moveLine(props.rows, props.cursor, step))
    setTop((now) => Math.max(0, Math.min(now + step, firstFor(Math.max(0, props.rows.length - 1)))))
  }

  const Row = (own: { line: Line; at: number }) => {
    const current = () => props.cursor === own.at
    const ink = () =>
      own.line.kind === "add" ? theme.diffAddText : own.line.kind === "del" ? theme.diffDelText : theme.panelMuted
    const tint = () => (own.line.kind === "add" ? theme.diffAdd : own.line.kind === "del" ? theme.diffDel : null)
    return (
      <>
        <box
          flexDirection="row"
          flexShrink={0}
          width={props.width}
          minHeight={1}
          backgroundColor={(current() && theme.selection) || tint() || undefined}
          onMouseDown={() => props.onPick(own.at)}
        >
          <text flexShrink={0} fg={current() ? theme.accent : theme.panelFaint}>
            {`${current() ? "› " : "  "}${String(own.line.number).padStart(digits())} `}
          </text>
          <text flexShrink={0} fg={ink()}>{`${SIGN[own.line.kind]} `}</text>
          <Show
            when={props.filetype}
            fallback={
              <text fg={own.line.kind === "ctx" ? theme.text : ink()} flexGrow={1} wrapMode="char">
                {text(own.line)}
              </text>
            }
          >
            <code
              content={text(own.line)}
              filetype={props.filetype}
              conceal={false}
              syntaxStyle={syntaxStyle()}
              fg={theme.text}
              wrapMode="char"
              flexGrow={1}
            />
          </Show>
        </box>
        <Show
          when={current() && props.draft !== null}
          fallback={
            <For each={noteRows(own.line)}>
              {(piece, index) => (
                <text fg={theme.warning} wrapMode="none" flexShrink={0}>
                  {`${" ".repeat(gutter())}${index() === 0 ? "└ " : "  "}${piece}`}
                </text>
              )}
            </For>
          }
        >
          <text wrapMode="none" flexShrink={0}>
            <span style={{ fg: theme.accent }}>{`${" ".repeat(gutter())}└ `}</span>
            <span style={{ fg: theme.text }}>{cutStart(props.draft ?? "", Math.max(1, room() - 3))}</span>
            <span style={{ bg: theme.text }}> </span>
            <Show when={props.draft === ""}>
              <span style={{ fg: theme.panelMuted }}>A note for the agent</span>
            </Show>
          </text>
        </Show>
      </>
    )
  }

  return (
    <box height={props.height} width={props.width} flexDirection="column" overflow="hidden" onMouseScroll={wheel}>
      <For each={visible()}>
        {(at) => (
          <Show
            when={lineAt(props.rows, at)}
            fallback={
              <text fg={theme.panelFaint} flexShrink={0}>
                {`${" ".repeat(digits() + 3)}⋮`}
              </text>
            }
          >
            {(line) => <Row line={line()} at={at} />}
          </Show>
        )}
      </For>
    </box>
  )
}
