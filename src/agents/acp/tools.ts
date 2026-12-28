// The agents' tool calls as neutral ones: the kind, the row's name and summary, and what a finished call wrote, ran or
// found. ACP names a kind and a title; what else there is stands in the call's own input and output.
import { isAbsolute, join } from "node:path"
import type { AgentEvent } from "../../agent/events.ts"
import type { ToolId } from "../../agent/ids.ts"
import type { FileChange, Hunk, Image, SubagentCall, ToolKind } from "../../agent/tools.ts"
import { OWN_ASK_SERVER } from "../../own-tools/names.ts"
import { oneLine } from "../../text.ts"
import { diffText, hunksOf, wholeFile } from "../shared/hunks.ts"
import type { SaidEdit } from "./edits.ts"
import type { Profile } from "./profile.ts"
import { at, listAt, metaOf, numberAt, stringAt, type ToolContent, type ToolUpdate } from "./wire.ts"
import { isRecord } from "../../json.ts"
import { ownAskQuestions } from "../../own-tools/ask-input.ts"
import { shortLine, lineCount } from "../shared/calls.ts"

// The ask's name, on its row too.
export const ASK = "ask"

type Ended = Extract<AgentEvent, { type: "tool.end" }>

// What is known of a call so far; each update adds to it.
export type Call = {
  id: ToolId
  // The tool's own name, where the agent sends one.
  tool?: string
  title: string
  // The title of the ask about it.
  asked?: string
  kind: string
  content: ToolContent[]
  paths: string[]
  input: unknown
  output: unknown
  meta: Record<string, unknown>
  // What it changes, read off its input, for an agent that shows no diff.
  change?: FileDiff
}

// What an agent's profile knows better than the ACP kind says.
export type Named = {
  name?: string
  kind?: ToolKind
  mcp?: { server: string; tool: string }
  agent?: SubagentCall
  // Our own ask.
  own?: true
  // The server is read from a text the model can write, such as a title.
  guessed?: true
}

export type Facts = {
  name: string
  kind: ToolKind
  title: string
  mcp: { server: string; tool: string } | null
  agent: SubagentCall | null
  summary: string
  detail: string | null
  command: string | null
  // Our own ask. Another server's tool can have its name.
  own: boolean
  guessed: boolean
}

const KINDS: Record<string, ToolKind> = {
  read: "read",
  edit: "edit",
  delete: "delete",
  move: "move",
  search: "search",
  execute: "shell",
  think: "think",
  fetch: "fetch",
  switch_mode: "mode",
}

export const newCall = (update: ToolUpdate, id: ToolId): Call =>
  merged({ id, title: "", kind: "other", content: [], paths: [], input: null, output: null, meta: {} }, update)

// An ask or a later update can name fewer fields of the input than the first did.
const inputOf = (before: unknown, now: unknown) =>
  isRecord(before) && isRecord(now) ? { ...before, ...now } : (now ?? before)

export const merged = (call: Call, update: ToolUpdate): Call => ({
  ...call,
  ...(update.name ? { tool: update.name } : {}),
  title: update.title || call.title,
  kind: update.kind ?? call.kind,
  content: update.content ?? call.content,
  paths: update.locations && update.locations.length > 0 ? update.locations.map(({ path }) => path) : call.paths,
  input: inputOf(call.input, update.rawInput),
  output: update.rawOutput ?? update.command_result ?? call.output,
  meta: { ...call.meta, ...metaOf(update) },
})

// A recording's paths start with its `<root>` placeholder, which is not absolute, so a path already in the folder
// stays as it is.
export const absolute = (path: string, cwd: string) =>
  isAbsolute(path) || path === cwd || path.startsWith(`${cwd}/`) ? path : join(cwd, path)

const relative = (path: string, cwd: string) => (path.startsWith(`${cwd}/`) ? path.slice(cwd.length + 1) : path)

const PATHS = ["target_file", "file_path", "fileName", "path", "paths", "target_directory"]

// The files a patch names, as Copilot's model writes it. Here as in a diff only `\n` ends a line: a written line can
// hold any other line break, and after it what looks like a header.
const patched = (patch: string) =>
  patch.split("\n").flatMap((line) => {
    const [, change, path] = /^\*\*\* (Add|Update|Delete) File: (.+?)\r?$/s.exec(line) ?? []
    return change !== undefined && path !== undefined ? [{ change, path }] : []
  })

const firstOf = (input: unknown, keys: string[]): string | null => {
  for (const key of keys) {
    const found = stringAt(input, key)
    if (found) return found
  }
  return null
}

// The files an edit names, before it ran.
export function pathsOf(call: Call): string[] {
  const diffs = call.content.flatMap((part) => (part.type === "diff" ? [part.path] : []))
  if (diffs.length > 0) return diffs
  if (typeof call.input === "string") return patched(call.input).map(({ path }) => path)
  const asked = askedFiles(call)
  if (asked.length > 0) return asked.flatMap(({ path, movedTo }) => (movedTo === null ? [path] : [path, movedTo]))
  const named = firstOf(call.input, PATHS)
  return named ? [named] : call.paths
}

// Rows that show the call's own name in place of what it does.
const OWN_NAME = new Set<ToolKind>(["other", "mcp", "agent", "question", "plan", "todo", "think"])

function summaryOf(call: Call, kind: ToolKind, command: string | null, cwd: string): string {
  if (command !== null) return command
  if (OWN_NAME.has(kind)) {
    // The title is on the row already, where the call has no name of its own.
    const said = stringAt(call.input, "description") ?? ""
    return kind !== "agent" && said === call.title ? "" : said
  }
  const paths = pathsOf(call).map((path) => relative(path, cwd))
  const sought = firstOf(call.input, ["pattern", "glob_pattern", "query", "search_term", "url"])
  if (sought !== null) return kind === "search" && paths[0] ? `${sought} in ${paths[0]}` : sought
  return paths.length > 0 ? paths.join(", ") : call.title
}

// An edit that only makes new files writes them.
function onlyAdds(call: Call): boolean {
  const changes =
    typeof call.input === "string"
      ? patched(call.input).map(({ change }) => change === "Add")
      : askedFiles(call).map(({ change }) => change === "create")
  return changes.length > 0 && changes.every(Boolean)
}

export function factsOf(call: Call, cwd: string, named: Named): Facts {
  const command = stringAt(call.input, "command")
  const listed = call.kind === "read" && stringAt(call.input, "pattern") !== null
  const kind =
    named.kind ?? (listed ? "search" : call.kind === "edit" && onlyAdds(call) ? "write" : (KINDS[call.kind] ?? "other"))
  // A title is a tool's name on some calls and says what the call does on others.
  const title = oneLine(call.title) || kind
  const isName = /^\w[\w-]*$/.test(title)
  const name = named.name ?? (isName ? title : kind)
  const { mcp = null, agent = null } = named
  return {
    name,
    kind,
    title:
      mcp?.tool ?? (OWN_NAME.has(kind) ? (named.name ?? (isName ? title : kind === "other" ? "tool" : kind)) : kind),
    mcp,
    agent,
    summary: shortLine(
      kind === "other" && named.name === undefined && !isName
        ? title
        : summaryOf(call, kind, kind === "shell" ? command : null, cwd),
    ),
    detail: stringAt(call.input, "description"),
    command: kind === "shell" ? command : null,
    own: named.own === true,
    guessed: named.guessed === true,
  }
}

// What the profile makes of a call; our own ask is a question, not a server's tool. `mcp`: what the agent told apart.
export function namedBy(
  profile: Pick<Profile, "tool">,
  servers: readonly string[],
  call: Call,
  mcp?: { server: string; tool: string },
): Named {
  const named: Named = mcp ? { name: `${mcp.server}-${mcp.tool}`, kind: "mcp", mcp } : profile.tool(call, servers)
  return named.mcp?.server === OWN_ASK_SERVER && named.mcp.tool === ASK
    ? { name: ASK, kind: "question", own: true, ...(named.guessed ? { guessed: true } : {}) }
    : named
}

// What a server's tool was given; Grok wraps it.
export const givenTo = (input: unknown) => at(input, "tool_input") ?? input

export const started = (
  facts: Facts,
  id: ToolId,
  parent: ToolId | null,
): Omit<Extract<AgentEvent, { type: "tool.start" }>, "at"> => ({
  type: "tool.start",
  id,
  parent,
  name: facts.name,
  kind: facts.kind,
  title: facts.title,
  mcp: facts.mcp,
  quiet: false,
})

export const called = (
  facts: Facts,
  { id, input }: Call,
): Omit<Extract<AgentEvent, { type: "tool.called" }>, "at"> => ({
  type: "tool.called",
  id,
  kind: facts.kind,
  name: facts.name,
  title: facts.title,
  mcp: facts.mcp,
  input: facts.mcp || facts.own ? givenTo(input) : input,
  summary: facts.summary,
  detail: facts.detail,
  command: facts.command,
  background: false,
  questions: facts.own ? ownAskQuestions(givenTo(input)) : null,
  agent: facts.agent,
  message: null,
  todos: null,
})

// Copilot puts the exit code under the output it gives its model.
const SHELL_END = /\n?<shellId: \S+ completed with exit code -?\d+>\s*$/

// What Grok tells its model of a subagent, after the subagent's own words.
const SUBAGENT_END = /\n*<subagent_meta>[\s\S]*$/

const OUTPUTS = [
  ["content"],
  ["output_for_prompt"],
  ["message"],
  ["output", "OkayOutput"],
  ["output", "Error"],
  ["Content", "content"],
]

export function textOf(call: Pick<Call, "content" | "output">): string {
  const shown = call.content.flatMap((part) =>
    part.type === "content" && typeof part.content.text === "string" ? [part.content.text] : [],
  )
  const text = shown.length > 0 ? shown.join("\n") : OUTPUTS.map((keys) => stringAt(call.output, ...keys)).find(Boolean)
  return Bun.stripANSI(text ?? "")
    .replace(SHELL_END, "")
    .replace(SUBAGENT_END, "")
}

const imagesOf = (call: Call): Image[] =>
  call.content
    .flatMap((part) =>
      part.type === "content" && part.content.type === "image" && part.content.data ? [part.content] : [],
    )
    .map((image, index) => ({
      name: `Image ${index + 1}`,
      mediaType: image.mimeType ?? "image/png",
      data: image.data ?? null,
      path: null,
    }))

function exitCodeOf(output: unknown): number | null {
  const shell = listAt(output, "contents").find((part) => stringAt(part, "type") === "shell_exit")
  return numberAt(shell, "exitCode") ?? numberAt(output, "exit_code")
}

// `said`: the hunks show what was asked for, but not where in the file it went.
const SIGTERM = 15
// fx ends a command it was told to stop with that signal, as it does one that ran out of time.
export const wasStopped = ({ output }: Call): boolean =>
  numberAt(output, "signal") === SIGTERM && at(output, "timed_out") !== true

export type FileDiff = Pick<FileChange, "path" | "change" | "movedTo"> & { hunks: Hunk[]; said?: SaidEdit }

const NOTHING = "/dev/null"

const FILE = "diff --git "

// What cannot be read shows as it came.
const unread = (text: string, path: string): FileDiff => ({
  path,
  change: "update",
  movedTo: null,
  hunks: wholeFile(text.trim(), "+"),
})

// A unified diff over one or more files, with the paths as Copilot writes them: `a` or `b` and the absolute path.
// `named`: the file the call itself names. The model can put a line break in it, and then the diff's headers say what
// it likes.
function patchFiles(patch: string, named: string | null): FileDiff[] {
  if (patch.trim() === "") return []
  if (named?.includes("\n")) return [unread(patch, named)]
  const [, ...parts] = `\n${patch}`.split(`\n${FILE}`)
  return parts.map((part): FileDiff => {
    const lines = part.split("\n")
    const start = lines.findIndex((line) => line.startsWith("@@ "))
    const head = start === -1 ? lines : lines.slice(0, start)
    const side = (sign: string) => head.find((line) => line.startsWith(sign))?.slice(sign.length)
    const from = side("--- ")?.replace(/^a/, "")
    const to = side("+++ ")?.replace(/^b/, "")
    if (!from || !to) return unread(FILE + part, named ?? lines[0] ?? "")
    const hunks = hunksOf(part)
    if (from === NOTHING) return { path: to, change: "create", movedTo: null, hunks }
    if (to === NOTHING) return { path: from, change: "delete", movedTo: null, hunks }
    if (from !== to) return { path: from, change: "move", movedTo: to, hunks }
    return { path: to, change: "update", movedTo: null, hunks }
  })
}

const namedIn = ({ input }: Call) => stringAt(input, "fileName") ?? stringAt(input, "path")

// What an ask's own diff changes.
function askedFiles(call: Call): FileDiff[] {
  const patch = stringAt(call.input, "diff") ?? ""
  const named = namedIn(call)
  const files = patchFiles(patch, named)
  return files.length === 0 && named !== null && patch.trim() !== "" ? [unread(patch, named)] : files
}

// Grok gives the replaced piece, its line and what stands before it on that line, not the whole file.
function pieceHunks(part: Extract<ToolContent, { type: "diff" }>): Hunk[] {
  const [detail] = listAt(part, "_meta", "details")
  const lead = stringAt(detail, "line_prefix") ?? ""
  const line = numberAt(detail, "old_line") ?? numberAt(part, "_meta", "old_line") ?? 1
  return diffText(lead + (part.oldText ?? ""), lead + part.newText).map(({ oldStart, newStart, ...hunk }) =>
    Object.assign(hunk, { oldStart: oldStart + line - 1, newStart: newStart + line - 1 }),
  )
}

// What the call changes, as far as it says: from the unified diff of its end or its ask, else from the old and new text.
export function diffsOf(call: Call, cwd: string): FileDiff[] {
  const patch = stringAt(call.output, "detailedContent")
  const files = patch === null ? askedFiles(call) : patchFiles(patch, namedIn(call))
  if (files.length > 0) return files
  if (call.change) return [call.change]
  return call.content.flatMap((part) => {
    if (part.type !== "diff") return []
    const created = part.oldText === null || part.oldText === undefined
    return [
      {
        path: absolute(part.path, cwd),
        hunks: created ? wholeFile(part.newText, "+") : pieceHunks(part),
        change: created ? ("create" as const) : ("update" as const),
        movedTo: null,
      },
    ]
  })
}

const WRITES = new Set<ToolKind>(["edit", "write", "delete", "move"])

// Copilot writes each file of a patch as soon as it may, so one it could not finish has changed the files before that.
// The error text after that quotes the model's own lines.
const APPLIED =
  /^Patch partially applied before failure\.\n\nApplied successfully before the failure:\n(.+?)(?:\n\n|$)/s
const VERBS: Record<string, FileDiff["change"]> = { Added: "create", Modified: "update", Deleted: "delete" }

function appliedOf(output: unknown, allowed: readonly FileDiff[]): FileDiff[] {
  const lines = APPLIED.exec(stringAt(output, "message") ?? "")?.[1] ?? ""
  return lines.split("\n").flatMap((line) => {
    const [, verb = "", count, paths] = /^(\w+) (\d+) file\(s\): (.+)$/s.exec(line) ?? []
    if (paths === undefined) return []
    return (count === "1" ? [paths] : paths.split(/, (?=\/)/)).map(
      (path) =>
        allowed.find((file) => (file.movedTo ?? file.path) === path) ?? {
          path,
          change: VERBS[verb] ?? "update",
          movedTo: null,
          hunks: [],
        },
    )
  })
}

// The files a call has written. One that was stopped does not say, so what it was allowed to write counts.
const writtenOf = (call: Call, status: "done" | "error" | "stopped", allowed: readonly FileDiff[], cwd: string) =>
  status === "done" ? diffsOf(call, cwd) : status === "error" ? appliedOf(call.output, allowed) : allowed

// `created`: the new ones among them.
export const changesOf = (diffs: readonly FileDiff[], created: ReadonlySet<string>): FileChange[] =>
  diffs.map(({ path, hunks, change, movedTo, said }) => ({
    path,
    change: change === "update" && created.has(path) ? "create" : change,
    movedTo,
    patch: said ? null : hunks,
    after: said && "content" in said ? said.content : null,
    ...(said && "from" in said ? { edits: [{ from: said.from, to: said.to, all: false }] } : {}),
    loose: true,
  }))

// `created`: the files an ask or an update before the end said are new, which the end itself may not say. `allowed`:
// what the user said yes to, one ask after the other.
export function endOf(
  call: Call,
  facts: Facts,
  status: "done" | "error" | "stopped",
  cwd: string,
  { created, allowed }: { created: ReadonlySet<string>; allowed: readonly FileDiff[] },
  outcome: Ended["outcome"],
  result = textOf(call),
): Omit<Ended, "at"> {
  const exitCode = facts.kind === "shell" && status !== "stopped" ? exitCodeOf(call.output) : null
  const diffs = WRITES.has(facts.kind) ? writtenOf(call, status, allowed, cwd) : []
  const files = changesOf(diffs, created)
  return {
    type: "tool.end",
    id: call.id,
    status: status === "done" && exitCode !== null && exitCode !== 0 ? "error" : status,
    result,
    images: imagesOf(call),
    patch: diffs.length > 0 ? diffs.flatMap(({ hunks }) => hunks) : null,
    created: files.length > 0 && files.every(({ change }) => change === "create"),
    content: null,
    unchanged: false,
    exitCode,
    count: facts.kind === "read" && status === "done" ? { n: lineCount(result), noun: "line" } : null,
    // Copilot marks a call the user rejected, also in a session read back.
    outcome:
      outcome ??
      (stringAt(call.output, "code") === "rejected" ? { status: "denied", said: "", why: "declined", note: "" } : null),
    background: false,
    task: null,
    files,
  }
}
