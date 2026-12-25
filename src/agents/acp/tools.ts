// The agents' tool calls as neutral ones: the kind, the row's name and summary, and what a finished call wrote, ran or
// found. ACP names a kind and a title; what else there is stands in the call's own input and output.
import { isAbsolute, join } from "node:path"
import type { AgentEvent } from "../../agent/events.ts"
import type { ToolId } from "../../agent/ids.ts"
import type { FileChange, Hunk, Image, SubagentCall, ToolKind } from "../../agent/tools.ts"
import {
  OWN_AGENTS_SERVER,
  OWN_ASK,
  OWN_ASK_SERVER,
  OWN_MEMORY_SERVER,
  OWN_SESSIONS_SERVER,
} from "../claude/wire/messages.ts"
import { SUMMARY_LENGTH } from "../../session/tool-summary.ts"
import { oneLine } from "../../text.ts"
import { questionsOf } from "../claude/ask-input.ts"
import { diffText, hunksOf, wholeFile } from "../shared/hunks.ts"
import type { Profile } from "./profile.ts"
import { at, listAt, metaOf, numberAt, stringAt, type ToolContent, type ToolUpdate } from "./wire.ts"
import { isRecord } from "../../json.ts"

// YellowCode's own servers, whose tools never ask: the ask is a question itself, and the others tell the chat what
// they did. The mods' ask, as any server's do.
export const OWN_SERVERS = [OWN_ASK_SERVER, OWN_SESSIONS_SERVER, OWN_AGENTS_SERVER, OWN_MEMORY_SERVER]
// The ask's name, on its row too.
export const ASK = "ask"

type Ended = Extract<AgentEvent, { type: "tool.end" }>

// What is known of a call so far; each update adds to it.
export type Call = {
  id: ToolId
  title: string
  // The title of the ask about it.
  asked?: string
  kind: string
  content: ToolContent[]
  paths: string[]
  input: unknown
  output: unknown
  meta: Record<string, unknown>
}

// What an agent's profile knows better than the ACP kind says.
export type Named = {
  name?: string
  kind?: ToolKind
  mcp?: { server: string; tool: string }
  agent?: SubagentCall
  // Our own ask.
  own?: true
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
  title: update.title || call.title,
  kind: update.kind ?? call.kind,
  content: update.content ?? call.content,
  paths: update.locations && update.locations.length > 0 ? update.locations.map(({ path }) => path) : call.paths,
  input: inputOf(call.input, update.rawInput),
  output: update.rawOutput ?? call.output,
  meta: { ...call.meta, ...metaOf(update) },
})

// A recording's paths start with its `<root>` placeholder, which is not absolute, so a path already in the folder
// stays as it is.
export const absolute = (path: string, cwd: string) =>
  isAbsolute(path) || path === cwd || path.startsWith(`${cwd}/`) ? path : join(cwd, path)

const relative = (path: string, cwd: string) => (path.startsWith(`${cwd}/`) ? path.slice(cwd.length + 1) : path)

const PATHS = ["target_file", "file_path", "fileName", "path", "paths", "target_directory"]
const PATCHED = /^\*\*\* (Add|Update|Delete) File: (.+)$/gm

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
  if (typeof call.input === "string") return [...call.input.matchAll(PATCHED)].flatMap((match) => match[2] ?? [])
  const named = firstOf(call.input, PATHS)
  return named ? [named] : call.paths
}

// Rows that show the call's own name in place of what it does.
const OWN_NAME = new Set<ToolKind>(["other", "mcp", "agent", "question", "plan", "todo", "think"])

const short = (text: string) => {
  const line = oneLine(text.split("\n")[0])
  return line.length <= SUMMARY_LENGTH ? line : `${line.slice(0, SUMMARY_LENGTH - 1)}…`
}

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
function onlyAdds({ input }: Call): boolean {
  const patch = stringAt(input, "diff")
  const changes =
    typeof input === "string"
      ? [...input.matchAll(PATCHED)].map((match) => match[1] === "Add")
      : patch === null
        ? []
        : patchFiles(patch).map((file) => file.change === "create")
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
    summary: short(
      kind === "other" && named.name === undefined && !isName
        ? title
        : summaryOf(call, kind, kind === "shell" ? command : null, cwd),
    ),
    detail: stringAt(call.input, "description"),
    command: kind === "shell" ? command : null,
    own: named.own === true,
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
    ? { name: ASK, kind: "question", own: true }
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
  questions: facts.own ? questionsOf(OWN_ASK, givenTo(input)) : null,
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

type FileDiff = { path: string; hunks: Hunk[]; change: "create" | "update" | "delete" }

const NOTHING = "/dev/null"

// A unified diff over one or more files, with the paths as Copilot writes them: `a` or `b` and the absolute path.
export function patchFiles(patch: string): FileDiff[] {
  return patch.split(/^diff --git /m).flatMap((part) => {
    const from = /^--- a?(.+)$/m.exec(part)?.[1]?.trimEnd()
    const to = /^\+\+\+ b?(.+)$/m.exec(part)?.[1]?.trimEnd()
    if (from === undefined || to === undefined) return []
    const path = to === NOTHING ? from : to
    const change = from === NOTHING ? "create" : to === NOTHING ? "delete" : "update"
    return [{ path, hunks: hunksOf(part), change }]
  })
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

// What the call changes, as far as it says: from the unified diff it comes with, else from the old and new text.
export function diffsOf(call: Call, cwd: string): FileDiff[] {
  const patch = stringAt(call.input, "diff") ?? stringAt(call.output, "detailedContent")
  const files = patch === null ? [] : patchFiles(patch)
  if (files.length > 0) return files
  return call.content.flatMap((part) => {
    if (part.type !== "diff") return []
    const created = part.oldText === null || part.oldText === undefined
    return [
      {
        path: absolute(part.path, cwd),
        hunks: created ? wholeFile(part.newText, "+") : pieceHunks(part),
        change: created ? ("create" as const) : ("update" as const),
      },
    ]
  })
}

const WRITES = new Set<ToolKind>(["edit", "write", "delete", "move"])
const lines = (text: string) => (text === "" ? 0 : text.replace(/\n$/, "").split("\n").length)

// `created`: an ask or an update before the end said the file is a new one, which the end itself may not.
export function endOf(
  call: Call,
  facts: Facts,
  status: "done" | "error" | "stopped",
  cwd: string,
  created: boolean,
  outcome: Ended["outcome"],
): Omit<Ended, "at"> {
  const exitCode = facts.kind === "shell" && status !== "stopped" ? exitCodeOf(call.output) : null
  const diffs = WRITES.has(facts.kind) && status === "done" ? diffsOf(call, cwd) : []
  const files: FileChange[] = diffs.map(({ path, hunks, change }) => ({
    path,
    change: change === "update" && created ? "create" : change,
    movedTo: null,
    patch: hunks,
    after: null,
  }))
  const result = textOf(call)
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
    count: facts.kind === "read" && status === "done" ? { n: lines(result), noun: "line" } : null,
    outcome,
    background: false,
    task: null,
    files,
  }
}
