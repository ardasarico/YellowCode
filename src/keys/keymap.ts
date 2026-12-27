import { setActionKeys, settings } from "../settings/settings.ts"
import { ACTIONS } from "./actions.ts"
import { type KeyBinding, matches, parseKey, showKey } from "./keys.ts"

type KeyEvent = Parameters<typeof matches>[1]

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
