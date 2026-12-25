// Pi's session files, read only: one JSON line per entry, a header first. Pi has no list command over RPC, so the
// folder it keeps a project's sessions in is worked out the way pi does it.
import { existsSync, readdirSync, readFileSync } from "node:fs"
import { rm, stat } from "node:fs/promises"
import { homedir } from "node:os"
import { join, resolve } from "node:path"
import { z } from "zod"
import type { SessionEntry } from "../../agent/sessions.ts"
import { parseJson } from "../../json.ts"
import { withoutHandoff } from "../../session/handoff.ts"
import { oneLine } from "../../text.ts"
import { matchingLines } from "../shared/find-text.ts"
import { PI } from "./caps.ts"
import { textOf } from "./tools.ts"

const agentDir = (env: Record<string, string | undefined> = process.env) =>
  env["PI_CODING_AGENT_DIR"] || join(homedir(), ".pi", "agent")

const MAX_FILES = 1000
const HEAD_SIZE = 64 * 1024
// A file larger than this is not parsed whole for the list, which would hold up the keys.
const BIG_FILE = 4 * 1024 * 1024

// Only `sessionDir` is read from pi's settings.
const piSettings = z.looseObject({ sessionDir: z.string().optional() })

function settingsDir(agent: string): string | null {
  try {
    const json = parseJson(readFileSync(join(agent, "settings.json"), "utf8"))
    const parsed = json.ok ? piSettings.safeParse(json.value) : null
    return parsed?.success ? (parsed.data.sessionDir ?? null) : null
  } catch {
    return null
  }
}

const home = (path: string) =>
  path === "~" ? homedir() : path.startsWith("~/") ? join(homedir(), path.slice(2)) : path

// The folder the user gave pi for every project's sessions, with `~` as pi reads it.
const ownDir = (agent: string, env: Record<string, string | undefined>) => {
  const own = env["PI_CODING_AGENT_SESSION_DIR"] || settingsDir(agent)
  return own ? home(own) : null
}

// The folder a project's sessions are in; `shared` when other projects' sessions are in it too.
export function sessionsDir(cwd: string, env: Record<string, string | undefined> = process.env) {
  const agent = agentDir(env)
  const own = ownDir(agent, env)
  if (own) return { dir: own, shared: true }
  const safe = `--${resolve(cwd)
    .replace(/^[/\\]/, "")
    .replace(/[/\\:]/g, "-")}--`
  return { dir: join(agent, "sessions", safe), shared: false }
}

const header = z.looseObject({
  type: z.literal("session"),
  id: z.string(),
  cwd: z.string().optional(),
  timestamp: z.string().optional(),
  parentSession: z.string().optional(),
})
const entry = z.looseObject({ type: z.string(), id: z.string().optional(), parentId: z.string().nullable().optional() })
export type Entry = z.output<typeof entry> & Record<string, unknown>
export type SessionFile = { id: string; cwd: string; parent: string | null; entries: Entry[] }

export function readSession(path: string): SessionFile | null {
  try {
    return parseSession(readFileSync(path, "utf8"))
  } catch {
    return null
  }
}

function parseSession(text: string): SessionFile | null {
  const rows = text.split("\n").flatMap((row) => {
    if (row.trim() === "") return []
    const json = parseJson(row)
    return json.ok ? [json.value] : []
  })
  const head = header.safeParse(rows[0])
  if (!head.success) return null
  const entries = rows.slice(1).flatMap((row) => {
    const parsed = entry.safeParse(row)
    return parsed.success ? [parsed.data] : []
  })
  return { id: head.data.id, cwd: head.data.cwd ?? "", parent: head.data.parentSession ?? null, entries }
}

// The entries of the branch the session is on: from its last entry back to the first.
export function branchOf(entries: Entry[]): Entry[] {
  const byId = new Map(entries.flatMap((one) => (one.id ? [[one.id, one] as const] : [])))
  const path: Entry[] = []
  let at = entries.findLast((one) => one.id !== undefined)
  const seen = new Set<string>()
  while (at?.id && !seen.has(at.id)) {
    seen.add(at.id)
    path.push(at)
    at = at.parentId ? byId.get(at.parentId) : undefined
  }
  return path.toReversed()
}

const message = z.looseObject({ role: z.string(), content: z.unknown().optional() })
const named = z.looseObject({ name: z.string() })
const modelChange = z.looseObject({ provider: z.string(), modelId: z.string() })

const textOfContent = (content: unknown): string => {
  if (typeof content === "string") return content
  const parts = z.array(z.looseObject({ type: z.string(), text: z.string().optional() })).safeParse(content)
  return parts.success ? textOf(parts.data) : ""
}

const picture = z.looseObject({ type: z.literal("image") })
const hasImage = (content: unknown) => Array.isArray(content) && content.some((part) => picture.safeParse(part).success)

function entryOf(file: SessionFile, modified: number): SessionEntry {
  const branch = branchOf(file.entries)
  const first = branch.find((one) => one.type === "message" && message.safeParse(one["message"]).data?.role === "user")
  const name = file.entries.findLast((one) => one.type === "session_info" && named.safeParse(one).success)
  const model = file.entries.findLast((one) => one.type === "model_change" && modelChange.safeParse(one).success)
  const change = model ? modelChange.parse(model) : null
  const content = first ? message.parse(first["message"]).content : undefined
  const firstPrompt = withoutHandoff(textOfContent(content))
  return {
    ref: { agent: PI, id: file.id },
    title: oneLine(name ? named.parse(name).name : "") || oneLine(firstPrompt) || (hasImage(content) ? "Image" : ""),
    firstPrompt,
    cwd: file.cwd,
    branch: null,
    model: change ? { provider: change.provider, id: change.modelId } : null,
    modified,
  }
}

// What the user or pi said in a line of a session file; null for any other.
export function saidIn(line: string): string | null {
  const json = parseJson(line)
  const parsed = json.ok ? entry.safeParse(json.value).data : undefined
  if (parsed?.type !== "message") return null
  const said = message.safeParse(parsed["message"]).data
  return said?.role === "user" || said?.role === "assistant" ? withoutHandoff(textOfContent(said.content)) : null
}

const sessionFiles = (dir: string) => {
  try {
    return readdirSync(dir).filter((name) => name.endsWith(".jsonl"))
  } catch {
    return []
  }
}

// Whether the header line says the session is another folder's.
async function elsewhere(path: string, cwd: string): Promise<boolean> {
  const start = await Bun.file(path)
    .slice(0, HEAD_SIZE)
    .text()
    .catch(() => "")
  const json = parseJson(start.split("\n")[0] ?? "")
  const head = json.ok ? header.safeParse(json.value) : null
  return head?.success === true && resolve(head.data.cwd ?? "") !== resolve(cwd)
}

const LISTED = /"type":"(?:session|session_info|model_change)"|"role":"user"/g

// What the list shows of a file: all of it, or of a big one the lines it reads. Those name no branch, so its first prompt
// is the file's first.
async function forList(path: string, size: number): Promise<SessionFile | null> {
  if (size <= BIG_FILE)
    return parseSession(
      await Bun.file(path)
        .text()
        .catch(() => ""),
    )
  const lines: string[] = []
  let prompted = false
  for await (const line of matchingLines(path, LISTED)) {
    const prompt = line.includes('"role":"user"')
    if (!prompt || !prompted) lines.push(line)
    prompted ||= prompt
  }
  const file = parseSession(lines.join("\n"))
  file?.entries.forEach((one, at) => (one.parentId = file.entries[at - 1]?.id))
  return file
}

// The file each listed session was read from, by pi's folder: a copied sessions folder holds the same id in another
// project too.
const listedAt = new Map<string, Map<string, string>>()

// The newest sessions of the folder that have a prompt or a name, newest first.
export async function listSessions(
  cwd: string,
  env: Record<string, string | undefined> = process.env,
): Promise<SessionEntry[]> {
  const { dir, shared } = sessionsDir(cwd, env)
  if (!existsSync(dir)) return []
  const found = await Promise.all(
    sessionFiles(dir).map(async (name) => {
      const path = join(dir, name)
      const file = await stat(path).catch(() => null)
      return file ? [{ path, modified: file.mtimeMs, size: file.size }] : []
    }),
  )
  const agent = agentDir(env)
  const paths = listedAt.get(agent) ?? new Map<string, string>()
  listedAt.set(agent, paths)
  const listed: SessionEntry[] = []
  let read = 0
  // One file at a time, so other work runs between them.
  /* oxlint-disable no-await-in-loop */
  for (const { path, modified, size } of found.flat().toSorted((a, b) => b.modified - a.modified)) {
    if (read === MAX_FILES) break
    if (shared && (await elsewhere(path, cwd))) continue
    read += 1
    const file = await forList(path, size).catch(() => null)
    if (!file || (shared && resolve(file.cwd) !== resolve(cwd))) continue
    const row = entryOf(file, modified)
    if (row.title === "") continue
    // Of two files with one id here, the newer is kept.
    if (!listed.some((other) => other.ref.id === row.ref.id)) paths.set(row.ref.id, path)
    listed.push(row)
  }
  /* oxlint-enable no-await-in-loop */
  return listed
}

// The file of every session in any project's folder, by the session's id; a listed one is the file the list showed.
export function sessionPaths(env: Record<string, string | undefined> = process.env): Map<string, string> {
  const agent = agentDir(env)
  const own = ownDir(agent, env)
  const root = join(agent, "sessions")
  let dirs: string[] = own ? [own] : []
  try {
    dirs = [...dirs, ...readdirSync(root).map((name) => join(root, name))]
  } catch {
    // No sessions yet.
  }
  const paths = new Map(listedAt.get(agent))
  for (const dir of dirs)
    for (const name of sessionFiles(dir)) {
      const id = /^[^_]+_(.+)\.jsonl$/.exec(name)?.[1]
      if (id !== undefined && !paths.has(id)) paths.set(id, join(dir, name))
    }
  return paths
}

// A listed file that is gone gives null, never another project's file of that id.
export function findSession(id: string, env: Record<string, string | undefined> = process.env): string | null {
  const path = sessionPaths(env).get(id)
  return path !== undefined && existsSync(path) ? path : null
}

// Pi has no command or RPC that deletes a session. Its own session list does it like this: the file goes to the `trash`
// command, and is deleted when there is none or it fails.
export async function removeSession(path: string, trash = Bun.which("trash")): Promise<void> {
  if (trash)
    await Bun.spawn([trash, path], { env: process.env, stdin: "ignore", stdout: "ignore", stderr: "ignore" }).exited
  if (existsSync(path)) await rm(path)
}
