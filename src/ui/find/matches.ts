import type { Ask, ItemId, Session, ToolCall } from "../../session/types.ts"
import { movedPart } from "../../session/moved.ts"
import { diffRows } from "../diff.ts"
import { printable, searchSource } from "../../text.ts"
import { type FoldSpan, foldSpans, messageEntries } from "../markdown/folds.ts"
import { isPeerSend } from "../peer-send-row.tsx"
import { asksByTool, type Row } from "../structure.ts"
import { hasThinkingText } from "../thinking.tsx"
import { answerLines, mcpArguments, relative, shownTitle } from "../tool-call.tsx"

// A chat item with matches. `row` is the chat row it is in once `opens` are open.
export type Found = { id: ItemId; row: string; opens: string[]; count: number }

export const patternOf = (query: string): RegExp => new RegExp(searchSource(query), "giu")

const countIn = (text: string, pattern: RegExp) => text.match(pattern)?.length ?? 0

// The marks a reply is written with and the chat does not show. A search for one of them looks at the text as it is.
const MARKS = /\*\*|~~|`|\[([^\]\n]+)\]\([^)\n]*\)/g
const shownMarkdown = (markdown: string, pattern: RegExp) =>
  /[*~`[\]()]/.test(pattern.source.replaceAll("[iİı]", "")) ? markdown : markdown.replace(MARKS, "$1")

// What the call's row shows once it is open.
function toolTexts(tool: ToolCall, session: Session, asks: Map<string, Ask>): string[] {
  if (isPeerSend(tool)) return [mcpArguments(tool.input), tool.result]
  const target = relative(
    tool.summary || (tool.server ? mcpArguments(tool.input) : ""),
    session.info?.cwd || process.cwd(),
  )
  const head = `${shownTitle(tool)} ${target}`
  if (tool.toolKind === "agent" || tool.toolKind === "workflow" || tool.toolKind === "todo") return [head]
  if (tool.toolKind === "question") return [head, ...answerLines(tool, asks.get(tool.id) ?? null)]
  if (tool.status === "done" && tool.createdFile) return [head, tool.content ?? ""]
  if (tool.status === "done" && tool.patch && tool.patch.length > 0)
    return [head, ...diffRows(tool.patch).map((row) => (row.kind === "gap" ? "" : row.text))]
  return [head, tool.result]
}

function countOf(session: Session, asks: Map<string, Ask>, id: ItemId, pattern: RegExp): number {
  const item = session.byId[id]
  if (item?.kind === "text") return countIn(shownMarkdown(item.markdown, pattern), pattern)
  if (item?.kind === "user") return countIn(printable(item.text), pattern)
  if (item?.kind === "system") return countIn(item.text, pattern)
  if (item?.kind === "thinking") return hasThinkingText(item) ? countIn(item.text, pattern) : 0
  if (item?.kind === "tool")
    return toolTexts(item, session, asks).reduce((sum, text) => sum + countIn(text, pattern), 0)
  return 0
}

type Place = Omit<Found, "count">

function placesOf(row: Row, run: string[]): Place[] {
  if (row.kind === "run") return row.rows.flatMap((inner) => placesOf(inner, [row.id]))
  if (row.kind === "group") return row.members.map((id) => ({ id, row: row.id, opens: [...run, row.id, id] }))
  if (row.kind === "end" || row.kind === "rewound") return []
  return [{ id: row.id, row: row.id, opens: row.kind === "markdown" || row.kind === "system" ? run : [...run, row.id] }]
}

// Every item with matches, the newest first; null between items, where the caller may stop for a while.
export function* findIn(session: Session, rows: readonly Row[], pattern: RegExp): Generator<Found | null> {
  const older = movedPart(session)
  const asks = new Map([...(older ? asksByTool(older) : []), ...asksByTool(session)])
  // The rows of an open run are in the list a second time, after it.
  const nested = new Set(rows.flatMap((row) => (row.kind === "run" ? row.rows.map((inner) => inner.id) : [])))
  for (const row of rows.toReversed()) {
    if (nested.has(row.id)) continue
    for (const place of placesOf(row, []).toReversed()) {
      const count = countOf(session, asks, place.id, pattern)
      yield count > 0 ? { ...place, count } : null
    }
  }
}

export type Opening = {
  opens: string[]
  // The folds of a reply ahead of the match, and the innermost one that holds it: they say where it is drawn.
  before: FoldSpan[]
  inside: FoldSpan | null
}

// What has to be open for the nth match of the item to show, the folds inside a reply included.
export function opensFor(session: Session, found: Found, pattern: RegExp, nth: number): Opening {
  const item = session.byId[found.id]
  if (item?.kind !== "text") return { opens: found.opens, before: [], inside: null }
  const spans = foldSpans(messageEntries(item.markdown), item.id, (text) =>
    countIn(shownMarkdown(text, pattern), pattern),
  )
  const holding = spans.filter((span) => span.from <= nth && nth < span.from + span.count)
  const before: FoldSpan[] = []
  let end = 0
  for (const span of spans) {
    if (span.from < end || span.from + span.count > nth) continue
    before.push(span)
    end = span.from + span.count
  }
  return { opens: [...found.opens, ...holding.map((span) => span.id)], before, inside: holding.at(-1) ?? null }
}
