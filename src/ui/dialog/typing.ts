import { decodePasteBytes, type KeyEvent } from "@opentui/core"
import { usePaste } from "@opentui/solid"
import { shownText } from "../format.ts"
import type { FooterAction } from "./list-view.tsx"

export function typedChar(key: KeyEvent): boolean {
  const code = key.sequence.charCodeAt(0)
  return !key.ctrl && !key.meta && !key.super && code >= 32 && code !== 127
}

// A one-line field's text after the key; null when the key does not edit it.
export function editText(text: string, key: KeyEvent): string | null {
  if (key.ctrl && key.name === "u") return ""
  if (key.name === "backspace") return Array.from(text).slice(0, -1).join("")
  return typedChar(key) ? text + key.sequence : null
}

const pastedLine = (text: string) => shownText(text.trim().split(/[\r\n]/)[0] ?? "")

// A dialog's fields are drawn from its keys and never have the renderer's focus, so a paste is taken from the renderer.
// They hold one line, so only the first line of the paste goes in.
export function usePastedLine(onLine: (line: string) => void): void {
  usePaste((event) => {
    if (event.defaultPrevented) return
    event.preventDefault()
    event.stopPropagation()
    const line = pastedLine(decodePasteBytes(event.bytes))
    if (line) onLine(line)
  })
}

// With a search typed, Esc clears it first.
export const clearsSearch = (items: FooterAction[]): FooterAction[] => [
  ...items.filter((item) => item.key !== "esc"),
  { key: "esc", action: "clear search" },
]
