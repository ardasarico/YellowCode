// Web addresses in plain text, and which one is under a click.
import { measureEditText, type TextBufferRenderable, type WidthMethod } from "@opentui/core"

// An apostrophe ends an address, as Turkish puts one before a suffix. An image's label can follow without a space.
const ADDRESS = /https?:\/\/(?:(?!\[(?:Image|Video) \d)[^\s<>"'’`])+/gi
// What ends the sentence rather than the address.
const TRAILING = ".,;:!?*]}"

export type Link = { start: number; end: number }

// Without the punctuation after it, or a closing parenthesis it did not open.
function addressLength(found: string): number {
  let open = 0
  let end = 0
  for (let at = 0; at < found.length; at++) {
    const char = found[at] ?? ""
    if (char === "(") open++
    else if (char === ")" && --open < 0) break
    if (!TRAILING.includes(char)) end = at + 1
  }
  return end
}

export function webLinks(text: string): Link[] {
  return [...text.matchAll(ADDRESS)].flatMap(({ 0: found, index }) => {
    const end = index + addressLength(found)
    return URL.canParse(text.slice(index, end)) ? [{ start: index, end }] : []
  })
}

export function isWebAddress(text: string): boolean {
  const [link] = webLinks(text)
  return link?.start === 0 && link.end === text.length
}

// The clicked column counted from the start of the whole text, each line break as one; null past the end of a row.
export function columnAt(text: TextBufferRenderable, x: number, y: number): number | null {
  const { lineStartCols, lineWidthCols } = text.lineInfo
  const [row, column] = [y - text.y, x - text.x]
  return column < (lineWidthCols[row] ?? 0) ? (lineStartCols[row] ?? 0) + column : null
}

export function linkAt(text: TextBufferRenderable, x: number, y: number, widthMethod: WidthMethod): string | null {
  const clicked = columnAt(text, x, y)
  if (clicked === null) return null
  const plain = text.plainText
  let [column, from] = [0, 0]
  for (const { start, end } of webLinks(plain)) {
    column += measureEditText(plain.slice(from, start), { widthMethod })
    if (clicked < column) return null
    column += measureEditText(plain.slice(start, end), { widthMethod })
    if (clicked < column) return plain.slice(start, end)
    from = end
  }
  return null
}
