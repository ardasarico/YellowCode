export type KeyBinding = { name: string; ctrl: boolean; shift: boolean; meta: boolean; super: boolean }

type KeyEventLike = {
  name: string
  ctrl: boolean
  shift: boolean
  meta: boolean
  option?: boolean
  super?: boolean
  baseCode?: number
}

const ALT = ["alt", "meta", "option"]
const SUPER = ["cmd", "super"]
const MODIFIERS = new Set(["ctrl", "shift", ...ALT, ...SUPER])
const NAMES: Record<string, string> = { enter: "return", esc: "escape" }
const SHOWN: Record<string, string> = {
  return: "enter",
  escape: "esc",
  up: "↑",
  down: "↓",
  left: "←",
  right: "→",
  pageup: "pgup",
  pagedown: "pgdn",
}

export function parseKey(text: string): KeyBinding | null {
  const lower = text.trim().toLowerCase()
  const plus = lower === "+" || lower.endsWith("++")
  const parts = (plus ? lower.slice(0, -1) : lower).split("+")
  const last = parts.pop()
  const name = plus ? "+" : last
  if (!name || parts.some((part) => !MODIFIERS.has(part))) return null
  return {
    name: NAMES[name] ?? name,
    ctrl: parts.includes("ctrl"),
    shift: parts.includes("shift"),
    meta: ALT.some((word) => parts.includes(word)),
    super: SUPER.some((word) => parts.includes(word)),
  }
}

export function matches(binding: KeyBinding, key: KeyEventLike): boolean {
  // A terminal without the kitty keyboard protocol sends ctrl+j as a bare line feed.
  if (key.name === "linefeed")
    return binding.name === "j" && binding.ctrl && !binding.shift && !binding.meta && !binding.super
  const meta = key.meta || key.option === true
  if (binding.ctrl !== key.ctrl || binding.shift !== key.shift || binding.meta !== meta) return false
  if (binding.super !== (key.super === true)) return false
  // A terminal without the kitty keyboard protocol sends NUL for ctrl+`, which reads as ctrl+space.
  if (binding.name === "`" && binding.ctrl && key.name === "space") return true
  return binding.name === key.name.toLowerCase()
}

// A pressed key as a key string, like "ctrl+shift+k".
export function keyText(key: KeyEventLike): string {
  const alt = key.meta || key.option === true
  const name = key.name === "linefeed" ? "j" : key.name.toLowerCase()
  const ctrl = key.ctrl || key.name === "linefeed"
  return [ctrl && "ctrl", alt && "alt", key.shift && "shift", key.super && "cmd", name].filter(Boolean).join("+")
}

// What a key types into a field; empty when it types nothing.
export function typedText(key: KeyEventLike & { sequence: string }): string {
  const code = key.sequence.charCodeAt(0)
  return !key.ctrl && !key.meta && !key.super && code >= 32 && code !== 127 ? key.sequence : ""
}

// A key string as the hints show it, like "ctrl+enter", "shift+↑" or "F3".
export function showKey(text: string): string {
  const parts = text.toLowerCase().split("+")
  const name = parts.pop() ?? ""
  return [...parts, SHOWN[name] ?? (/^f\d+$/.test(name) ? name.toUpperCase() : name)].join("+")
}

// A layout without Latin letters types another character for the key, and the kitty keyboard protocol also says which
// key it is on a US layout. The key gets that name, so "ctrl+p" and a dialog's "c" work on such a layout.
export function nameByPosition(key: {
  name: string
  ctrl?: boolean
  meta?: boolean
  super?: boolean
  baseCode?: number
}): void {
  if (key.baseCode === undefined || key.baseCode <= 32 || key.baseCode >= 127) return
  const [typed, more] = Array.from(key.name)
  if (typed === undefined || more !== undefined || typed <= "\x7f") return
  // A Latin layout's own letters, such as ğ or ö, are no other key's: typed alone they must not run its action.
  if (!key.ctrl && !key.meta && !key.super && /\p{Script=Latin}/u.test(typed)) return
  key.name = String.fromCodePoint(key.baseCode).toLowerCase()
}

// One character, or a name a terminal sends.
const NAMED =
  /^(.|f\d{1,2}|kp\w+|media\w+|return|escape|tab|space|backspace|delete|insert|home|end|pageup|pagedown|up|down|left|right|linefeed|clear|menu|pause|printscreen|scrolllock|numlock|capslock)$/u
const ALONE = /^(f\d+|tab|pageup|pagedown|home|end|insert)$/
const WITH_SHIFT = /^(f\d+|tab|return|up|down|left|right|pageup|pagedown|home|end)$/

// Why a key cannot be an action's; null when it can. Keys that type, move the cursor or have a fixed job are left out.
export function unusable(text: string): string | null {
  const key = parseKey(text)
  if (!key || !NAMED.test(key.name)) return "That is not a key"
  if (key.name === "escape" || (key.ctrl && key.name === "c" && !key.shift && !key.meta && !key.super))
    return `${showKey(text)} is taken`
  if (key.ctrl || key.meta || key.super) return null
  if ((key.shift ? WITH_SHIFT : ALONE).test(key.name)) return null
  return `${showKey(text)} needs ctrl, alt or cmd`
}
