import type { KeyEvent } from "@opentui/core"
import { theme } from "../../theme/theme.ts"
import type { DialogText } from "../dialog/list.ts"
import { cut, cutPath, printable as clean } from "../format.ts"
import { printable } from "../dialog/list-view.tsx"

export const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`

// `<head>: a.ts, b.ts, +1 more`, with as many names as fit.
export function named(head: string, paths: readonly string[], room: number): string {
  const names = paths.map(clean)
  for (let count = names.length; count > 0; count--) {
    const left = names.length - count
    const text = `${head}: ${names.slice(0, count).join(", ")}${left > 0 ? `, +${left} more` : ""}`
    if (count === 1 || Bun.stringWidth(text) <= room) return cut(text, room)
  }
  return head
}

const line = (id: string, text: string): DialogText => ({ id, spans: [{ text: `  ${text}`, fg: theme.text }] })

// One line for each file up to `max`, the rest counted.
export function fileLines(paths: readonly string[], max: number, room: number): DialogText[] {
  const shown = paths.length > max ? paths.slice(0, max - 1) : paths
  return [
    ...shown.map((path) => line(`file-${path}`, cutPath(clean(path), room - 2))),
    ...(shown.length < paths.length ? [line("more", `+${paths.length - shown.length} more`)] : []),
  ]
}

export const muted = (id: string, text: string): DialogText => ({ id, spans: [{ text, fg: theme.panelMuted }] })
export const blank = (id: string): DialogText => ({ id, spans: [] })

// How long a dialog that opened by itself, or on a second look at the same key, waits before Enter counts, and how long
// after a typed character.
const OPEN_MS = 500
const TYPING_MS = 1000

// True for an Enter meant for what was on the screen before.
export type Guard = (key: KeyEvent) => boolean

export function enterGuard(): Guard {
  const opened = Date.now()
  let typed = 0
  return (key) => {
    const now = Date.now()
    if (key.name === "return") return now - opened < OPEN_MS || now - typed < TYPING_MS
    if (printable(key)) typed = now
    return false
  }
}
