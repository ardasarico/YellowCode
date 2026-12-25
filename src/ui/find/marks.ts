import {
  type OptimizedBuffer,
  type Renderable,
  RGBA,
  type ScrollBoxRenderable,
  TextBufferRenderable,
} from "@opentui/core"
import { theme } from "../../theme/theme.ts"

// A run of cells on one line, from the top left cell of the text it is in.
type Cells = { x: number; y: number; width: number }
// One match; more than one run when the text wraps inside it.
type Match = { text: TextBufferRenderable; cells: Cells[] }

const widthOf = (text: string) => Bun.stringWidth(text.replaceAll("\t", "  "))

function matchesOf(text: TextBufferRenderable, pattern: RegExp): Cells[][] {
  const lines = text.plainText.split("\n")
  const hits = lines.flatMap((line, source) =>
    [...line.matchAll(pattern)].map((match) => ({
      source,
      line,
      start: match.index,
      end: match.index + match[0].length,
    })),
  )
  if (hits.length === 0) return []
  const { lineStartCols, lineWidthCols, lineSources } = text.lineInfo
  // Where each source line's drawn lines start.
  const first = new Map<number, number>()
  lineSources.forEach((source, index) => {
    if (!first.has(source)) first.set(source, index)
  })
  return hits.flatMap(({ source, line, start, end }) => {
    const top = first.get(source)
    if (top === undefined) return []
    const from = widthOf(line.slice(0, start))
    const to = from + widthOf(line.slice(start, end))
    const cells: Cells[] = []
    for (let y = top; lineSources[y] === source; y++) {
      const offset = (lineStartCols[y] ?? 0) - (lineStartCols[top] ?? 0)
      const left = Math.max(from, offset)
      const right = Math.min(to, offset + (lineWidthCols[y] ?? 0))
      if (left < right && left - offset < text.width) cells.push({ x: left - offset, y, width: right - left })
    }
    return cells.length > 0 ? [cells] : []
  })
}

// A long text is read again only once it changed: this runs on every frame.
const known = new WeakMap<TextBufferRenderable, { key: string; matches: Cells[][] }>()

function cached(text: TextBufferRenderable, pattern: RegExp): Cells[][] {
  const key = `${pattern.source}\n${text.textLength} ${text.width} ${text.virtualLineCount}`
  const found = known.get(text)
  if (found?.key === key) return found.matches
  const matches = matchesOf(text, pattern)
  known.set(text, { key, matches })
  return matches
}

// The matches drawn inside `element`, in reading order.
export function drawnMatches(element: Renderable, pattern: RegExp): Match[] {
  if (!element.visible) return []
  if (element instanceof TextBufferRenderable) {
    const text = element
    return cached(text, pattern).map((cells) => ({ text, cells }))
  }
  return element.getChildren().flatMap((child) => drawnMatches(child, pattern))
}

function paint(
  buffer: OptimizedBuffer,
  { text, cells }: Match,
  clip: ScrollBoxRenderable["viewport"],
  fg: RGBA,
  bg: RGBA,
): void {
  const { buffers, width } = buffer
  const bottom = Math.min(clip.y + clip.height, buffer.height)
  const end = Math.min(clip.x + clip.width, width)
  for (const run of cells) {
    const y = text.y + run.y
    if (y < Math.max(clip.y, 0) || y >= bottom) continue
    for (let x = Math.max(text.x + run.x, 0); x < Math.min(text.x + run.x + run.width, text.x + text.width, end); x++) {
      const at = (y * width + x) * 4
      buffers.fg.set(fg.buffer, at)
      buffers.bg.set(bg.buffer, at)
    }
  }
}

// Marks the matches of the rows in view; the one the search is at stands out.
export function markMatches(
  buffer: OptimizedBuffer,
  rows: Iterable<Renderable>,
  clip: ScrollBoxRenderable["viewport"],
  pattern: RegExp,
  current: Match | undefined,
): void {
  for (const row of rows)
    for (const match of drawnMatches(row, pattern)) paint(buffer, match, clip, theme.text, theme.frame)
  if (current) paint(buffer, current, clip, theme.background ?? RGBA.fromIndex(0), theme.warning)
}
