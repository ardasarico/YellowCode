// Who changed a file during a turn. A snapshot only says that it changed, so the agent's calls and the file's own times
// have to tell its work from an edit by hand or by another window.
import type { FileChange, Hunk } from "../agent/tools.ts"

export type Span = { from: number; to: number }
// What a file holds, as a key of its content: null when there is no file, undefined when that is not known.
export type Held = string | null | undefined
// A call that wrote the file, or several with no time for an edit in between: what the first found there, and what the
// last left, as the agent says and as read right after. `changedAt` is when the file was last written before the call,
// where that was seen. `odd`: what was read right after is not what the call says it left, and when that was written.
// `loose`: the agent may write the file again without saying so, see FileChange.
export type FileCall = Span & { found: Held; left: readonly Held[]; changedAt?: number; odd?: number; loose?: boolean }

// How far off the times of a call may be: they are taken when its events arrive. Calls on one file this close count as
// one, as the second may have run before what the first left was read.
export const SLACK_MS = 1000
// How much later than its start a hook may be told of.
const HOOK_LATE_MS = 50

// Agents report some texts without the byte order mark, with other line ends or without the last one.
const unified = (text: string) => text.replace(/^\uFEFF/, "").replaceAll("\r\n", "\n")
const plain = (text: string) => unified(text).replace(/\n$/, "")

export const textKey = (text: string): string => Bun.hash(plain(text)).toString(36)

const RAW = "raw:"
export const decoded = (bytes: Uint8Array): string | null => {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes)
  } catch {
    return null
  }
}
// Bytes that are no UTF-8 have a key of their own, which no text an agent reports compares with.
export function bytesKey(bytes: Uint8Array): string {
  const text = decoded(bytes)
  return text === null ? `${RAW}${Bun.hash(bytes).toString(36)}` : textKey(text)
}

const known = (held: readonly Held[]) => held.filter((key) => key !== undefined)
const isRaw = (key: string) => key.startsWith(RAW)
const comparable = (a: string | null, b: string | null) => a === null || b === null || isRaw(a) === isRaw(b)

// The file is known to hold something else than any of these.
const differs = (found: Held, left: ReadonlySet<string | null>) =>
  found !== undefined && !left.has(found) && [...left].some((key) => comparable(key, found))

const near = (span: Span, from: number, to = from) => span.from - SLACK_MS <= to && span.to + SLACK_MS >= from

export type Changed = {
  // The calls that wrote the file, in order.
  calls: readonly FileCall[]
  // When anything ran that may have written it without saying so.
  commands: readonly Span[]
  // When the agent's hooks ran, such as a formatter after its edits.
  hooks: readonly Span[]
  // The turn's start, and what the file held then.
  start: number
  before: Held
  // What the file holds at the turn's end, and when that was written: null when it is gone.
  after: Held
  at: number | null
  // By its size and times, nothing has written the file since the last call.
  still?: boolean
}

// "yours": something other than the agent changed the file. "unsure": a command ran at that time, so it may have been
// either. Null: the agent's own work.
export function otherHand(file: Changed): "yours" | "unsure" | null {
  const { calls, commands, hooks, after, at } = file
  const ran = [...commands, ...hooks]
  // Who wrote what no call accounts for, some time from `from` to `to`; `point` is when, where that is known. A hook is
  // told of as it starts and after it ended, so what was written outside that is not its work for certain.
  const writer = (from: number, to: number, point?: number) => {
    if (point !== undefined && hooks.some((hook) => hook.from - HOOK_LATE_MS <= point && point <= hook.to + 1))
      return null
    const maybe = ran.some((span) => near(span, from, to)) || calls.some((call) => call.loose && near(call, from, to))
    return maybe ? "unsure" : "yours"
  }
  if (calls.length === 0) {
    if (at === null) return ran.length > 0 ? null : "yours"
    return ran.some((span) => near(span, at)) ? "unsure" : "yours"
  }

  let unsure = false
  // All the file has held by the agent's work. What a call finds there again is nobody else's.
  const ours = new Set(known([file.before]))
  let since = file.start
  for (const call of calls) {
    const { changedAt, odd } = call
    const earlier = differs(call.found, ours) ? writer(changedAt ?? since, changedAt ?? call.from, changedAt) : null
    const meanwhile = odd === undefined ? null : writer(call.from, call.to, odd)
    if (earlier === "yours" || meanwhile === "yours") return "yours"
    unsure ||= earlier !== null || meanwhile !== null
    for (const key of known([call.found, ...call.left])) ours.add(key)
    since = call.to
  }
  const settled = unsure ? "unsure" : null
  if (at === null) return ours.has(null) || ran.length > 0 ? settled : "yours"
  const left = known(calls.at(-1)?.left ?? [])
  if (after === undefined || left.length === 0) {
    // What it holds cannot be compared.
    if (file.still) return settled
    const last = writer(at, at, at)
    return last === "yours" && calls.some((call) => near(call, at)) ? "unsure" : (last ?? settled)
  }
  return differs(after, ours) ? (writer(at, at, at) ?? settled) : settled
}

export type Work = Pick<FileChange, "change" | "patch" | "edits">

// The text the file held before the work, from the one it left: null when the work made the file, undefined when that
// cannot be told.
export function undoWork(text: string, work: readonly Work[]): string | null | undefined {
  let result: string | null | undefined = unified(text)
  for (const one of work.toReversed()) {
    if (typeof result !== "string") return undefined
    if (one.change === "create") result = null
    else if (one.patch && one.patch.length > 0) result = undoPatch(result, one.patch)
    else if (one.edits && one.edits.length > 0) result = undoEdits(result, one.edits)
    else return undefined
  }
  return result
}

function undoPatch(text: string, patch: readonly Hunk[]): string | undefined {
  const lines = plain(text).split("\n")
  // From the last hunk up, so the places of the others stay.
  for (const hunk of patch.toSorted((a, b) => b.newStart - a.newStart)) {
    const side = (sign: string) =>
      hunk.lines.flatMap((line) => (line.startsWith(" ") || line.startsWith(sign) ? [line.slice(1)] : []))
    const now = side("+").map((line) => line.replace(/\r$/, ""))
    const at = now.length === 0 ? hunk.newStart : hunk.newStart - 1
    if (at < 0 || now.some((line, index) => (lines[at + index] ?? "") !== line)) return undefined
    lines.splice(at, now.length, ...side("-").map((line) => line.replace(/\r$/, "")))
  }
  // Its own last line end, so that a blank line at the end of the file is not taken for it.
  return lines.join("\n") + (text.endsWith("\n") ? "\n" : "")
}

function undoEdits(text: string, edits: NonNullable<FileChange["edits"]>): string | undefined {
  let result = text
  for (const { from, to, all } of edits.toReversed()) {
    const parts = to === "" || all ? [] : result.split(to.replaceAll("\r\n", "\n"))
    // Only a text that is there once tells where the edit was.
    if (parts.length !== 2) return undefined
    result = parts.join(from.replaceAll("\r\n", "\n"))
  }
  return result
}

const bareLine = (line: string) =>
  line
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .trim()
const bareLines = (text: string) => plain(text).split("\n").map(bareLine)

// The same text but for the spaces around its lines: Claude Code's patches have spaces for tabs.
export const alike = (a: string, b: string) => bareLines(a).join("\n") === bareLines(b).join("\n")

// False when the text is not what the change left there. `anywhere`: the line numbers of its patch may be off.
export function fits(text: string, { patch, edits }: Work, anywhere = false): boolean {
  const lines = bareLines(text)
  const has = (part: readonly string[], at: number) => part.every((line, index) => (lines[at + index] ?? "") === line)
  const somewhere = (part: readonly string[]) => part.length === 0 || lines.some((_, at) => has(part, at))
  if (patch && patch.length > 0)
    return patch.every((hunk) => {
      const now = hunk.lines.flatMap((line) => (/^[ +]/.test(line) ? [bareLine(line.slice(1))] : []))
      return now.length === 0 || has(now, hunk.newStart - 1) || (anywhere && somewhere(now))
    })
  // A later replacement may have changed an earlier one's text.
  const last = edits?.at(-1)?.to
  return last === undefined || lines.join("\n").includes(bareLines(last).join("\n"))
}
