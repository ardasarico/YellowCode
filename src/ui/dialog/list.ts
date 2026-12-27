import type { KeyEvent, RGBA } from "@opentui/core"
import { pressed } from "../../keys/keymap.ts"
import type { Span } from "../notice.ts"

export type DialogRow = {
  id: string
  label: string
  value?: string
  // Shown under the row while it is selected, one line for each "\n"-separated part.
  note?: string
  search?: string
  // Drawn in the gutter, and in place of ● while the row is selected.
  marker?: Span
  labelColor?: RGBA
  // A faint word in a column the rows share.
  tag?: string
  // A faint word right after the label, which is cut to leave it room.
  mark?: string
  // A text in a column after the label, drawn in valueColor.
  detail?: string
  // The detail's own colour.
  detailColor?: RGBA
  valueColor?: RGBA
  // Replaces the value while the row is selected.
  selectedValue?: string
  // The value, or the label of a row with none, is being typed: a long one shows its end.
  typing?: boolean
}
// A line that cannot be selected; a text with no spans is a blank line. One with `search` stays when that matches.
export type DialogText = { id: string; spans: Span[]; indent?: number; search?: string }
export type DialogItem = DialogRow | DialogText
export type DialogSection = { title: string; rows: DialogItem[] }

export type DialogLine =
  | { kind: "title"; text: string }
  | { kind: "row"; row: DialogRow }
  | { kind: "note"; text: string }
  | { kind: "text"; text: DialogText }
  | { kind: "gap" }

type ScrollWindow = { start: number; end: number; above: number; below: number }

export const isRow = (item: DialogItem): item is DialogRow => "label" in item

// A search keeps only the matching rows; text lines describe the unfiltered view, so they go too.
export function filterSections(sections: DialogSection[], query: string): DialogSection[] {
  const needle = query.toLowerCase()
  if (!needle) return sections
  return sections
    .map((section) => ({
      ...section,
      rows: section.rows.filter((row) =>
        (isRow(row) ? (row.search ?? row.label) : (row.search ?? "")).toLowerCase().includes(needle),
      ),
    }))
    .filter((section) => section.rows.length > 0)
}

export function selectableIds(sections: DialogSection[]): string[] {
  return sections.flatMap((section) => section.rows.filter(isRow).map((row) => row.id))
}

// Without a current row a step counts from above the first one.
export function moveSelection(ids: string[], current: string | undefined, step: number): string | undefined {
  const index = current === undefined ? -1 : ids.indexOf(current)
  return ids[Math.max(0, Math.min(ids.length - 1, index + step))]
}

// The step of the keys that move further than ↑↓, in a list or a scrolled view: a page, or Home and End all the way.
// Null for any other key.
export function jumpStep(key: KeyEvent, page: number): number | null {
  if (pressed("page-up", key)) return -Math.max(1, page)
  if (pressed("page-down", key)) return Math.max(1, page)
  if (key.name === "home" && !key.ctrl && !key.meta && !key.shift) return -Infinity
  return pressed("bottom", key) ? Infinity : null
}

// A section's title rides on its first item, and a titled section is followed by a gap unless it is the last.
export function dialogLines(sections: DialogSection[], selected: string | undefined): DialogLine[] {
  const lines: DialogLine[] = []
  for (const [position, section] of sections.entries()) {
    for (const [index, item] of section.rows.entries()) {
      if (index === 0 && section.title) lines.push({ kind: "title", text: section.title })
      if (!isRow(item)) {
        lines.push({ kind: "text", text: item })
        continue
      }
      lines.push({ kind: "row", row: item })
      if (item.id === selected && item.note)
        for (const text of item.note.split("\n")) lines.push({ kind: "note", text })
    }
    if (section.title && section.rows.length > 0 && position < sections.length - 1) lines.push({ kind: "gap" })
  }
  return lines
}

// One move of ↑↓ or a page key, `step` rows, in the lines of a list whose view shows the lines of `view` in `rows`. Text
// between two rows that is longer than the view, such as an opened category's entries, cannot be selected: the view
// scrolls through it (`reveal`, the line to bring into view) before the selection moves on.
export function stepThrough(
  lines: DialogLine[],
  selected: string | undefined,
  step: number,
  view: { start: number; end: number },
  rows: number,
): { select?: string; reveal?: number } {
  const found = lines.flatMap((line, index) => (line.kind === "row" ? [{ index, id: line.row.id }] : []))
  const current = found.findIndex((row) => row.id === selected)
  const at = found[current]?.index
  // A move from `from` to `to` would leave some of these lines unseen.
  const long = (from: number, to: number) => to - from >= Math.max(1, rows - 2)
  let to = current
  if (step > 0) {
    const next = found[current + 1]?.index
    if (at !== undefined && at >= view.end) return { reveal: Math.min(view.end - 1 + step, at) }
    if (view.end < lines.length && (next === undefined || long(view.end, next)))
      return { reveal: Math.min(view.end - 1 + step, (next ?? lines.length) - 1) }
    // A page stops at a row with long text under it.
    while (to < Math.min(found.length - 1, current + step)) {
      if (to !== current && long((found[to]?.index ?? 0) + 1, found[to + 1]?.index ?? 0)) break
      to++
    }
  } else {
    const previous = found[current - 1]?.index
    if (at !== undefined && at < view.start) return { reveal: Math.max(view.start + step, at) }
    if (view.start > 0 && (previous === undefined || long(previous + 1, view.start)))
      return { reveal: Math.max(view.start + step, (previous ?? -1) + 1) }
    while (to > Math.max(0, current + step)) {
      if (to !== current && long((found[to - 1]?.index ?? 0) + 1, found[to]?.index ?? 0)) break
      to--
    }
  }
  return { select: found[Math.max(0, to)]?.id }
}

// Below this many rows a list has no room for its "N more" lines.
export const MORE_MIN_ROWS = 3

const counted = (line: DialogLine) => line.kind === "row" || (line.kind === "text" && line.text.spans.length > 0)

// Lines shown at `offset` when `count` lines share `rows`: a hidden part above or below costs one row for its
// "N more" line.
function shown(count: number, rows: number, offset: number) {
  if (count <= rows) return { start: 0, end: count }
  if (rows < MORE_MIN_ROWS) return { start: offset, end: Math.min(count, offset + Math.max(0, rows)) }
  const room = rows - (offset > 0 ? 1 : 0)
  return { start: offset, end: offset + room >= count ? count : Math.max(offset, offset + room - 1) }
}

// Keeps lines `from`..`to` in view and moves the previous offset only as far as that needs.
export function scrollWindow(lines: DialogLine[], rows: number, from: number, to: number, previous: number) {
  const count = lines.length
  const last = Math.max(0, count - rows + 1)
  let offset = count <= rows ? 0 : Math.min(Math.max(0, previous), last)
  while (offset > 0 && from < shown(count, rows, offset).start) offset--
  while (offset < last && to >= shown(count, rows, offset).end) offset++
  // An "↑ more" line in place of the first line alone shows nothing more than starting at the top.
  if (offset === 1 && rows >= MORE_MIN_ROWS) offset = 0
  const view = shown(count, rows, offset)
  const { start } = view
  let { end } = view
  // A heading whose rows are all below the view says nothing there.
  let heading = end
  while (heading > start + 1 && heading < count && ["title", "gap"].includes(lines[heading - 1]?.kind ?? "")) heading--
  if (lines.slice(heading, end).some((line) => line.kind === "title")) end = heading
  return {
    start,
    end,
    above: lines.slice(0, start).filter(counted).length,
    below: lines.slice(end).filter(counted).length,
  } satisfies ScrollWindow
}
