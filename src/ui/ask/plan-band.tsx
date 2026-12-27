import { type InputRenderable, type ScrollBoxRenderable, TextAttributes } from "@opentui/core"
import { useKeyboard } from "@opentui/solid"
import { createSignal, Index, onCleanup, Show } from "solid-js"
import { editText, stopWaiting, userEditor } from "../../input/editor.ts"
import { keyHint, pressed } from "../../keys/keymap.ts"
import { theme } from "../../theme/theme.ts"
import { log } from "../../log/log.ts"
import { cut } from "../../text.ts"
import { Markdown } from "../markdown/markdown.tsx"
import { barChars } from "../user-message.tsx"
import { AskScroll } from "./ask-scroll.tsx"
import type { AskViewProps } from "./ask-surface.tsx"
import { agentHint, fitHints } from "./fit.ts"
import { askCovered, createAskKeys, isEnter } from "./typing.ts"

const CHOICES = ["Yes, start", "Keep planning"]
const HINTS = "↑↓ choose · enter confirm · esc keep planning"
const SHORT_HINTS = "↑↓ · enter · esc"
const NOTE_HINTS = "enter send · esc back"
export const KEPT_PLAN = "I edited the plan. Keep planning from this version:"

// "pgup/pgdn", or whichever of the two still has a key.
const pageKeys = () => [keyHint("page-up"), keyHint("page-down")].filter((key) => key !== null).join("/")

// The agent finished a plan in plan mode and asks to start on it.
export function PlanBand(props: AskViewProps) {
  const sent = () => props.ask.plan?.text.trim() ?? ""
  // The plan as the user left it in their editor.
  const [changed, setChanged] = createSignal<string | null>(null)
  const [notice, setNotice] = createSignal("")
  // The agent may send only the plan file's path.
  const plan = () => {
    const text = changed() ?? sent()
    if (text) return text
    const path = props.ask.plan?.path
    return path ? `_The plan is in ${path}._` : `_${props.agent} sent no plan text._`
  }
  const from = () => (props.ask.agent ? cut(`  from ${props.ask.agent}`, props.width - 18) : "")
  const [cursor, setCursor] = createSignal(0)
  const [noting, setNoting] = createSignal(false)
  const [overflows, setOverflows] = createSignal(false)
  let field: InputRenderable | undefined
  let scroll: ScrollBoxRenderable | undefined
  // "Yes, start" is the agent's first yes, "Keep planning" its first no.
  const optionId = (effect: "allow" | "deny") => props.ask.options.find((option) => option.effect === effect)?.id
  // Without a note, "Keep planning" closes the band like Esc.
  const takesNote = () => props.ask.options.find((option) => option.effect === "deny")?.note === true
  const send = (effect: "allow" | "deny", note: string | null) => {
    const option = optionId(effect)
    const text = changed()
    // Only a yes takes a plan with it, so with a no the edited one goes as part of the note.
    const said =
      effect === "deny" && text !== null && takesNote()
        ? [note, `${KEPT_PLAN}\n\n${text}`].filter(Boolean).join("\n\n")
        : note
    if (option) props.onAnswer({ type: "option", option, note: said, ...(text === null ? {} : { plan: text }) })
  }
  const respond = (index: number) => {
    if (index === 0) props.onPlanApproved?.()
    send(index === 0 ? "allow" : "deny", null)
  }
  const sendNote = (note: string) => {
    const text = note.trim()
    if (text) send("deny", text)
  }
  // Not for a plan whose text never came, nor where the agent takes no other version.
  const editor = () => (sent() && !props.ask.plan?.fixed ? userEditor() : null)
  let editing = false
  let gone = false
  onCleanup(() => {
    gone = true
    if (editing) stopWaiting()
  })
  const edit = async (program: NonNullable<ReturnType<typeof editor>>) => {
    if (editing) return stopWaiting()
    editing = true
    if (program.wait !== null)
      setNotice(`Close the file in ${program.name} to continue · ${keyHint("editor") ?? ""} stops waiting`)
    const result = await editText(program, `${changed() ?? sent()}\n`, "plan").catch((error: unknown) => {
      log.warn("editing the plan failed", String(error))
      return { problem: `Couldn't open ${program.name}` }
    })
    editing = false
    if (gone) return
    if ("problem" in result) return setNotice(result.problem)
    const text = result.text.trim()
    setNotice(text === "" ? "The plan came back empty, so it is unchanged" : "")
    if (text !== "") setChanged(text === sent() ? null : text)
  }
  const hints = () => {
    const pages = overflows() ? pageKeys() : ""
    const key = editor() ? keyHint("editor") : null
    return fitHints(
      [pages && `${pages} scroll`, key && `${key} edit`, ...agentHint(props.ask), HINTS].filter(Boolean).join(" · "),
      [pages, key && `${key} edit`, SHORT_HINTS].filter(Boolean).join(" · "),
      props.width - 4,
    )
  }
  const keys = createAskKeys({ writing: noting })
  useKeyboard((key) => {
    if (props.answered || askCovered()) return
    if (keys.typing(key)) return key.preventDefault()
    const page = pressed("page-up", key) ? -1 : pressed("page-down", key) ? 1 : null
    if (page !== null) {
      key.preventDefault()
      scroll?.scrollBy({ x: 0, y: page * Math.max(1, scroll.viewport.height - 1) })
      return
    }
    if (pressed("editor", key) && !noting()) {
      key.preventDefault()
      const program = editor()
      if (program) void edit(program)
      else if (sent() && !props.ask.plan?.fixed) setNotice("Set $VISUAL or $EDITOR to change the plan in your editor")
      return
    }
    // An answer now would leave out what is being written there.
    if (editing) return key.preventDefault()
    if (isEnter(key) && !keys.mayAnswer(key)) return key.preventDefault()
    if (noting()) {
      if (key.name === "escape") setNoting(false)
      return
    }
    const choose = (index: number) => {
      key.preventDefault()
      if (index === 0 || !takesNote()) respond(index)
      else setNoting(true)
    }
    if (key.name === "up") setCursor(0)
    else if (key.name === "down") setCursor(1)
    else if (key.name === "return") choose(cursor())
    else if (key.name === "escape") respond(1)
    else if (key.name === "1" || key.name === "2") {
      if (!keys.mayAnswer(key)) return
      const index = Number(key.name) - 1
      const before = cursor()
      setCursor(index)
      if (index === 1 && takesNote()) choose(index)
      else keys.alone(key, { run: () => respond(index), undo: () => setCursor(before) })
    } else keys.stray(key)
  })

  return (
    <box
      flexDirection="column"
      flexShrink={1}
      marginBottom={1}
      paddingTop={1}
      paddingLeft={1}
      paddingRight={2}
      backgroundColor={theme.band ?? undefined}
      border={["left"]}
      borderColor={theme.accent}
      customBorderChars={barChars}
      overflow="hidden"
    >
      <text wrapMode="none" flexShrink={0}>
        <span style={{ fg: theme.accent, bold: true }}>Ready to code?</span>
        <span style={{ fg: theme.muted }}>{`${from()}${changed() === null ? "" : "  · changed by you"}`}</span>
      </text>
      <box flexDirection="column" flexShrink={100} minHeight={0} marginTop={1}>
        <AskScroll focus={null} scrollRef={(element) => (scroll = element)} onOverflow={setOverflows}>
          <Markdown markdown={plan()} streaming={false} width={Math.max(1, props.width - 6)} />
        </AskScroll>
      </box>
      <box flexDirection="column" marginTop={1} flexShrink={0}>
        <Index each={CHOICES}>
          {(choice, index) => {
            const focused = () => !noting() && index === cursor()
            return (
              <text attributes={focused() ? TextAttributes.BOLD : TextAttributes.NONE}>
                <span style={{ fg: theme.accent }}>{focused() ? "❯ " : "  "}</span>
                <span style={{ fg: focused() ? theme.accent : theme.text }}>{`${index + 1}. ${choice()}`}</span>
              </text>
            )
          }}
        </Index>
      </box>
      <Show when={noting()}>
        <box flexDirection="row" flexShrink={0}>
          <text fg={theme.accent} flexShrink={0}>
            {"  › "}
          </text>
          <input
            focused
            flexGrow={1}
            placeholder={`tell ${props.agent} what to change`}
            placeholderColor={theme.muted}
            textColor={theme.text}
            focusedTextColor={theme.text}
            ref={(element: InputRenderable) => (field = element)}
            onSubmit={() => sendNote(field?.value ?? "")}
          />
        </box>
      </Show>
      <box flexDirection="row" justifyContent="flex-end" flexShrink={0}>
        <text fg={theme.muted} flexShrink={1}>
          {noting() ? NOTE_HINTS : notice() || hints()}
        </text>
      </box>
    </box>
  )
}
