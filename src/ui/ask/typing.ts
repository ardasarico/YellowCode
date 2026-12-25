import { decodePasteBytes, type KeyEvent, stripAnsiSequences } from "@opentui/core"
import { usePaste } from "@opentui/solid"
import { createEffect, createSignal, on, onCleanup } from "solid-js"
import { normalizePaste } from "../../input/draft.ts"
import { pressed } from "../../keys/keymap.ts"
import { covered } from "../images.ts"

const TYPING_GAP = 1000
const HOLD_LIMIT = 3000
// An ask must be in view this long before a key can answer it.
const ANSWER_DELAY = 500
// How long a digit or letter that answers waits for more text.
const LONE_KEY = 400
const FREE_KEYS = new Set(["up", "down", "left", "right", "pageup", "pagedown", "escape"])

let lastKeyAt = 0
let keys = 0
// The key that answered an ask. The keys after it go on answering asks, not typing at the prompt.
let answerKey = -1
// The key before the latest one: a handler of the latest key reads the pause before it from this.
let keyBefore = 0
// The hold ran out at its limit while the user went on typing at the prompt; that typing never sends.
let rushed = false

// Runs for every key before any other key handler (index.tsx registers it first).
export function noteKey(): void {
  keyBefore = lastKeyAt
  lastKeyAt = Date.now()
  keys++
  if (lastKeyAt - keyBefore >= TYPING_GAP) rushed = false
}

const [held, setHeld] = createSignal(false)
let holdEnds = 0
let asking: () => boolean = () => false
let keeping = false
let release: ReturnType<typeof setTimeout> | undefined

export { held }

// Called as an ask is answered, so the next ask waits only ANSWER_DELAY, not for a pause in the typing.
export function noteAnswer(): void {
  answerKey = keys
}

function endHold(): void {
  clearTimeout(release)
  setHeld(false)
}

// The hold ends a second after the last key. While an ask is open it ends only so, since a held key could answer
// it; at the prompt it also ends HOLD_LIMIT after the cancel.
function settle(): void {
  clearTimeout(release)
  const now = Date.now()
  if (now - lastKeyAt >= TYPING_GAP) return endHold()
  if (!asking() && now >= holdEnds) {
    rushed = true
    return endHold()
  }
  const until = asking() ? lastKeyAt + TYPING_GAP : Math.min(lastKeyAt + TYPING_GAP, holdEnds)
  release = setTimeout(settle, until - now)
}

// An ask that the agent takes back while the user types an answer for it leaves the rest of that typing to the prompt,
// or to the next ask, where it is no answer: keys are dropped while they keep coming less than a second apart.
// `keep` holds on to what they type, for the prompt.
export function holdKeys(isAsking: () => boolean, keep: boolean): void {
  const now = Date.now()
  if (now - lastKeyAt >= TYPING_GAP || keys === answerKey) return
  asking = isAsking
  keeping = keep && !held()
  holdEnds = now + HOLD_LIMIT
  setHeld(true)
  settle()
}

// True when this key is dropped. Arrows, page keys, Esc and keys with Ctrl or Meta always act.
export function heldKey(key: KeyEvent): boolean {
  if (!held()) return false
  if (Date.now() - keyBefore >= TYPING_GAP) {
    endHold()
    return false
  }
  settle()
  const dropped = held() && !key.ctrl && !key.meta && !FREE_KEYS.has(key.name)
  if (dropped && keeping) rest = key.name === "backspace" ? rest.slice(0, -1) : rest + (textOf(key) ?? "")
  return dropped
}

// True while a submit belongs to typing the hold let through at its limit; the prompt keeps the text.
export function rushedSubmit(): boolean {
  return rushed
}

export const isEnter = (key: KeyEvent) => key.name === "return" || key.name === "kpenter" || key.name === "linefeed"

// What the key types; null for one that types nothing.
export function textOf(key: KeyEvent): string | null {
  if (key.ctrl || key.meta || key.option || key.super || key.hyper) return null
  if (key.name === "space") return " "
  const code = key.sequence.charCodeAt(0)
  return code >= 32 && code !== 127 ? key.sequence : null
}

// What was typed while an ask had the keys: `rest` goes on from what the prompt holds, `band` was typed at the ask.
let rest = ""
let band = ""

// That text for the prompt, once. A single word at the ask ("y", "yes") was a try at an answer, not a message.
export function takeTyped(): string {
  const text = rest + (/\S\s+\S/.test(band) ? ` ${band.trim()}` : "")
  rest = ""
  band = ""
  return text
}

// `undo` takes back what the ask showed for the key.
type LoneAnswer = { run: () => void; undo: () => void }

// The keys of one ask. An answer is a plain press, once the ask has been in view for ANSWER_DELAY. That holds right
// after another answer too, or the second Enter of a double press would answer an ask nobody has read. An ask that a
// dialog covered comes into view as the dialog closes. Text that is no key of the ask, or a paste, means the user
// writes a message and may not look: no key acts then until the typing has paused for TYPING_GAP. Typing at the prompt
// just before the ask counts too. Arrows, page keys, Esc and keys with Ctrl or Meta always act.
// `writing` is true while a field of the ask takes the text.
export function createAskKeys(options: { writing: () => boolean }) {
  let shownAt = Date.now()
  let typedAt = keys === answerKey ? 0 : lastKeyAt
  // An answer that waits to see whether its key is the start of a text.
  let lone: { text: string | null; timer: ReturnType<typeof setTimeout>; answer: LoneAnswer } | null = null
  // The digit that only moved the cursor. It is no text to keep unless text follows at once.
  let mover: string | null = null
  createEffect(
    on(
      covered,
      (hidden) => {
        if (!hidden) shownAt = Date.now()
      },
      { defer: true },
    ),
  )
  const keep = (text: string) => {
    const now = Date.now()
    if (band !== "" && now - typedAt >= TYPING_GAP) band += " "
    band += text
    typedAt = now
    mover = null
  }
  // Drops the waiting answer and gives back the text of its key.
  const drop = (): string => {
    const text = lone?.text ?? ""
    if (lone) {
      clearTimeout(lone.timer)
      lone.answer.undo()
    }
    lone = null
    return text
  }
  const wait = (text: string | null, answer: LoneAnswer) => {
    const timer = setTimeout(() => {
      lone = null
      if (!covered()) answer.run()
    }, LONE_KEY)
    lone = { text, timer, answer }
  }
  onCleanup(() => clearTimeout(lone?.timer))
  usePaste((event) => {
    if (event.defaultPrevented || covered() || options.writing()) return
    keep(drop() + normalizePaste(stripAnsiSequences(decodePasteBytes(event.bytes))))
  })
  return {
    // Called first with every key; true when the key belongs to a message, and does nothing here.
    typing(key: KeyEvent): boolean {
      const text = textOf(key)
      if (lone) {
        // A held key repeats, and an Enter only confirms it.
        if (isEnter(key)) return true
        if (text !== null && text === lone.text) {
          clearTimeout(lone.timer)
          wait(text, lone.answer)
          return true
        }
        const first = drop()
        if (text !== null) {
          keep(first + text)
          return true
        }
      }
      if (pressed("paste", key) && !options.writing()) typedAt = Date.now()
      if (key.ctrl || key.meta || key.super || FREE_KEYS.has(key.name) || Date.now() - typedAt >= TYPING_GAP)
        return false
      if (mover !== null && text !== null) {
        if (/^[1-9]$/.test(text)) return false
        keep(mover + text)
        return true
      }
      if (key.name === "backspace") band = Array.from(band).slice(0, -1).join("")
      if (text === null) typedAt = Date.now()
      else keep(text)
      return true
    },
    // Called with a key the ask has no use for.
    stray(key: KeyEvent): void {
      const text = textOf(key)
      if (text !== null) keep(text)
    },
    // Called with a digit that only moves the cursor: an Enter then waits as it does after typing.
    moved(key: KeyEvent): void {
      typedAt = Date.now()
      mover = textOf(key)
    },
    // `capital` takes a letter typed with Shift. A line feed is Ctrl+J, or Ctrl+Enter in some terminals.
    mayAnswer(key: KeyEvent, capital = false): boolean {
      const modified = key.ctrl || key.meta || key.option || (key.shift && !capital) || key.super || key.hyper
      return !modified && !key.repeated && key.name !== "linefeed" && Date.now() - shownAt >= ANSWER_DELAY
    },
    // Runs an answer given by a digit or letter, unless more text follows at once: "1 more thing" is no yes.
    alone(key: KeyEvent, answer: LoneAnswer): void {
      wait(textOf(key), answer)
    },
  }
}
