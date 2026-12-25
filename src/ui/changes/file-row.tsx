import type { RGBA } from "@opentui/core"
import { basename, dirname } from "node:path"
import { theme } from "../../theme/theme.ts"
import { onAccent } from "../dialog/list-view.tsx"
import { cutPath } from "../format.ts"
import { countText, type FileRow, letterColor } from "./rows.ts"

// `+48 −12`, each with a space before it.
export function Counts(props: { plus: number | null; minus: number | null; ink?: RGBA }) {
  return (
    <>
      <span style={{ fg: props.ink ?? theme.success }}>{countText(props.plus, null)}</span>
      <span style={{ fg: props.ink ?? theme.error }}>{countText(null, props.minus)}</span>
    </>
  )
}

// One line: the letter, the file's name, its folder in a faint tone, and the counts at the right end.
export function FileLine(props: {
  file: FileRow
  width: number
  faint: RGBA
  selected?: boolean
  // Selected while the focus is elsewhere.
  marked?: boolean
}) {
  const note = () => (props.file.putBack ? "put back" : props.file.why)
  const right = () => (note() === null ? countText(props.file.plus, props.file.minus) : ` ${note()}`)
  const room = () => Math.max(1, props.width - 2 - Bun.stringWidth(right()))
  const name = () => cutPath(basename(props.file.path), room())
  const folder = () => {
    const dir = dirname(props.file.path)
    const left = room() - Bun.stringWidth(name()) - 1
    return dir === "." || left < 5 ? "" : ` ${cutPath(dir, left)}`
  }
  const gap = () => " ".repeat(Math.max(0, room() - Bun.stringWidth(name() + folder())))
  const ink = () => (props.selected ? onAccent() : undefined)
  const dull = () => (props.file.putBack ? props.faint : undefined)
  // A span's style only ever adds, so another look is another text.
  return (
    <>
      {(() => {
        const bold = props.selected || props.marked
        const nameInk = ink() ?? (props.marked ? theme.accent : (dull() ?? theme.text))
        return (
          <text wrapMode="none">
            <span
              style={{ fg: ink() ?? dull() ?? letterColor(props.file.letter), bold }}
            >{`${props.file.letter} `}</span>
            <span style={{ fg: nameInk, bold }}>{name()}</span>
            <span style={{ fg: ink() ?? props.faint }}>{folder()}</span>
            {gap()}
            {note() === null ? (
              <Counts plus={props.file.plus} minus={props.file.minus} ink={ink()} />
            ) : (
              <span style={{ fg: ink() ?? props.faint }}>{` ${note()}`}</span>
            )}
          </text>
        )
      })()}
    </>
  )
}
