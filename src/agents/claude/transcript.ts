import { z } from "zod"
import type { AgentEvent } from "../../agent/events.ts"
import type { HistoryCursor, HistoryPage } from "../../agent/sessions.ts"
import { log } from "../../log/log.ts"
import { parseJson } from "../../json.ts"
import { withoutHandoff } from "../../session/handoff.ts"
import { interruptRequest } from "./wire/outgoing.ts"
import type { SourceEvent } from "./connection/source.ts"
import { readLinesBackward } from "./reverse-lines.ts"
import { CHAIN_TYPES, commandPrompt, entryText, isCommandOutput } from "./session-list.ts"
import { translateLines } from "./translate.ts"

const PART_TURNS = 20

export type TranscriptCursor = { offset: number; wanted: string }
export type TranscriptPart = { events: AgentEvent[]; earlier: TranscriptCursor | null }

const Block = z.looseObject({ type: z.string(), text: z.string().optional() })

const Entry = z.looseObject({
  type: z.string(),
  subtype: z.string().optional(),
  uuid: z.string().optional(),
  parentUuid: z.string().nullable().optional(),
  logicalParentUuid: z.string().nullable().optional(),
  isSidechain: z.boolean().optional(),
  isMeta: z.boolean().optional(),
  isCompactSummary: z.boolean().optional(),
  isVisibleInTranscriptOnly: z.boolean().optional(),
  timestamp: z.string().optional(),
  message: z
    .looseObject({
      id: z.string().optional(),
      model: z.string().optional(),
      content: z.union([z.string(), z.array(Block)]).optional(),
    })
    .optional(),
  toolUseResult: z.unknown().optional(),
  compactMetadata: z.looseObject({ trigger: z.string().optional() }).optional(),
})

type Entry = z.infer<typeof Entry>

function parseEntry(line: string): Entry | null {
  const json = parseJson(line)
  const entry = json.ok ? Entry.safeParse(json.value) : null
  return entry?.success ? entry.data : null
}

function leafEntry(line: string): Entry | null {
  if (!line.includes('"uuid":"')) return null
  const entry = parseEntry(line)
  return entry?.uuid !== undefined && CHAIN_TYPES.has(entry.type) && !entry.isSidechain ? entry : null
}

function wantedEntry(line: string, wanted: string): Entry | null {
  if (!line.includes(`"uuid":"${wanted}"`)) return null
  const entry = parseEntry(line)
  return entry?.uuid === wanted ? entry : null
}

// What the prompt hangs from in the transcript: null for a conversation's first prompt, undefined when it is not there.
export async function promptParent(path: string, uuid: string): Promise<string | null | undefined> {
  const file = Bun.file(path)
  if (!(await file.exists())) return undefined
  // A message folded into a running turn has no user entry, only the attachment that queued it.
  let folded: string | null | undefined
  for (const line of (await file.text()).split("\n")) {
    const entry = wantedEntry(line, uuid)
    if (entry) return entry.parentUuid ?? null
    if (folded === undefined && line.includes(`"source_uuid":"${uuid}"`)) {
      const json = parseJson(line)
      const queued = json.ok ? QueuedCommand.safeParse(json.value).data : undefined
      if (queued?.attachment.source_uuid === uuid) folded = queued.parentUuid ?? null
    }
  }
  return folded
}

const QueuedCommand = z.looseObject({
  type: z.literal("attachment"),
  parentUuid: z.string().nullable().optional(),
  attachment: z.looseObject({ type: z.literal("queued_command"), source_uuid: z.string() }),
})

function isCompactBoundary(entry: Entry): boolean {
  return entry.type === "system" && entry.subtype === "compact_boundary"
}

// Where claude noted that the user interrupted the turn; it becomes the interrupt and result of a live turn once the
// part is read, since the turn's start is known only then.
const INTERRUPTED = JSON.stringify({ interrupted: true })
// claude's own reply to what a session left unanswered, written as the session is resumed.
const UNANSWERED = JSON.stringify({ unanswered: true })
const isUnanswered = (entry: Entry) =>
  entry.message?.model === "<synthetic>" && entryText(entry).trim() === "No response requested."
// claude starts a turn of its own after a background task's end.
const REQUESTING = JSON.stringify({ type: "system", subtype: "status", status: "requesting" })
const ENDS: Record<string, string> = { completed: "completed", failed: "failed", stopped: "stopped", killed: "stopped" }

// claude's note that a background task ended (its own turn's message, not the user's): it ends the task's call.
function notification(text: string, at: number): SourceEvent[] {
  const tag = (name: string) => new RegExp(`<${name}>([\\s\\S]*?)</${name}>`).exec(text)?.[1]?.trim()
  const status = ENDS[tag("status") ?? ""]
  const toolUseId = tag("tool-use-id")
  const taskId = tag("task-id") ?? toolUseId
  const ended =
    status && taskId
      ? [
          {
            type: "system",
            subtype: "task_notification",
            task_id: taskId,
            tool_use_id: toolUseId,
            status,
            summary: tag("summary") ?? "",
            ...(tag("status") === "killed" ? { stopped_by_user: true } : {}),
          },
        ]
      : []
  return [
    ...ended.map((message) => ({ dir: "in" as const, line: JSON.stringify(message), at })),
    { dir: "in", line: REQUESTING, at },
  ]
}

// The chat that moved here, where it went out in a block of its own ahead of a command. claude keeps the two in one entry,
// or puts the block in the entry with the command's own text.
function movedAhead(entry: Entry): { chat: Entry; rest: Entry } | null {
  const content = entry.message?.content
  if (entry.type !== "user" || typeof content !== "object") return null
  const end = 1 + content.findIndex(({ text }) => text !== undefined && text !== "" && withoutHandoff(text) === "")
  if (end === 0 || end === content.length) return null
  const [first, ...more] = content.slice(end)
  const rest = more.length === 0 && first?.text !== undefined ? first.text : content.slice(end)
  return {
    chat: { ...entry, uuid: undefined, isMeta: false, message: { ...entry.message, content: content.slice(0, end) } },
    rest: { ...entry, message: { ...entry.message, content: rest } },
  }
}

function toEvents(entry: Entry): SourceEvent[] {
  const at = entry.timestamp === undefined ? 0 : Date.parse(entry.timestamp)
  const event = (dir: "in" | "out", message: object): SourceEvent => ({ dir, line: JSON.stringify(message), at })

  if (entry.type === "assistant" && entry.message) {
    if (isUnanswered(entry)) return [{ dir: "in", line: UNANSWERED, at }]
    return [event("in", { type: "assistant", parent_tool_use_id: null, message: entry.message })]
  }
  if (isCompactBoundary(entry)) {
    const trigger = entry.compactMetadata?.trigger ?? "manual"
    return [event("in", { type: "system", subtype: "compact_boundary", compact_metadata: { trigger } })]
  }
  const content = entry.message?.content
  if (entry.type !== "user" || content === undefined || entry.isMeta || entry.isCompactSummary) return []
  if (typeof content !== "string" && content.some((block) => block.type === "tool_result")) {
    return [
      event("in", {
        type: "user",
        parent_tool_use_id: null,
        message: { role: "user", content },
        tool_use_result: entry.toolUseResult,
      }),
    ]
  }
  if (entry.isVisibleInTranscriptOnly) return []
  const text = typeof content === "string" ? content : (content.find((block) => block.type === "text")?.text ?? "")
  if (text.startsWith("<local-command-stdout>")) return []
  if (text.startsWith("<task-notification>")) return notification(text, at)
  if (text.startsWith("[Request interrupted by user")) return [{ dir: "in", line: INTERRUPTED, at }]
  const prompt = typeof content === "string" ? commandPrompt(content) : content
  return [
    event("out", {
      type: "user",
      parent_tool_use_id: null,
      uuid: entry.uuid,
      isReplay: true,
      message: { role: "user", content: prompt },
    }),
  ]
}

// An interrupted turn ends as a live one does: the interrupt goes out and its result comes back, after as long as
// the turn ran.
function interrupts(events: SourceEvent[]): SourceEvent[] {
  let started = 0
  return events.flatMap((event): SourceEvent[] => {
    if (event.line !== INTERRUPTED) {
      if (event.dir === "out" || event.line === REQUESTING) started = event.at
      return [event]
    }
    const result = {
      type: "result",
      subtype: "error_during_execution",
      is_error: true,
      total_cost_usd: 0,
      duration_ms: started > 0 ? Math.max(0, event.at - started) : 0,
      usage: { input_tokens: 0, output_tokens: 0 },
    }
    return [
      { dir: "out", line: interruptRequest("history"), at: event.at },
      { dir: "in", line: JSON.stringify(result), at: event.at },
    ]
  })
}

const CUT_OFF = JSON.stringify({
  type: "assistant",
  parent_tool_use_id: null,
  local_command_outcome: { kind: "failed" },
  message: {
    id: "cut-off",
    model: "<synthetic>",
    role: "assistant",
    content: [{ type: "text", text: "This turn was cut off before it ended." }],
  },
})

// Whether a turn still had something to do after this line: a message without a reply, a call or its result. A command
// may end without one.
function leavesOpen(event: SourceEvent | undefined): boolean {
  if (!event || event.line === INTERRUPTED || event.line === REQUESTING) return false
  const entry = parseEntry(event.line)
  const content = entry?.message?.content
  if (event.dir === "out") return entry !== null && !entryText(entry).startsWith("/")
  if (entry?.type === "user") return true
  if (entry?.type !== "assistant" || typeof content === "string") return false
  return !content?.some(({ type }) => type === "text") || content.some(({ type }) => type === "tool_use")
}

// A turn the session ended in, as when its window closed, says so. `last`: the conversation ends with these events.
function cutOffs(events: SourceEvent[], last: boolean): SourceEvent[] {
  const out: SourceEvent[] = []
  const say = () => {
    const before = out.at(-1)
    if (before && leavesOpen(before)) out.push({ dir: "in", line: CUT_OFF, at: before.at })
  }
  for (const event of events) {
    if (event.line === UNANSWERED) say()
    else out.push(event)
  }
  if (last) say()
  return out
}

// claude leaves the tool-use-id out of a later note on the same task; an earlier one names the call. A note whose
// call stays unknown is dropped.
const Note = z.looseObject({
  subtype: z.literal("task_notification"),
  task_id: z.string(),
  tool_use_id: z.string().optional(),
})

function namedNotes(events: SourceEvent[]): SourceEvent[] {
  const calls = new Map<string, string>()
  return events.flatMap((event): SourceEvent[] => {
    if (event.dir !== "in" || !event.line.includes('"subtype":"task_notification"')) return [event]
    const json = parseJson(event.line)
    const note = json.ok ? Note.safeParse(json.value).data : undefined
    if (!note) return [event]
    const toolUseId = note.tool_use_id ?? calls.get(note.task_id)
    if (toolUseId === undefined) return []
    calls.set(note.task_id, toolUseId)
    return [{ ...event, line: JSON.stringify({ ...note, tool_use_id: toolUseId }) }]
  })
}

// The passes need the part in order, oldest first. Each part is read with a translator of its own.
const inOrder = (events: SourceEvent[], last: boolean) =>
  translateLines(interrupts(cutOffs(namedNotes(events.toReversed()), last)))

function isCompactCommand(event: SourceEvent | undefined): boolean {
  return event?.dir === "out" && event.line.includes('"content":"/compact')
}

const isToolResult = (entry: Entry) =>
  entry.type === "user" &&
  typeof entry.message?.content === "object" &&
  entry.message.content.some((block) => block.type === "tool_result")

const keep = (entries: Map<string, Entry[]>, key: string, entry: Entry) =>
  entries.set(key, [...(entries.get(key) ?? []), entry])

export async function readTranscript(path: string, cursor?: TranscriptCursor): Promise<TranscriptPart> {
  const events: SourceEvent[] = []
  const last = cursor === undefined
  // Each part of an answer is an entry of its own, and a call's result is a child of the call. With calls made in
  // parallel the next step hangs from the result that came last, so the chain misses the other results, and the calls
  // after the one it leads to. They wait here until the walk reaches their call or their message, newest first.
  const sideResults = new Map<string, Entry[]>()
  const sideParts = new Map<string, Entry[]>()
  // Where they go in `events`: next to the result the chain did pass.
  let resultsAt: number | null = null
  let wanted = cursor?.wanted ?? null
  let prompts = 0
  // The entry walked before this one was the output of a command claude ran itself.
  let afterOutput = false
  // The chat that moved here comes before all that was said here.
  const moved: SourceEvent[] = []
  const read = () => inOrder([...events, ...moved], last)
  for await (const { line, offset } of readLinesBackward(path, cursor?.offset ?? Bun.file(path).size)) {
    const found = wanted === null ? leafEntry(line) : wantedEntry(line, wanted)
    const ahead = found && movedAhead(found)
    if (ahead) moved.push(...toEvents(ahead.chat))
    const entry = ahead?.rest ?? found
    if (entry === null) {
      if (wanted === null || !(line.includes('"tool_result"') || line.includes('"type":"assistant"'))) continue
      const side = parseEntry(line)
      if (!side || side.isSidechain) continue
      if (side.parentUuid && isToolResult(side)) keep(sideResults, side.parentUuid, side)
      else if (side.type === "assistant" && side.message?.id) keep(sideParts, side.message.id, side)
      continue
    }
    const message = entry.type === "assistant" ? (entry.message?.id ?? "") : ""
    const parts = sideParts.get(message) ?? []
    sideParts.delete(message)
    const results = [...parts, entry].flatMap(({ uuid }) => sideResults.get(uuid ?? "") ?? []).flatMap(toEvents)
    events.splice(resultsAt ?? events.length, 0, ...results)
    if (resultsAt !== null) resultsAt += results.length
    events.push(...parts.flatMap(toEvents))
    const mapped = toEvents(entry)
    // Such a command is no message of the user's (a set_model after a turn writes one too), and its output is
    // dropped already, so the history drops both; /compact keeps its row before the divider.
    const dropped = afterOutput && entryText(entry).includes("<command-name>") && !isCompactCommand(mapped[0])
    const taken = dropped ? [] : mapped
    afterOutput = isCommandOutput(entry)
    // The file writes the boundary before the `/compact` prompt that caused it; the divider belongs after it.
    if (taken.length > 0 && isCompactBoundary(entry) && isCompactCommand(events.at(-1))) {
      events.splice(-1, 0, ...taken)
    } else events.push(...taken.toReversed())
    if (isToolResult(entry)) resultsAt = events.length
    else if (taken.some((event) => event.dir === "out")) resultsAt = null
    wanted = (isCompactBoundary(entry) ? entry.logicalParentUuid : entry.parentUuid) ?? null
    if (wanted === null) return { events: read(), earlier: null }
    const prompt = taken.find((event) => event.dir === "out")
    if (prompt && ++prompts >= PART_TURNS && !isCompactCommand(prompt)) {
      return { events: read(), earlier: { offset, wanted } }
    }
  }
  log.warn("transcript chain is broken", { path, wanted })
  return { events: read(), earlier: null }
}

const Cursor = z.object({ offset: z.number(), wanted: z.string() })

// AgentKind.history over the transcript: the cursor is the walk's place, written out.
export async function historyPage(path: string, cursor: HistoryCursor | null): Promise<HistoryPage> {
  let from: TranscriptCursor | undefined
  if (cursor !== null) {
    const json = parseJson(cursor)
    const read = json.ok ? Cursor.safeParse(json.value) : null
    if (!read?.success) throw new Error("not a transcript cursor")
    from = read.data
  }
  const part = await readTranscript(path, from)
  return { events: part.events, earlier: part.earlier && JSON.stringify(part.earlier) }
}
