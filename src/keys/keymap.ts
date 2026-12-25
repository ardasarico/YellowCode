import { setActionKeys, settings } from "../settings/settings.ts"
import { type KeyBinding, matches, parseKey, showKey } from "./keys.ts"

type KeyEvent = Parameters<typeof matches>[1]

// The default keys use ctrl with a letter or a named key: a symbol sits elsewhere on every layout, and a key that only
// the kitty keyboard protocol tells apart (ctrl+enter, cmd) has a second one that every terminal sends.
const ACTIONS = [
  { id: "palette", label: "Command palette", section: "Anywhere", keys: ["ctrl+p"] },
  { id: "agents", label: "Agent panel", section: "Anywhere", keys: ["ctrl+t"] },
  { id: "search", label: "Search in the chat", section: "Anywhere", keys: ["ctrl+f"] },
  { id: "background", label: "Send to background", section: "Anywhere", keys: ["ctrl+b"] },
  { id: "sidebar", label: "Toggle sidebar", section: "Anywhere", keys: ["ctrl+s", "f3"] },
  { id: "changes", label: "Changed files", section: "Anywhere", keys: ["f2"] },
  { id: "ultracode", label: "Toggle ultracode", section: "Anywhere", keys: ["f4"] },
  { id: "mode", label: "Next permission mode", section: "Anywhere", keys: ["shift+tab"] },
  { id: "model-next", label: "Next favorite model", section: "Anywhere", keys: ["shift+right"] },
  { id: "model-previous", label: "Previous favorite model", section: "Anywhere", keys: ["shift+left"] },
  { id: "effort-up", label: "More effort", section: "Anywhere", keys: ["shift+up"] },
  { id: "effort-down", label: "Less effort", section: "Anywhere", keys: ["shift+down"] },
  { id: "focus", label: "Move between prompt and chat", section: "Anywhere", keys: ["tab"] },
  { id: "page-up", label: "Scroll the chat up", section: "Anywhere", keys: ["pageup"] },
  { id: "page-down", label: "Scroll the chat down", section: "Anywhere", keys: ["pagedown"] },
  { id: "bottom", label: "Jump to the bottom", section: "Anywhere", keys: ["end"] },
  { id: "report", label: "Open the copied report", section: "Anywhere", keys: ["ctrl+o"] },
  { id: "leave-pane", label: "Leave a mod pane", section: "Anywhere", keys: ["ctrl+g", "ctrl+]"] },
  { id: "newline", label: "New line", section: "Prompt", keys: ["shift+enter", "ctrl+j"] },
  { id: "send-now", label: "Send now", section: "Prompt", keys: ["ctrl+enter", "cmd+enter", "alt+enter"] },
  { id: "paste", label: "Paste", section: "Prompt", keys: ["ctrl+v", "cmd+v"] },
  { id: "unfold", label: "Unfold a pasted text", section: "Prompt", keys: ["ctrl+x"] },
  { id: "editor", label: "Write in your editor", section: "Prompt", keys: ["ctrl+g"] },
  { id: "undo", label: "Undo", section: "Prompt", keys: ["ctrl+z", "cmd+z", "ctrl+_", "ctrl+-"] },
  { id: "redo", label: "Redo", section: "Prompt", keys: ["ctrl+shift+z", "cmd+shift+z"] },
] as const

export type KeyAction = (typeof ACTIONS)[number]["id"]
export type KeyActionRow = { id: KeyAction; label: string; section: string; keys: readonly string[] }
export const KEY_ACTIONS: readonly KeyActionRow[] = ACTIONS

const defaults = (id: KeyAction): readonly string[] => KEY_ACTIONS.find((action) => action.id === id)?.keys ?? []

const parsed = new Map<string, KeyBinding | null>()
function binding(text: string): KeyBinding | null {
  if (!parsed.has(text)) parsed.set(text, parseKey(text))
  return parsed.get(text) ?? null
}

// The action's keys: the saved ones, else the defaults. A saved empty list leaves the action without a key.
export const keysOf = (id: KeyAction): readonly string[] => settings.keys[id] ?? defaults(id)

export const bindingsOf = (id: KeyAction): KeyBinding[] => keysOf(id).flatMap((text) => binding(text) ?? [])

export const pressed = (id: KeyAction, key: KeyEvent): boolean => bindingsOf(id).some((own) => matches(own, key))

export const changed = (id: KeyAction): boolean => id in settings.keys

// The action's first key as the hints show it; null when it has none.
export function keyHint(id: KeyAction): string | null {
  const [first] = keysOf(id)
  return first === undefined ? null : showKey(first)
}

// "ctrl+s sidebar", or nothing for an action without a key.
export function hinted(id: KeyAction, word: string): string[] {
  const key = keyHint(id)
  return key === null ? [] : [`${key} ${word}`]
}

// `keys` null goes back to the defaults.
export const setKeys = (id: KeyAction, keys: string[] | null): void => setActionKeys(id, keys)

const same = (a: KeyBinding, b: KeyBinding) =>
  a.name === b.name && a.ctrl === b.ctrl && a.shift === b.shift && a.meta === b.meta && a.super === b.super

// A mod pane that has the focus takes its key before the prompt could, so these two may share one.
const apart = (a: string, b: string) => [a, b].toSorted().join() === "editor,leave-pane"

// The other actions that have one of the action's keys.
export function clashes(id: KeyAction): KeyActionRow[] {
  const own = bindingsOf(id)
  return KEY_ACTIONS.filter(
    (other) =>
      other.id !== id &&
      !apart(id, other.id) &&
      bindingsOf(other.id).some((theirs) => own.some((mine) => same(mine, theirs))),
  )
}

const ALONE = /^(f\d+|tab|pageup|pagedown|home|end|insert)$/
const WITH_SHIFT = /^(f\d+|tab|return|up|down|left|right|pageup|pagedown|home|end)$/

// Why a key cannot be an action's; null when it can. Keys that type, move the cursor or have a fixed job are left out.
export function unusable(text: string): string | null {
  const key = parseKey(text)
  if (!key) return "That is not a key"
  if (key.name === "escape" || (key.ctrl && key.name === "c" && !key.shift && !key.meta && !key.super))
    return `${showKey(text)} is taken`
  if (key.ctrl || key.meta || key.super) return null
  if ((key.shift ? WITH_SHIFT : ALONE).test(key.name)) return null
  return `${showKey(text)} needs ctrl, alt or cmd`
}
