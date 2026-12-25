import { useKeyboard } from "@opentui/solid"
import { Show } from "solid-js"
import { pressed } from "../../keys/keymap.ts"
import { theme } from "../../theme/theme.ts"
import { editText, usePastedLine } from "../dialog/typing.ts"
import { SearchMark } from "../figures.tsx"
import { cutStart } from "../format.ts"
import { drawsImages } from "../images.ts"
import { InputEdge } from "../ultracode.tsx"
import type { FindState } from "./use-find.ts"

const PLACEHOLDER = "Search in the chat"

// The mark and the space after it.
const lead = () => (drawsImages() ? 3 : 2)

// The search field, in the prompt's place and of its height, so the chat above does not move.
export function FindBar(props: {
  query: string
  state: FindState
  width: number
  onQuery: (query: string) => void
  onStep: (direction: "up" | "down") => void
  onPage: (page: 1 | -1) => void
  onClose: () => void
}) {
  usePastedLine((line) => props.onQuery(props.query + line))
  useKeyboard((key) => {
    key.stopPropagation()
    key.preventDefault()
    if (key.name === "escape") props.onClose()
    else if (key.name === "up" || (key.name === "return" && !key.shift) || pressed("search", key)) props.onStep("up")
    else if (key.name === "down" || key.name === "return") props.onStep("down")
    else if (pressed("page-up", key)) props.onPage(-1)
    else if (pressed("page-down", key)) props.onPage(1)
    else props.onQuery(editText(props.query, key) ?? props.query)
  })
  const count = () => {
    if (!props.query) return ""
    const { at, total, done, more } = props.state
    if (!done) return total > 0 ? `${at} of ${total}…` : "searching…"
    if (total > 0) return `${at} of ${total}${more ? "+" : ""}`
    return "no matches"
  }
  const hints = () => [props.state.total > 0 && "↑↓ matches", "esc close"].filter(Boolean).join(" · ")
  const room = () => Math.max(1, props.width - lead() - Bun.stringWidth(count()) - 3)

  return (
    <box flexDirection="column" flexShrink={0} width={props.width}>
      <InputEdge width={props.width} ultracode={false} frame={0} glyph="─" hint={hints()} color={theme.accent} />
      <box flexDirection="row" height={1}>
        <Show
          when={drawsImages()}
          fallback={
            <text fg={theme.accent} wrapMode="none" flexShrink={0}>
              /
            </text>
          }
        >
          <SearchMark color={theme.accent} background={theme.background} />
        </Show>
        <text wrapMode="none" marginLeft={1} flexGrow={1}>
          <Show
            when={props.query}
            fallback={
              <>
                <span style={{ fg: theme.canvas, bg: theme.text }}>{PLACEHOLDER.slice(0, 1)}</span>
                <span style={{ fg: theme.muted }}>{PLACEHOLDER.slice(1)}</span>
              </>
            }
          >
            <span style={{ fg: theme.text }}>{cutStart(props.query, room())}</span>
            <span style={{ bg: theme.text }}> </span>
          </Show>
        </text>
        <text
          fg={props.state.done && props.query && props.state.total === 0 ? theme.warning : theme.muted}
          flexShrink={0}
        >
          {count()}
        </text>
      </box>
      <InputEdge width={props.width} ultracode={false} frame={0} glyph="─" color={theme.accent} />
    </box>
  )
}
