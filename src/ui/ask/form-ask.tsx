import { type InputRenderable, TextAttributes } from "@opentui/core"
import { useKeyboard } from "@opentui/solid"
import { createMemo, Index, Show, untrack } from "solid-js"
import { createStore } from "solid-js/store"
import type { FormField } from "../../agent/ask.ts"
import {
  choicesOf,
  type Entry,
  formValues,
  hintOf,
  problemOf,
  shownFields,
  startEntry,
  typed,
  valueOf,
} from "../../agent/form.ts"
import { theme } from "../../theme/theme.ts"
import { cut } from "../../text.ts"
import { covered } from "../images.ts"
import { AskScroll } from "./ask-scroll.tsx"
import type { AskViewProps } from "./ask-surface.tsx"
import { fitKeyHints } from "./fit.ts"
import { PageBar, Rule } from "./question-ask.tsx"
import { createAskKeys, isEnter } from "./typing.ts"

// `page` runs past the last field to the review; `row` is the cursor on it: a field's choices, then its input. On the
// review it runs over the values, then Submit and Decline.
type FormState = { page: number; row: number; entries: Record<string, Entry>; problem: string }

const shortHints = (hints: string[]) => hints.map((hint) => hint.split(" ")[0]).join(" · ")

// A field's value as the review shows it.
function shownValue(field: FormField, entry: Entry): string {
  const value = valueOf(field, entry)
  if (value === undefined) return ""
  if (field.control.type === "toggle") return value === true ? "Yes" : "No"
  if (field.control.type !== "choice") return entry.text
  const label = (one: string) => choicesOf(field).find((choice) => choice.value === one)?.label ?? one
  return [value].flat().map(String).map(label).join(", ")
}

// An agent's or an MCP server's form: a page for each field, then a review that sends or declines. Esc leaves it
// unanswered, which the protocol keeps apart from declining.
export function FormAsk(props: AskViewProps & { title: string; fields: FormField[] }) {
  const all = () => props.fields.filter((field) => field.control.type !== "link")
  const links = () => props.fields.flatMap((field) => (field.control.type === "link" ? [field.control.url] : []))
  const [state, setState] = createStore<FormState>(
    untrack(() => ({
      page: 0,
      row: 0,
      entries: Object.fromEntries(all().map((field) => [field.key, startEntry(field)])),
      problem: "",
    })),
  )
  const fields = createMemo(() => shownFields(all(), state.entries))
  const field = () => fields()[state.page]
  const entry = () => state.entries[field()?.key ?? ""] ?? { text: "", picked: [] }
  const choices = () => {
    const current = field()
    return current ? choicesOf(current) : []
  }
  const inputRow = () => {
    const current = field()
    return current && typed(current) ? choices().length : -1
  }
  const onInput = () => state.row === inputRow()
  const decline = () => props.ask.options.find((option) => option.effect === "deny")
  const submitRow = () => fields().length
  const lastRow = () => {
    if (field()) return Math.max(0, choices().length - (inputRow() < 0 ? 1 : 0))
    return submitRow() + (decline() ? 1 : 0)
  }
  const several = () => fields().length > 1
  const multi = () => {
    const control = field()?.control
    return control?.type === "choice" && control.multi
  }

  const turn = (page: number) => {
    const next = Math.min(fields().length, Math.max(0, page))
    if (next === state.page) return
    // The review starts on Submit.
    setState({ page: next, row: next === fields().length ? submitRow() : 0, problem: "" })
  }
  const pick = (option: number) => {
    const key = field()?.key
    if (!key) return
    setState("problem", "")
    if (!multi()) return setState("entries", key, { text: "", picked: [option] })
    setState("entries", key, "picked", (picked) =>
      picked.includes(option) ? picked.filter((other) => other !== option) : [...picked, option],
    )
  }
  const type = (text: string) => {
    const key = field()?.key
    if (!key || text === entry().text) return
    setState("problem", "")
    setState("entries", key, "text", text)
    // A radio takes the typed text instead of its mark.
    if (choices().length > 0 && !multi() && text.trim() !== "") setState("entries", key, "picked", [])
  }

  // Goes on only with what the field takes.
  const next = () => {
    const current = field()
    if (!current) return
    const problem = problemOf(current, entry())
    if (problem) return setState("problem", problem)
    turn(state.page + 1)
  }

  const submit = () => {
    const wrong = fields().findIndex((current) => problemOf(current, state.entries[current.key] ?? entry()) !== null)
    const current = fields()[wrong]
    if (current) {
      turn(wrong)
      return setState("problem", problemOf(current, state.entries[current.key] ?? entry()) ?? "")
    }
    const answers = { values: {}, fields: formValues(all(), state.entries), notes: {}, note: "" }
    props.onAnswer({ type: "answers", answers })
  }

  const select = () => {
    if (!field()) {
      // Enter on a value goes back to its field.
      if (state.row < submitRow()) return turn(state.row)
      const no = state.row > submitRow() ? decline() : undefined
      return no ? props.onAnswer({ type: "option", option: no.id, note: null }) : submit()
    }
    // Enter takes the option under the cursor; a multi-select keeps its marks.
    if (!onInput() && choices().length > 0 && (!multi() || entry().picked.length === 0)) pick(state.row)
    next()
  }

  const keys = createAskKeys({ writing: onInput })
  useKeyboard((key) => {
    if (props.answered || covered()) return
    if (keys.typing(key)) return key.preventDefault()
    if (isEnter(key) && !keys.mayAnswer(key)) return key.preventDefault()
    const step = key.name === "up" || key.name === "left" ? -1 : 1
    if (key.name === "escape") props.onAnswer({ type: "declined", chat: false })
    else if (key.name === "return") select()
    else if (key.name === "up" || key.name === "down") {
      // A lone input has no rows to move over, so ↑↓ move between the fields.
      if (field() && lastRow() === 0) turn(state.page + step)
      else setState("row", Math.min(lastRow(), Math.max(0, state.row + step)))
    } else if (onInput() || key.ctrl || key.meta) return
    else if (key.name === "left" || key.name === "right") turn(state.page + step)
    else if (key.name === "space" && choices().length > 0) pick(state.row)
    else return keys.stray(key)
    key.preventDefault()
  })

  const header = () =>
    props.ask.displayName === props.title ? props.title : `${props.ask.displayName} · ${props.title}`
  const hints = () => {
    const parts = [
      ...(several() || !field() ? [onInput() || lastRow() > 0 ? "←→ field" : "↑↓ field"] : []),
      ...(lastRow() > 0 ? ["↑↓ option"] : []),
      ...(multi() ? ["space pick"] : []),
      field() ? "enter next" : "enter confirm",
      "esc cancel",
    ].filter((hint) => !(onInput() && hint === "←→ field"))
    return fitKeyHints(parts.join(" · "), shortHints(parts), props.width)
  }
  const mark = (index: number) => {
    const on = entry().picked.includes(index)
    const focused = state.row === index
    if (multi()) return on ? "■ " : "□ "
    return focused ? "❯ " : "  "
  }

  return (
    <box flexDirection="column" flexShrink={1}>
      <Rule width={props.width} color={theme.frame} />
      <Show when={props.ask.agent}>
        <text fg={theme.muted} wrapMode="none" flexShrink={0}>
          {cut(`  from ${props.ask.agent}`, props.width)}
        </text>
      </Show>
      <Show when={fields().length > 0}>
        <PageBar
          questions={fields().map((current) => ({ header: current.title }))}
          page={state.page}
          answered={fields().map((current) => {
            const given = state.entries[current.key] ?? entry()
            return valueOf(current, given) !== undefined && problemOf(current, given) === null
          })}
          width={props.width}
        />
        <Rule width={props.width} color={theme.dimFrame} />
      </Show>
      <AskScroll
        focus={field() ? (onInput() ? "field-input" : `choice-${state.row}`) : `review-${state.row}`}
        fromTop={field() !== undefined && state.row === 0 && !onInput()}
        // A problem appearing moves the control down, so it is brought into view again.
        scope={`${state.page} ${state.problem}`}
        title={field()?.title}
      >
        <text fg={theme.muted} wrapMode="word">
          {header()}
        </text>
        <Index each={links()}>
          {(url) => (
            <text fg={theme.accent} wrapMode="char">
              {url()}
            </text>
          )}
        </Index>
        <Show
          when={field()}
          fallback={
            <box flexDirection="column" marginTop={1}>
              <Index each={fields()}>
                {(current, index) => {
                  const value = () => shownValue(current(), state.entries[current().key] ?? entry())
                  return (
                    <text id={`review-${index}`} wrapMode="word">
                      <span style={{ fg: theme.accent }}>{state.row === index ? "❯ " : "  "}</span>
                      <span style={{ fg: theme.muted }}>{`${current().title}: `}</span>
                      <span style={{ fg: value() ? theme.text : theme.faint }}>{value() || "left empty"}</span>
                    </text>
                  )
                }}
              </Index>
              <box flexDirection="column" marginTop={1}>
                <Index each={decline() ? ["Submit", "Decline"] : ["Submit"]}>
                  {(label, index) => {
                    const focused = () => state.row === submitRow() + index
                    return (
                      <text
                        id={`review-${submitRow() + index}`}
                        fg={focused() ? theme.accent : theme.text}
                        attributes={focused() ? TextAttributes.BOLD : TextAttributes.NONE}
                      >
                        {`${focused() ? "❯ " : "  "}${label()}`}
                      </text>
                    )
                  }}
                </Index>
              </box>
            </box>
          }
        >
          {(current) => (
            <box flexDirection="column" marginTop={1}>
              <text wrapMode="word">
                <span style={{ fg: theme.text, bold: true }}>{current().title}</span>
                <span style={{ fg: theme.faint }}>{current().required ? "" : "  optional"}</span>
              </text>
              <Show when={current().description}>
                <text fg={theme.muted} wrapMode="word">
                  {current().description}
                </text>
              </Show>
              <Show when={state.problem}>
                <text fg={theme.warning} wrapMode="word">
                  {state.problem}
                </text>
              </Show>
              <Index each={choices()}>
                {(choice, index) => {
                  const focused = () => state.row === index
                  const on = () => entry().picked.includes(index)
                  return (
                    <box id={`choice-${index}`} flexDirection="column">
                      <text wrapMode="word" attributes={focused() ? TextAttributes.BOLD : TextAttributes.NONE}>
                        <span style={{ fg: focused() ? theme.accent : theme.muted }}>{mark(index)}</span>
                        <span style={{ fg: focused() ? theme.accent : theme.text }}>{choice().label}</span>
                        <span style={{ fg: theme.accent }}>{on() && !multi() ? " ✓" : ""}</span>
                      </text>
                      <Show when={choice().description}>
                        <box paddingLeft={4}>
                          <text fg={theme.muted} wrapMode="word">
                            {choice().description}
                          </text>
                        </box>
                      </Show>
                    </box>
                  )
                }}
              </Index>
              <Show when={inputRow() >= 0}>
                <box id="field-input" flexDirection="row">
                  <text fg={theme.accent} flexShrink={0}>
                    {onInput() ? "❯ " : "  "}
                  </text>
                  <input
                    focused={onInput()}
                    flexGrow={1}
                    value={entry().text}
                    onInput={type}
                    placeholder={hintOf(current())}
                    placeholderColor={theme.faint}
                    textColor={theme.text}
                    focusedTextColor={theme.text}
                    ref={(element: InputRenderable) => (element.cursorOffset = entry().text.length)}
                  />
                </box>
              </Show>
            </box>
          )}
        </Show>
      </AskScroll>
      <box flexDirection="row" justifyContent="flex-end" flexShrink={0}>
        <text fg={theme.muted} flexShrink={1}>
          {hints()}
        </text>
      </box>
      <Rule width={props.width} color={theme.frame} />
    </box>
  )
}
