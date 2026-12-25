import { keyHint } from "../keys/keymap.ts"
import { theme } from "../theme/theme.ts"

export type NewLines = { lines: number; onClick: () => void }

function Pill(props: { mark: string; hint: string; left?: number; top?: number; onClick: () => void }) {
  return (
    <box
      position={props.top === undefined ? "relative" : "absolute"}
      top={props.top}
      left={props.left}
      width={Bun.stringWidth(props.mark + props.hint)}
      height={1}
      zIndex={1}
      backgroundColor={theme.frame}
      onMouseDown={(event) => {
        event.preventDefault()
        props.onClick()
      }}
    >
      <text wrapMode="none">
        <span style={{ fg: theme.accent }}>{props.mark}</span>
        <span style={{ fg: theme.text }}>{props.hint}</span>
      </text>
    </box>
  )
}

function jumpHint(): string {
  const key = keyHint("bottom")
  return key === null ? " · click " : ` · click or ${key} `
}

// Sits centred on the row just above the prompt's top rule while the user reads above new output.
export function NewLinesPill(props: NewLines & { width: number; top: number }) {
  const mark = () => ` ↓ ${props.lines} new ${props.lines === 1 ? "line" : "lines"}`
  const left = () => Math.max(0, Math.floor((props.width - Bun.stringWidth(mark() + jumpHint())) / 2))
  return <Pill mark={mark()} hint={jumpHint()} left={left()} top={props.top} onClick={props.onClick} />
}

// A row of its own above the chat, so it covers no text. It gives way where the chat has no row left.
export function MoreAbovePill(props: { keyName: string; onClick: () => void }) {
  return (
    <box height={1} minHeight={0} overflow="hidden" flexDirection="row" justifyContent="center">
      <Pill mark=" ↑ more above" hint={` · ${props.keyName} `} onClick={props.onClick} />
    </box>
  )
}
