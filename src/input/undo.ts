import { graphemes } from "./draft.ts"

type Field = { readonly plainText: string; cursorOffset: number }
type Change = { added: boolean; at: number; text: string }

// The one character typed or deleted between two texts; null for any other change, as a paste makes.
function change(before: string, after: string): Change | null {
  const added = after.length > before.length
  const [short, long] = added ? [before, after] : [after, before]
  let at = 0
  while (at < short.length && short[at] === long[at]) at++
  const end = at + long.length - short.length
  if (long.slice(end) !== short.slice(at)) return null
  const text = long.slice(at, end)
  return Array.from(graphemes.segment(text)).length === 1 ? { added, at, text } : null
}

// Whether two changes in a row touch the same word. The spaces before a word belong to it.
function sameWord(first: Change, second: Change): boolean {
  if (first.added !== second.added) return false
  const ahead = second.at === first.at ? !first.added : first.added
  const [left, right] = ahead ? [first, second] : [second, first]
  if (first.at !== second.at && left.at + left.text.length !== right.at) return false
  return /\s/.test(left.text) || !/\s/.test(right.text)
}

// The history of a field holds every typed or deleted character as a step of its own. This takes the steps of one
// word: `step` goes one further, by undo or redo, and `back` returns from the first step of another word.
export function stepWord(field: Field, step: () => void, back: () => void): void {
  let last: Change | null = null
  for (;;) {
    const text = field.plainText
    const cursor = field.cursorOffset
    step()
    const current = change(text, field.plainText)
    if (last && field.plainText !== text && !(current && sameWord(last, current))) {
      back()
      field.cursorOffset = cursor
      return
    }
    if (!current) return
    last = current
  }
}
