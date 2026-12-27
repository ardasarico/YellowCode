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
// Enters closer together than this come from a held key, which some terminals send as one press after another.
const REPEAT_GAP = 120
const FREE_KEYS = new Set(["up", "down", "left", "right", "pageup", "pagedown", "escape"])

// Not the time of day: that can be set back, and Enter would then stay shut until it has caught up.
export const clock = { now: () => performance.now() }

// When the user last typed. An Enter counts only when it ends a text: the ones after it, and after an answer, are tries
// to answer, and would keep the asks shut for as long as they come.
let lastTypedAt = -Infinity
// The same before the latest key: a handler of the latest key reads the pause before it from this.
let typedBefore = -Infinity
// Text was typed since the last Enter or answer.
let wrote = false
let lastEnterAt = -Infinity
let heldEnter = false
let answeredAt = -Infinity
// The hold ran out at its limit while the user went on typing at the prompt; that typing never sends.
let rushed = false

// Runs for every key before any other key handler (index.tsx registers it first).
export function noteKey(key: KeyEvent): void {
  const now = clock.now()
  typedBefore = lastTypedAt
  if (now - lastTypedAt >= TYPING_GAP) rushed = false
  if (isEnter(key)) {
    heldEnter = now - lastEnterAt < REPEAT_GAP
    lastEnterAt = now
    if (wrote) lastTypedAt = now
    wrote = false
  } else if (!FREE_KEYS.has(key.name)) {
    lastTypedAt = now
    wrote ||= textOf(key) !== null || key.name === "backspace"
  }
}

// The agent view can cover the chat with its ask, as a dialog can.
const [behindAgents, setBehindAgents] = createSignal(false)
export { setBehindAgents }
export const askCovered = () => covered() || behindAgents()

const [held, setHeld] = createSignal(false)
let holdEnds = 0
let asking: () => boolean = () => false
let keeping = false
let release: ReturnType<typeof setTimeout> | undefined

export { held }

// Called as an ask is answered, so the next ask waits only ANSWER_DELAY, not for a pause in the typing.
export function noteAnswer(): void {
  lastTypedAt = -Infinity
  wrote = false
  answeredAt = clock.now()
}

function endHold(): void {
  clearTimeout(release)
  setHeld(false)
}

// The hold ends a second after the typing. While an ask is open it ends only so, since a held key could answer
// it; at the prompt it also ends HOLD_LIMIT after the cancel.
function settle(): void {
  clearTimeout(release)
  const now = clock.now()
  if (now - lastTypedAt >= TYPING_GAP) return endHold()
  if (!asking() && now >= holdEnds) {
    rushed = true
    return endHold()
  }
  const until = asking() ? lastTypedAt + TYPING_GAP : Math.min(lastTypedAt + TYPING_GAP, holdEnds)
  release = setTimeout(settle, until - now)
}

// An ask that the agent takes back while the user types an answer for it leaves the rest of that typing to the prompt,
// or to the next ask, where it is no answer: keys are dropped while they keep coming less than a second apart.
// `keep` holds on to what they type, for the prompt.
export function holdKeys(isAsking: () => boolean, keep: boolean): void {
  const now = clock.now()
  if (now - lastTypedAt >= TYPING_GAP) return
  asking = isAsking
  keeping = keep && !held()
  holdEnds = now + HOLD_LIMIT
  setHeld(true)
  settle()
}

// True when this key is dropped. Arrows, page keys, Esc and keys with Ctrl or Meta always act.
export function heldKey(key: KeyEvent): boolean {
  if (!held()) return false
  if (clock.now() - typedBefore >= TYPING_GAP) {
    endHold()
    return false
  }
  settle()
  const dropped = held() && !key.ctrl && !key.meta && !FREE_KEYS.has(key.name)
  if (dropped && keeping) rest = key.name === "backspace" ? rest.slice(0, -1) : rest + (textOf(key) ?? "")
  return dropped
}

// True while an Enter at the prompt is no send: it belongs to typing the hold let through at its limit, or is the second
// press of a double one that answered an ask. The prompt keeps the text.
export function rushedSubmit(): boolean {
  return rushed || clock.now() - answeredAt < ANSWER_DELAY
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
// dialog or the agent view covered comes into view as that closes. Text that is no key of the ask, or a paste, means the user
// writes a message and may not look: no key acts then until the typing has paused for TYPING_GAP. Typing at the prompt
// just before the ask counts too. The Enter that ends the text belongs to it; the ones after it do not start the pause
// over. Arrows, page keys, Esc and keys with Ctrl or Meta always act.
// `writing` is true while a field of the ask takes the text.
export function createAskKeys(options: { writing: () => boolean }) {
  let shownAt = clock.now()
  let typedAt = lastTypedAt
  // The Enter that ends the text typed last is still to come.
  let open = wrote
  // An answer that waits to see whether its key is the start of a text.
  let lone: { text: string | null; timer: ReturnType<typeof setTimeout>; answer: LoneAnswer } | null = null
  // The digit that only moved the cursor. It is no text to keep unless text follows at once.
  let mover: string | null = null
  createEffect(
    on(
      askCovered,
      (hidden) => {
        if (!hidden) shownAt = clock.now()
      },
      { defer: true },
    ),
  )
  const keep = (text: string) => {
    const now = clock.now()
    if (band !== "" && now - typedAt >= TYPING_GAP) band += " "
    band += text
    typedAt = now
    open = true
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
      if (!askCovered()) answer.run()
    }, LONE_KEY)
    lone = { text, timer, answer }
  }
  onCleanup(() => clearTimeout(lone?.timer))
  usePaste((event) => {
    if (event.defaultPrevented || askCovered() || options.writing()) return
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
      if (pressed("paste", key) && !options.writing()) typedAt = clock.now()
      if (key.ctrl || key.meta || key.super || FREE_KEYS.has(key.name) || clock.now() - typedAt >= TYPING_GAP)
        return false
      if (mover !== null && text !== null) {
        if (/^[1-9]$/.test(text)) return false
        keep(mover + text)
        return true
      }
      if (key.name === "backspace") band = Array.from(band).slice(0, -1).join("")
      if (text !== null) keep(text)
      else if (open || !isEnter(key)) typedAt = clock.now()
      if (isEnter(key)) open = false
      return true
    },
    // Called with a key the ask has no use for.
    stray(key: KeyEvent): void {
      const text = textOf(key)
      if (text !== null) keep(text)
    },
    // Called with a digit that only moves the cursor: an Enter then waits as it does after typing.
    moved(key: KeyEvent): void {
      typedAt = clock.now()
      open = true
      mover = textOf(key)
    },
    // `capital` takes a letter typed with Shift. A line feed is Ctrl+J, or Ctrl+Enter in some terminals.
    mayAnswer(key: KeyEvent, capital = false): boolean {
      const modified = key.ctrl || key.meta || key.option || (key.shift && !capital) || key.super || key.hyper
      const repeats = key.repeated || (isEnter(key) && heldEnter)
      return !modified && !repeats && key.name !== "linefeed" && clock.now() - shownAt >= ANSWER_DELAY
    },
    // Runs an answer given by a digit or letter, unless more text follows at once: "1 more thing" is no yes.
    alone(key: KeyEvent, answer: LoneAnswer): void {
      wait(textOf(key), answer)
    },
  }
}
