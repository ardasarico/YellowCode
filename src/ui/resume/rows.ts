import type { AgentKindId } from "../../agent/ids.ts"
import type { Missing } from "../../agent/registry.ts"
import type { SessionEntry, SessionHit, SessionRef } from "../../agent/sessions.ts"
import { foldCase } from "../../text.ts"
import { theme } from "../../theme/theme.ts"
import type { DialogItem, DialogRow, DialogSection } from "../dialog/list.ts"
import { cutStart, formatAgo, NO_PROMPT, pad } from "../format.ts"
import type { Span } from "../notice.ts"

// `names` are the agents' names for the rows; null while one agent is listed, whose rows show no name. `pinned` are the
// sessions the user keeps at the top of /resume, `copies` those that began as a copy of another, `missing` the agents
// whose sessions could not be read in time.
export type SessionList = {
  entries: SessionEntry[]
  names: Record<AgentKindId, string> | null
  pinned?: readonly SessionRef[]
  copies?: readonly SessionRef[]
  missing?: readonly Missing[]
}

const widest = (texts: string[]) => Math.max(0, ...texts.map((text) => Bun.stringWidth(text)))

// The time a row shows on its right, after its agent's name when rows are named; both in columns the rows share.
export function rowEnd(list: SessionList, now: number): (entry: SessionEntry) => string {
  const { names } = list
  if (!names) return (entry) => formatAgo(entry.modified, now)
  const nameOf = (entry: SessionEntry) => names[entry.ref.agent] ?? entry.ref.agent
  const nameWidth = widest(list.entries.map(nameOf))
  const agoWidth = widest(list.entries.map((entry) => formatAgo(entry.modified, now)))
  return (entry) => `${pad(nameOf(entry), nameWidth)}  ${formatAgo(entry.modified, now).padStart(agoWidth)}`
}

// Sessions of different agents may share an id.
export const rowId = (ref: SessionRef) => `${ref.agent}:${ref.id}`

// The word after a copy's title, which is the same as its original's.
export const COPY = "copy"
export const copyIds = ({ copies }: SessionList): ReadonlySet<string> => new Set((copies ?? []).map(rowId))

const titled = (section: DialogSection) => section.rows.length > 0

const inTitle = (entry: SessionEntry, query: string) =>
  foldCase(`${entry.title}\n${entry.firstPrompt}`).includes(foldCase(query))

const holds = ({ line }: SessionHit, query: string) =>
  foldCase(`${line.before}${line.match}${line.after}`).includes(foldCase(query))

// The hits that hold for a longer query too, until its own search has looked.
export const stillFound = (hits: SessionHit[], query: string) => hits.filter((hit) => holds(hit, query))

// The line around the match in `room` columns: the match stays in view, with a third of the room ahead of it at least.
function lineSpans({ before, match, after }: SessionHit["line"], room: number): Span[] {
  const rest = Bun.stringWidth(`${match}${after}`)
  const lead = Math.max(Math.floor(room / 3), room - rest)
  const head = Bun.stringWidth(before) <= lead ? before : `…${cutStart(before, lead - 1)}`
  return [
    { text: head, fg: theme.panelMuted },
    { text: match, fg: theme.text, bold: true },
    { text: after, fg: theme.panelMuted },
  ].filter((span) => span.text !== "")
}

// The rows of /resume: the pinned sessions ahead of the others; under a search the sessions with it in their title or
// first prompt, then those with it further on, each over the line that has it.
export function resumeSections(
  list: SessionList,
  { query, hits, room, now }: { query: string; hits: SessionHit[]; room: number; now: number },
): DialogSection[] {
  const end = rowEnd(list, now)
  const pinned = new Set((list.pinned ?? []).map(rowId))
  const copied = copyIds(list)
  const row = (entry: SessionEntry): DialogRow => ({
    id: rowId(entry.ref),
    label: entry.title || NO_PROMPT,
    labelColor: entry.title ? undefined : theme.panelMuted,
    ...(copied.has(rowId(entry.ref)) ? { mark: COPY } : {}),
    value: end(entry),
    ...(pinned.has(rowId(entry.ref)) ? { marker: { text: "★", fg: theme.accent } } : {}),
  })
  const on = list.entries.filter((entry) => pinned.has(rowId(entry.ref)))
  const off = list.entries.filter((entry) => !pinned.has(rowId(entry.ref)))
  if (query === "")
    return [
      { title: "Pinned", rows: on.map(row) },
      { title: on.length > 0 ? "Others" : "", rows: off.map(row) },
    ].filter(titled)
  const titles = [...on, ...off].filter((entry) => inTitle(entry, query))
  const named = new Set(titles.map((entry) => rowId(entry.ref)))
  const lines = new Map(hits.map((hit) => [rowId(hit.ref), hit.line]))
  const found = [...on, ...off].flatMap((entry): DialogItem[] => {
    const id = rowId(entry.ref)
    const line = named.has(id) ? undefined : lines.get(id)
    return line ? [row(entry), { id: `line-${id}`, spans: lineSpans(line, room - 2), indent: 2 }] : []
  })
  return [
    { title: found.length > 0 ? "Titles" : "", rows: titles.map(row) },
    { title: "Chats", rows: found },
  ].filter(titled)
}
