import { type InputRenderable, RGBA, type ScrollBoxRenderable, TextAttributes } from "@opentui/core"
import { useKeyboard } from "@opentui/solid"
import { createSignal, Index, Match, Switch } from "solid-js"
import { tildePath } from "../files.ts"
import { pressed } from "../keys/keymap.ts"
import { logDir } from "../paths.ts"
import { cut } from "../text.ts"
import { theme } from "../theme/theme.ts"
import { Markdown } from "./markdown/markdown.tsx"
import { InputEdge } from "./ultracode.tsx"

// A side question. The answer is undefined while it is asked, null when none came.
export type SideTurn = { question: string; answer: string | null | undefined; why?: string }

// Past this many rows the answers scroll.
const MAX_ROWS = 14
const INDENT = 2
const ASKING = "Asking a copy of this session…"
const NO_ANSWER = `No answer came. The reason is in ${tildePath(logDir())}.`

const flat = (text: string) => text.replace(/\s+/g, " ")
const WHY_CHARS = 300
const noAnswer = (why: string) => (why ? `No answer came: ${cut(flat(why), WHY_CHARS)}` : NO_ANSWER)

// The side questions (/btw) with their answers and a field for the next one, in the prompt's place; none of it goes
// into the conversation.
export function BtwBand(props: {
  turns: SideTurn[]
  // What the agent is called in the field's placeholder.
  agent: string
  width: number
  onAsk: (question: string) => void
  onCopy: (text: string) => void
  onClose: () => void
}) {
  let scroll: ScrollBoxRenderable | undefined
  let field: InputRenderable | undefined
  const last = () => props.turns.at(-1)?.answer
  const asking = () => last() === undefined
  const inner = () => Math.max(1, props.width - INDENT - 1)
  const answerOf = (turn: SideTurn) =>
    turn.answer === undefined ? ASKING : (turn.answer ?? noAnswer(turn.why?.trim() ?? ""))
  // As laid out, so a short answer leaves the chat its room; a question that waits takes four rows.
  const [contentRows, setContentRows] = createSignal(4)
  const scrolls = () => contentRows() > MAX_ROWS

  // What is not handled here goes to the field.
  useKeyboard((key) => {
    const copies = key.ctrl && key.name === "y"
    if (key.name === "escape") props.onClose()
    else if (key.name === "return") {
      const question = field?.value.trim()
      if (field && question && !asking()) {
        field.value = ""
        props.onAsk(question)
      }
    } else if (key.name === "up") scroll?.scrollBy({ x: 0, y: -1 })
    else if (key.name === "down") scroll?.scrollBy({ x: 0, y: 1 })
    // Home and End stay with the field's cursor.
    else if (pressed("page-up", key)) scroll?.scrollBy({ x: 0, y: 1 - MAX_ROWS })
    else if (pressed("page-down", key)) scroll?.scrollBy({ x: 0, y: MAX_ROWS - 1 })
    else if (!copies) return
    key.stopPropagation()
    key.preventDefault()
    const text = last()
    if (copies && text) props.onCopy(text)
  })
  const hints = () =>
    [scrolls() && "↑↓ scroll", !asking() && "enter ask", last() && "ctrl+y copy", "esc close"]
      .filter(Boolean)
      .join(" · ")

  return (
    <box flexDirection="column" flexShrink={0} width={props.width}>
      <InputEdge width={props.width} ultracode={false} frame={0} glyph="─" hint={hints()} color={theme.accent} />
      <scrollbox
        ref={(element) => (scroll = element)}
        height={Math.min(MAX_ROWS, contentRows())}
        width={props.width}
        stickyScroll
        stickyStart="bottom"
        verticalScrollbarOptions={{
          visible: scrolls(),
          trackOptions: { foregroundColor: theme.muted, backgroundColor: RGBA.fromValues(0, 0, 0, 0) },
        }}
      >
        <box
          flexDirection="column"
          flexShrink={0}
          onSizeChange={function () {
            setContentRows(this.height)
          }}
        >
          <Index each={props.turns}>
            {(turn) => (
              <box flexDirection="column" flexShrink={0}>
                <text wrapMode="word" width={props.width - 1}>
                  <span style={{ fg: theme.accent, attributes: TextAttributes.BOLD }}>/btw</span>
                  <span style={{ fg: theme.muted }}>{` ${flat(turn().question)}`}</span>
                </text>
                <box height={1} />
                <box paddingLeft={INDENT} flexShrink={0}>
                  <Switch fallback={<text fg={theme.muted}>{answerOf(turn())}</text>}>
                    <Match when={turn().answer}>
                      {(text) => <Markdown markdown={text()} streaming={false} width={inner()} />}
                    </Match>
                  </Switch>
                </box>
                <box height={1} />
              </box>
            )}
          </Index>
        </box>
      </scrollbox>
      <box flexDirection="row" height={1}>
        <text fg={theme.accent}>{"› "}</text>
        <input
          ref={(element: InputRenderable) => (field = element)}
          focused
          flexGrow={1}
          placeholder={`ask ${props.agent} more`}
          placeholderColor={theme.muted}
          textColor={theme.text}
          focusedTextColor={theme.text}
        />
      </box>
      <box height={1} />
    </box>
  )
}
