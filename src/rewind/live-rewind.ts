import { randomUUID } from "node:crypto"
import { constants, readFileSync, type Stats } from "node:fs"
import { type FileHandle, lstat, open as openFile } from "node:fs/promises"
import { basename, dirname, isAbsolute, join } from "node:path"
import { homedir } from "node:os"
import { createEffect, createRoot, on } from "solid-js"
import { z } from "zod"
import type { AskId, PromptId } from "../agent/ids.ts"
import type { FileBackup } from "../agent/sessions.ts"
import type { FileChange, ToolKind } from "../agent/tools.ts"
import { log } from "../log/log.ts"
import { parseJson } from "../json.ts"
import type { SessionStore, ToolEvent } from "../session/session.ts"
import { isShell } from "../session/shells.ts"
import type { ItemId, Session, ToolCall, UserMessage } from "../session/types.ts"
import { forWalk } from "../session/walk.ts"
import {
  alike,
  bytesKey,
  decoded,
  type FileCall,
  fits,
  type Held,
  otherHand,
  SLACK_MS,
  type Span,
  textKey,
  undoWork,
  type Work,
} from "./authors.ts"
import type { Write } from "./restore.ts"
import { blobId, covers, inRoot, statAt, writeJson, writeManifest } from "./common.ts"
import { within } from "../async.ts"
import { importBackups } from "./import.ts"
import { fileHash, keepBytes } from "./outside.ts"
import { type Change, openSnapshots, type Snapshots, type Taken } from "./snapshots.ts"

// Past this a prompt goes out without its snapshot, and its point is untracked.
const BEFORE_CAP_MS = 3000
// Larger files outside the root are not kept, so they are not put back.
const OUTSIDE_LIMIT = 2 * 1024 * 1024
const STOP_WAIT_MS = 1000
// Each start takes this one again, so warm-ups leave a single ref behind.
const WARM_UP = "warm-up"
// Beside a window's index: the prompts of its session, whose backups no window prunes.
export const OPEN_FILE = "open.json"

export type Point = Omit<Taken, "modes" | "big"> & { id: string }
// A point as it was taken.
export type Shot = Taken & { id: string }

// One stretch of the agent's work for a prompt: from `before` to `after`. A "turn" is the prompt's own turn or one the
// agent started by itself after it; an "agent" segment holds the file writes of a background agent the prompt started
// made while no turn ran, and its changes only the paths those calls touched. An "imported" segment comes from the
// agent's own backups of a session made elsewhere (import.ts): `before` holds only the files its calls wrote, and
// there is no `after`. A "back" segment is the user putting single files back (src/changes/put-back.ts), or with `undo`
// bringing them back again, so a later rewind takes them for what they are.
export type Segment = {
  kind: "turn" | "agent" | "imported" | "back"
  undo?: boolean
  // null when the snapshot was not taken in time: the segment is untracked.
  before: Point | null
  // When the before snapshot started: restore's targetAt.
  beforeAt: number
  // The same for every prompt of a turn.
  after: Point | null
  changes: Change[]
  // Agent only: what a subagent's command may have changed while no turn ran. It is shown as `unsure`, and a rewind
  // leaves it, as the user may have changed it just as well.
  beside?: Change[]
  writes: Write[]
  // A turn the agent started by itself is snapshotted only once it runs, so a call of its may land first. The paths its
  // calls wrote before `before` was taken have their changes measured from `base.before`, the snapshot
  // from before the turn began, and go back to that.
  base: { before: Point; beforeAt: number; paths: string[] } | null
  // Files outside the root that main-thread calls wrote, by absolute path: the blob of what the file held
  // before the first call (null: the call made it) and the hash of what the segment left there (null: gone).
  outside: Outside[]
  // Files outside the root the segment changed that cannot be put back: a subagent's call, or no original read.
  outsideKept: string[]
  // Permissions the changed paths had at `before`, where they are not the usual ones.
  modes?: Record<string, number>
  // Paths (absolute outside the root) something other than the agent changed during the segment, and ones that changed
  // while a command ran, so that it may have been either.
  yours?: string[]
  unsure?: string[]
  // Paths that changed in a way the snapshots do not hold: the content of a file too big for them, or permissions only.
  unheld?: string[]
  // Agent only: `yours` and `unsure` say all there is to know of the changes, as every call was seen as it ran.
  judged?: boolean
  // Imported only: the blob each path held after the prompt's last call that wrote it, where that is known.
  left?: Record<string, string>
}

export const shownChanges = ({ changes, beside }: Segment) => (beside ? [...changes, ...beside] : changes)

// `mode`: the permissions the file had before the first call.
export type Outside = { path: string; before: string | null; after: string | null; mode?: number }

// One per prompt, at <store>/prompts/<uuid>.json. Paths are relative to the snapshots' root.
export type Manifest = {
  uuid: string
  sessionId: string | null
  sentAt: number
  // In order. Other edits made between segments (the user's own, background shells) are in none.
  segments: Segment[]
  // Each path a segment changed, with the after id of the last segment that changed it.
  latest: Record<string, string>
  // Background shells the prompt started that ran on after one of its turns; their files are not rewound.
  shells: string[]
  // The prompts of the sessions its chat moved here from, oldest first.
  moved?: string[] | undefined
}

export type Capture = {
  // The store, null when files are not tracked here.
  snapshots: Promise<Snapshots | null>
  // Why files are not tracked: undefined while the store opens, null when it is open.
  offReason(): string | null | undefined
  // Called at Enter. Resolves once the prompt's before snapshot is taken, or after BEFORE_CAP_MS.
  before(uuid: string, sessionId: string | null, session: SessionStore): Promise<void>
  // The prompt did not go out after all.
  drop(uuid: string): void
  // Closes the session's prompts as its turns end. The function returned stops that, closing the agent segments still
  // open first. `source` is the session it goes on from, whose id its older prompts carry when it is a copy.
  follow(session: SessionStore, source?: string): () => void
  // A subagent of the followed session that works in a chat of its own: what it writes is the session's work.
  // `asker`: the prompt that asked for its work.
  helper(session: SessionStore, helper: SessionStore, asker: () => string | undefined): void
  // Closes the background agents' open segments with a snapshot taken now; resolves once their manifests are written.
  settle(): Promise<void>
  // At quit: no take starts any more, and the snapshots no manifest names are dropped once the takes still running end.
  stop(): Promise<void>
  // A snapshot of the files now that no prompt is waiting for, for a rewind and its /redo. Later agent segments start
  // from it like from any other take. Nothing drops it before release().
  snapshot(): Promise<Shot | null>
  // The snapshot is not needed any more; its ref goes unless a manifest names it.
  release(point: Promise<Point | null>): void
  // Files inside the root YellowCode writes itself, for a rewind, a /redo or a file put back, until the function returned
  // is called: no work of a subagent's command that runs meanwhile.
  own(paths: readonly string[]): () => void
  // Snapshots a saved /redo names, which stay when the app quits.
  keep(ids: readonly string[]): void
  // A session made elsewhere opens: the agent's own backups of its prompts that have no manifest are imported once.
  adopt(sessionId: string, backups: (wanted: (prompt: PromptId) => boolean) => Promise<FileBackup[]>): void
  // Called as the agent's request to run a tool is allowed: each file outside the root the call will write gets its
  // bytes read, and the answer waits until they are. Only bytes read this way let a file outside the root be put back.
  asked(call: string, writes: readonly string[]): Promise<void>
  // Where the prompt's turn began, while it runs: null when that snapshot was not taken, undefined when no turn of the
  // prompt runs. The manifests of the turns that ended are written once it resolves.
  running(uuid: string): Promise<Point | null | undefined>
  // Adds a "back" segment to the prompt's manifest. False when it could not be written.
  add(uuid: string, segment: Segment): Promise<boolean>
}

// The turn being recorded. `own` marks a before taken for it alone, which goes when the segment does. `base` is the
// snapshot before a turn the agent started by itself.
type Current = { before: Promise<Shot | null>; beforeAt: number; from: ItemId | null; own: boolean; base?: Take }

type Prompt = {
  uuid: string
  sessionId: string | null
  session: Session
  sentAt: number
  // Set once the before is settled and the message goes out.
  out: boolean
  segments: Promise<Segment>[]
  current: Current
  shells: Set<string>
  // The before blob of each file outside the root the prompt changed, kept once per prompt: null when the file did
  // not exist, false when it cannot be put back.
  outsideBefore: Map<string, { blob: string | null; mode?: number } | false>
  // Segments work out their files outside the root one after another.
  outsideDone: Promise<unknown>
  // As in its manifest.
  moved: Promise<string[]>
}

// What a file outside the root held before a call: null bytes when there was no file.
type Before = { bytes: Uint8Array | null; mode?: number }

type Take = { point: Promise<Shot | null>; at: number; base?: Take }

// A followed session. `helpers` are the chats of its subagents, and `helped` the files they wrote that no segment has
// yet, each with the prompt that asked for the work.
type Follower = {
  state: Session
  waiting: () => boolean
  close: (after: Take) => boolean
  closed: Map<string, Prompt>
  helpers: Session[]
  helped: { uuid: string | undefined; write: FileWrite; at: number }[]
}

// What a turn's changes are held against to tell the agent's from others.
type Turn = {
  before: Point
  end: Point
  since: number
  changes: Change[]
  spans: Spans
  calls: Map<string, Touch[]>
}
// `about`: what a call that did not say what it wrote was given, which names the file; empty when that is not known.
type Command = Span & { about?: string }
type Spans = { commands: Command[]; hooks: Span[] }
type OutsideTurn = Pick<Turn, "since" | "spans" | "calls">

// A call as its events came: `to` is null while it runs. `seen` holds the files earlier calls wrote that something else
// had written since, as they were when this one started.
// `wrote`: how often it was told to have written each file before its end.
type Ran = {
  id: string
  // The chat it is in, which may be a subagent's, and then the prompt that asked for the subagent's work.
  session: Session
  asker?: string
  from: number
  to: number | null
  kind: ToolKind
  called: boolean
  seen: Map<string, Disk>
  wrote: Map<string, number>
  about: string
  // It ended without having written.
  idle: boolean
  // Its ask, from when that opened until the yes: the call does not run meanwhile, and never does after a no. `ran` is
  // when it may have run before that, as an agent may ask to run again what failed.
  ask: AskId | null
  ran: Span[]
}
type Disk = { key: Held; at: number }

// The calls that wrote a file, as authors.ts takes them. `told` is what they found there, where the agent said so.
// `seen` is what the file held as the first of them started, where that was read.
type Touch = FileCall & { ids: string[]; told?: string; seen?: Disk; work: Work[]; stat: string }

// Where Claude Code keeps its plans. They are its own files, and no work of the session's.
const plansFolder = () => join(process.env["CLAUDE_CONFIG_DIR"] || join(homedir(), ".claude"), "plans")

const WRITING = new Set<ToolKind>(["edit", "write", "delete", "move"])
// Calls that change no file but the ones they name.
const NAMING = new Set<ToolKind>([
  "read",
  "search",
  "edit",
  "write",
  "delete",
  "move",
  "fetch",
  "websearch",
  "message",
  "question",
  "plan",
  "mode",
  "think",
  "skill",
  "todo",
])

const strange = (is: string | null | undefined, said: string | undefined) =>
  typeof is === "string" && said !== undefined && !alike(is, said)

const beforeKey = (call: string, file: string) => `${call}\0${file}`

// `main` marks a call of the main thread, whose result says what the file held before.
type FileWrite = { id: ItemId; file: string; kind: Write["kind"]; main: boolean }

function writesOf(tool: ToolCall, main: boolean): FileWrite[] {
  if (tool.status !== "done") return []
  return tool.files.map((file) => ({
    id: tool.id,
    file: file.path,
    kind: file.change === "create" ? "create" : "update",
    main,
  }))
}

// Calls that wrote files, from the item after `start` on, subagents' included.
function writesFrom(session: Session, start: number): FileWrite[] {
  const found: FileWrite[] = []
  const visit = (id: ItemId, main: boolean) => {
    const item = session.byId[id]
    if (item?.kind !== "tool") return
    found.push(...writesOf(item, main))
    for (const child of item.children) visit(child, false)
  }
  for (const id of session.items.slice(start)) visit(id, true)
  return found
}

// The calls inside agents, each with the prompt whose part of the chat the agent's call sits in.
function agentCalls(session: Session): Map<ItemId, string> {
  const found = new Map<ItemId, string>()
  let uuid: string | undefined
  const visit = (id: ItemId, inAgent: boolean) => {
    const item = session.byId[id]
    if (item?.kind !== "tool") return
    if (inAgent && uuid) found.set(id, uuid)
    for (const child of item.children) visit(child, inAgent || item.agent !== null)
  }
  for (const id of session.items) {
    const item = session.byId[id]
    if (item?.kind === "user") uuid = item.uuid
    else visit(id, false)
  }
  return found
}

export type AgentWrite = { id: ItemId; uuid: string; write: FileWrite }

// Calls that wrote files inside agents.
export const agentWrites = (session: Session): AgentWrite[] =>
  [...agentCalls(session)].flatMap(([id, uuid]) => {
    const item = session.byId[id]
    return item?.kind === "tool" ? writesOf(item, false).map((write) => ({ id, uuid, write })) : []
  })

// Background shells started from the item after `start` up to the next prompt that still run.
function runningShells(session: Session, start: number): string[] {
  const found: string[] = []
  const visit = (id: ItemId) => {
    const item = session.byId[id]
    if (item?.kind !== "tool") return
    const task = item.taskId ? session.tasks[item.taskId] : undefined
    if (task && isShell(task) && task.state === "running") found.push(task.description || task.command)
    for (const child of item.children) visit(child)
  }
  for (const id of session.items.slice(start)) {
    if (session.byId[id]?.kind === "user") break
    visit(id)
  }
  return found
}

const inChat = (session: Session, id: string | null) => {
  const item = id === null ? undefined : session.byId[id]
  return item?.kind === "tool" && item.children.length > 0
}

// When the calls and background tasks of the session and its subagents ran that may write files without naming them. A
// subagent whose calls are in a chat is told by those. A shell that runs on in the background, such as a dev server, does not count: what
// changes only while it runs is taken for the user's.
function commandSpans(sessions: readonly Session[], ran: Iterable<Ran>): Command[] {
  const now = Date.now()
  const calls = [...ran].flatMap((call): Command[] => {
    const spans = call.ran.concat(call.ask === null ? [{ from: call.from, to: call.to ?? now }] : [])
    if (WRITING.has(call.kind))
      return call.idle || call.wrote.size > 0 ? [] : spans.map(({ from, to }) => ({ from, to, about: call.about }))
    return NAMING.has(call.kind) || (call.kind === "agent" && inChat(call.session, call.id)) ? [] : spans
  })
  const tasks = sessions.flatMap((session) =>
    Object.values(session.tasks).flatMap((task) =>
      isShell(task) ||
      (task.kind === "agent" && inChat(session, task.toolUseId)) ||
      (task.state !== "running" && task.endedAt === null)
        ? []
        : [{ from: task.startedAt ?? 0, to: task.state === "running" ? now : (task.endedAt ?? now) }],
    ),
  )
  return [...calls, ...tasks]
}

// Those of the commands that may have written this file.
const commandsOn = (commands: readonly Command[], path: string) =>
  commands.filter(({ about }) => !about || about.includes(basename(path)))

const bare = ({ id, tree, unknown }: Point): Point => ({ id, tree, unknown })

// What a file holds now, read at once so what follows cannot change it first.
function readNow(file: string): { bytes: Uint8Array | null | undefined; stat: Stats | undefined } {
  try {
    const stat = statAt(file)
    if (!stat) return { bytes: null, stat }
    return { bytes: stat.isFile() && stat.size <= OUTSIDE_LIMIT ? readFileSync(file) : undefined, stat }
  } catch {
    return { bytes: undefined, stat: undefined }
  }
}

const keyOf = (bytes: Uint8Array | null | undefined): Held => bytes && bytesKey(bytes)
const statKey = (stat: Stats | undefined) => (stat ? `${stat.ino} ${stat.size} ${stat.mtimeMs}` : "")

// When a file's content was last written: a move or a copy may keep an older time, and then the change of its entry
// counts. Null when there is no file.
function writtenAt(file: string, since: number): number | null {
  const stat = statAt(file)
  if (!stat || stat.isDirectory()) return null
  return stat.mtimeMs >= since ? stat.mtimeMs : stat.ctimeMs
}

// Files in both points whose size or time, or only whose permissions, changed between them.
function changedUnheld(before: Shot, end: Shot, changes: Change[]): string[] {
  const big = [...(before.big ?? [])].flatMap(([path, was]) => {
    const is = end.big?.get(path)
    return is !== undefined && is !== was ? [path] : []
  })
  const changed = new Set(changes.map((change) => change.path))
  const modes = new Set([...(before.modes?.keys() ?? []), ...(end.modes?.keys() ?? [])])
  const only = [...modes].filter((path) => !changed.has(path) && before.modes?.get(path) !== end.modes?.get(path))
  return [...big, ...only]
}

// Where each prompt sent with a uuid sits in the chat.
function promptsAt(session: Session): Map<string, number> {
  const at = new Map<string, number>()
  session.items.forEach((id, index) => {
    const item = session.byId[id]
    if (item?.kind === "user" && item.uuid) at.set(item.uuid, index)
  })
  return at
}

const pointFile = z.object({ id: z.string(), tree: z.string(), unknown: z.array(z.string()) })
const changeFile = z.object({
  path: z.string(),
  status: z.enum(["A", "D", "M", "T"]),
  plus: z.number().nullable(),
  minus: z.number().nullable(),
})
const manifestFile = z.object({
  uuid: z.string(),
  sessionId: z.string().nullable(),
  sentAt: z.number(),
  segments: z.array(
    z.object({
      kind: z.enum(["turn", "agent", "imported", "back"]),
      undo: z.boolean().optional(),
      before: pointFile.nullable(),
      beforeAt: z.number(),
      after: pointFile.nullable(),
      changes: z.array(changeFile),
      beside: z.array(changeFile).optional(),
      writes: z.array(z.object({ path: z.string(), kind: z.enum(["create", "update"]) })),
      base: z.object({ before: pointFile, beforeAt: z.number(), paths: z.array(z.string()) }).nullable(),
      outside: z.array(
        z.object({
          path: z.string(),
          before: z.string().nullable(),
          after: z.string().nullable(),
          mode: z.number().optional(),
        }),
      ),
      outsideKept: z.array(z.string()),
      modes: z.record(z.string(), z.number()).optional(),
      yours: z.array(z.string()).optional(),
      unsure: z.array(z.string()).optional(),
      unheld: z.array(z.string()).optional(),
      judged: z.boolean().optional(),
      left: z.record(z.string(), z.string()).optional(),
    }),
  ),
  latest: z.record(z.string(), z.string()),
  shells: z.array(z.string()),
  moved: z.array(z.string()).optional(),
})

// What an outside file holds before a call may change it: only a regular file up to OUTSIDE_LIMIT is read, never
// through a symlink; null when it cannot be read that way.
async function readBefore(file: string): Promise<Before | null> {
  let handle: FileHandle
  try {
    const stat = await lstat(file)
    if (!stat.isFile() || stat.size > OUTSIDE_LIMIT) return null
    handle = await openFile(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  } catch (error) {
    const missing = error instanceof Error && "code" in error && (error.code === "ENOENT" || error.code === "ENOTDIR")
    return missing ? { bytes: null } : null
  }
  try {
    const stat = await handle.stat()
    if (!stat.isFile() || stat.size > OUTSIDE_LIMIT) return null
    return { bytes: await handle.readFile(), mode: stat.mode & 0o777 }
  } catch {
    return null
  } finally {
    await handle.close()
  }
}

// Each prompt's manifest. A prompt that never went out changed nothing, so it gets an empty one rather than the null
// of a prompt whose snapshots are missing.
export function promptManifests(store: string, prompts: UserMessage[]): (Manifest | null)[] {
  return prompts.map((prompt) => {
    if (prompt.queue === "not sent")
      return { uuid: prompt.uuid ?? "", sessionId: null, sentAt: 0, segments: [], latest: {}, shells: [] }
    return prompt.uuid ? readManifest(store, prompt.uuid) : null
  })
}

type OlderPrompt = UserMessage & { uuid: string }

// The prompts of the part of the chat that moved here from another provider, oldest first. Once the session is opened
// again that part is only text, and the manifests of its own prompts still name them.
export function olderPrompts(session: Session, store: string): OlderPrompt[] {
  const { items, byId, moved = [] } = forWalk(session)
  if (moved.length === 0) return []
  const known = new Map<string, OlderPrompt>()
  for (const id of moved) {
    const item = byId[id]
    if (item?.kind === "user" && item.was !== undefined) known.set(item.was, { ...item, uuid: item.was })
  }
  const own = items.flatMap((id) => {
    const item = byId[id]
    return item?.kind === "user" && item.uuid ? [item.uuid] : []
  })
  let first: Manifest | null = null
  for (const uuid of [...known.keys(), ...own]) if ((first = readManifest(store, uuid))) break
  const uuids = new Set([...(first?.moved ?? []), ...known.keys()])
  return [...uuids].map(
    (uuid) =>
      known.get(uuid) ?? { kind: "user", id: `older-${uuid}`, uuid, text: "", images: [], to: null, queue: null },
  )
}

// The prompt's manifest, null when it has none or cannot be read.
export function readManifest(store: string, uuid: string): Manifest | null {
  let text: string
  try {
    text = readFileSync(join(store, "prompts", `${uuid}.json`), "utf8")
  } catch {
    return null
  }
  const json = parseJson(text)
  return json.ok ? (manifestFile.safeParse(json.value).data ?? null) : null
}

export function createCapture(cwd: string): Capture {
  // The first take pays for opening the store, so it happens before any prompt waits for one.
  let reason: string | null | undefined
  const opened: Promise<Snapshots | null> = openSnapshots(cwd, (why) => (reason = why)).then(
    (snapshots) => {
      if (snapshots) void snapshots.take(WARM_UP)
      reason ??= null
      return snapshots
    },
    (error: unknown) => {
      log.warn("snapshots off", String(error))
      reason = "couldn't set up the snapshot store"
      return null
    },
  )
  // Prompts whose turn has not ended, from Enter on.
  const open = new Map<string, Prompt>()
  // What files outside the root held when the agent asked to change them, by tool call and file; null when it could
  // not be read.
  const befores = new Map<string, Before | null>()
  // The blob ids of what main-thread calls found in the files they wrote, by tool call and file, sha1 and sha256: null
  // when there was none.
  const originals = new Map<string, { sha1: string; sha256: string } | null>()
  // The calls and hooks of the turns not yet recorded, by id, and the calls that wrote each file, by its full path.
  const ran = new Map<string, Ran>()
  // An id may be the hook's own, and so come back with each run of it.
  let hooks: { id: string; from: number; to: number | null }[] = []
  const touches = new Map<string, Touch[]>()
  const owned: { paths: ReadonlySet<string>; to: number }[] = []
  let root: string | null = null
  void opened.then((snapshots) => {
    root = snapshots?.root ?? null
  })
  let writing = Promise.resolve()
  let importing = Promise.resolve()
  // Each followed session closes its agents' segments at every take.
  const followers: Follower[] = []
  // The latest snapshot, which an agent segment found at the next take starts from.
  let latest: Take | null = null

  // Snapshots a segment names are kept even when the prompt that took them goes.
  const kept = new WeakSet<Promise<Point | null>>()
  const discarded = new WeakSet<Promise<Point | null>>()
  // Every snapshot this process took, the ones its manifests name, and the takes still running, for the sweep at quit.
  const ids = new Set<string>()
  const named = new Set<string>()
  const running = new Set<Promise<Point | null>>()
  let stopped = false
  const dropNow = (point: Promise<Point | null>) =>
    void Promise.all([point, opened])
      .then(async ([taken, snapshots]) => {
        if (!taken || kept.has(point)) return
        await snapshots?.drop(taken.id)
        ids.delete(taken.id)
      })
      .catch((error: unknown) => log.warn("snapshot not dropped", String(error)))
  // A snapshot no manifest will name: its ref goes as soon as it is taken. The latest one waits until the next take,
  // as an agent segment may still start from it.
  const discard = (point: Promise<Point | null>) => {
    if (discarded.has(point) || kept.has(point)) return
    discarded.add(point)
    if (latest?.point !== point) dropNow(point)
  }

  // A take nobody waits for any more is skipped, so it leaves no ref behind. Every take first closes the agent
  // segments found since the one before.
  const take = (unwanted = () => false): Promise<Shot | null> => {
    const point = (async () => {
      const snapshots = await opened
      if (!snapshots) return null
      const id = randomUUID()
      const taken = await snapshots.take(id, () => unwanted() || stopped)
      if (taken) ids.add(id)
      noteOpen()
      return taken && { id, ...taken }
    })().catch((error: unknown) => {
      log.warn("snapshot not taken", String(error))
      return null
    })
    running.add(point)
    void point.finally(() => running.delete(point))
    const now = { point, at: Date.now() }
    const used = followers.map((follower) => follower.close(now)).some(Boolean)
    if (used) kept.add(point)
    const previous = latest
    latest = now
    if (previous && discarded.has(previous.point)) dropNow(previous.point)
    return point
  }

  // When the latest take began. A turn that starts from it has no gap before it, so no work of the turn's is taken for
  // what a subagent did between turns.
  const takenAt = () => latest?.at ?? Date.now()

  // The files earlier calls wrote that something has written since.
  const changedSince = (): Map<string, Disk> => {
    const found = new Map<string, Disk>()
    for (const [path, list] of touches) {
      const stat = statAt(path)
      if (stat && statKey(stat) !== list.at(-1)?.stat)
        found.set(path, { key: keyOf(readNow(path).bytes), at: stat.mtimeMs })
    }
    return found
  }

  const wrote = (id: string, call: Ran, path: string, now: number, file: FileChange) => {
    const { bytes, stat } = readNow(path)
    const moved = file.movedTo !== null && file.movedTo !== file.path
    // What a moved file held is told from where it is now.
    const source = moved && path === file.path ? readNow(file.movedTo ?? path).bytes : bytes
    const held = source ? decoded(source) : null
    const list = touches.get(path) ?? []
    const last = list.at(-1)
    const previous = last && call.from - last.to <= SLACK_MS ? last : undefined
    const left = [file.after === null ? undefined : textKey(file.after), keyOf(bytes)]
    // Moved here: what it held there is not what this path held.
    const own: Work =
      path !== file.path
        ? { change: file.change, patch: null }
        : { change: moved ? "update" : file.change, patch: file.patch, edits: file.edits }
    const work = [...(previous?.work ?? []), own]
    // Claude Code gives null for some files that were there.
    const before = path === file.path && file.before ? file.before : undefined
    const told = previous ? previous.told : before
    const undone = held === null ? undefined : undoWork(held, work)
    const read = previous ? previous.seen : call.seen.get(path)
    // Unless the first call had run by then.
    const seen = previous || !left.includes(read?.key) ? read : undefined
    let found: Held = told === undefined || strange(undone, told) ? undefined : textKey(told)
    if (found === undefined) found = typeof undone === "string" ? textKey(undone) : undone
    if (found === undefined) found = seen?.key
    const odd =
      held !== null &&
      (file.after === null ? !fits(held, file, file.loose) : !alike(held, file.after)) &&
      // The agent's word for the rest of the file shows that only its own text was told wrong.
      !(before !== undefined && typeof undone === "string" && alike(undone, before))
    const off = odd || (held !== null && strange(undoWork(held, [own]), before))
    // An earlier call may have been read after this one ran, and only the two undone together show that.
    const early = previous?.odd !== undefined && undone === undefined
    const touch: Touch = {
      ids: [...(previous?.ids ?? []), id],
      from: previous?.from ?? call.from,
      to: now,
      found,
      told,
      seen,
      left,
      work,
      stat: statKey(stat),
      // The file may have been written once more while the call waited for a yes.
      changedAt: previous ? previous.changedAt : seen?.key === found ? seen?.at : undefined,
      odd: off ? (stat?.mtimeMs ?? now) : early ? previous.odd : undefined,
      loose: file.loose || previous?.loose || (early && !off),
    }
    touches.set(path, previous ? [...list.slice(0, -1), touch] : [...list, touch])
  }

  const toolRan = (event: ToolEvent, session: Session, asker?: string) => {
    const now = Date.now()
    if (event.type === "hook") {
      const hook = hooks.findLast((one) => one.id === event.id && one.to === null)
      if (event.running) hooks.push({ id: event.id, from: now, to: null })
      else if (hook) hook.to = now
      return
    }
    if (event.type === "ask.open") {
      const call = ran.get(event.ask.call ?? "")
      if (!call || call.to !== null) return
      if (call.ask === null) call.ran.push({ from: call.from, to: now })
      call.ask = event.ask.id
      return
    }
    if (event.type === "ask.close") {
      if (event.outcome.status === "denied") return
      for (const call of ran.values())
        if (call.ask === event.id) Object.assign(call, { ask: null, from: call.to === null ? now : call.from })
      return
    }
    if (event.type === "tool.start") {
      const seen = WRITING.has(event.kind) ? changedSince() : new Map<string, Disk>()
      const started = {
        from: now,
        to: null,
        called: false,
        wrote: new Map(),
        about: "",
        idle: false,
        ask: null,
        ran: [],
      }
      ran.set(event.id, { ...started, id: event.id, session, asker, kind: event.kind, seen })
      return
    }
    const call = ran.get(event.id)
    if (!call) return
    if (event.type === "tool.called") {
      if (event.kind !== null) call.kind = event.kind
      // Sent again, it only updates the call.
      if (!call.called) call.from = now
      call.called = true
      const given = JSON.stringify(event.input ?? null)
      call.about = given === "null" || given === "{}" ? "" : given
      // The file it is about to write, as it is now: when that was written tells an edit by hand from a command's.
      if (WRITING.has(call.kind))
        for (const path of Object.values(event.input ?? {}))
          if (typeof path === "string" && path.length < 1024 && isAbsolute(path) && !call.seen.has(path)) {
            const { bytes, stat } = readNow(path)
            if (stat?.isFile() && statKey(stat) !== touches.get(path)?.at(-1)?.stat)
              call.seen.set(path, { key: keyOf(bytes), at: stat.mtimeMs })
          }
      return
    }
    const ended = event.type === "tool.end"
    if (ended) {
      call.to = now
      call.idle = event.status !== "done" || event.unchanged
    }
    for (const file of event.files)
      for (const path of file.movedTo === null ? [file.path] : [file.path, file.movedTo]) {
        if (!isAbsolute(path)) continue
        const times = call.wrote.get(path) ?? 0
        call.wrote.set(path, ended ? times - 1 : times + 1)
        // Read as it was written: what it holds by the end may be the user's.
        if (!ended || times <= 0) wrote(event.id, call, path, now, file)
      }
  }

  // Calls no end comes for any more: their turn ended without it, or their agent is gone. Left as running, they would
  // make all the user changes from then on perhaps theirs.
  const endCalls = (session: Session, all = session.status === "ended") => {
    const now = Date.now()
    for (const call of ran.values()) {
      if (call.session !== session || call.to !== null) continue
      const item = session.byId[call.id]
      if (all || (item?.kind === "tool" && item.status !== "running")) call.to = now
    }
  }

  // What the prune must leave alone for this window: the prompts of its session, the sessions they were sent in, and
  // the snapshots no manifest names yet.
  const followed = new Map<SessionStore, string | undefined>()
  const noteOpen = () =>
    void opened
      .then((snapshots) => {
        if (!snapshots || stopped) return
        const prompts: string[] = []
        for (const { state } of followed.keys())
          prompts.push(...promptsAt(state).keys(), ...olderPrompts(state, snapshots.store).map((item) => item.uuid))
        writeJson(join(snapshots.store, `index-${process.pid}`, OPEN_FILE), {
          prompts,
          sessions: [...followed.values()].filter((source) => source !== undefined),
          snapshots: [...ids].filter((id) => !named.has(id)),
        })
      })
      .catch((error: unknown) => log.warn("open session not noted for pruning", String(error)))

  const abandon = (prompt: Prompt) => {
    open.delete(prompt.uuid)
    if (prompt.current.own) discard(prompt.current.before)
  }

  // The calls that wrote each file from `since` on, in order: by path inside the root, else by full path.
  const callsByFile = (snapshots: Snapshots, since: number): Map<string, Touch[]> =>
    new Map(
      [...touches].map(([path, list]) => [
        inRoot(snapshots.root, path) ?? path,
        list.filter((touch) => touch.to >= since),
      ]),
    )

  // The changed paths something other than the agent changed during the turn, or may have. `others`: the ones the agent
  // had no hand in for certain, as no call names them and nothing else had run by then.
  const otherHands = async (snapshots: Snapshots, { before, end, since, changes, spans, calls }: Turn) => {
    const yours: string[] = []
    const unsure: string[] = []
    const others: string[] = []
    const written = changes.flatMap(({ path }) => (calls.has(path) ? [path] : []))
    const [was, is] = await Promise.all([snapshots.entries(before.tree, written), snapshots.entries(end.tree, written)])
    const blobs = await snapshots.blobs([...was.values(), ...is.values()].map((entry) => entry.sha))
    const held = (point: Point, entries: typeof was, path: string) => {
      const entry = entries.get(path)
      const bytes = entry && blobs.get(entry.sha)
      return bytes ? bytesKey(bytes) : entry || covers(point.unknown, path) ? undefined : null
    }
    for (const { path, status } of changes) {
      const file = join(snapshots.root, path)
      const at = status === "D" ? null : writtenAt(file, since)
      if (at === null && status !== "D") continue
      const own = calls.get(path) ?? []
      const commands = commandsOn(spans.commands, path)
      const verdict = otherHand({
        calls: own,
        commands,
        hooks: spans.hooks,
        start: since,
        before: held(before, was, path),
        after: held(end, is, path),
        at,
        still: own.at(-1)?.stat === statKey(statAt(file)),
      })
      if (verdict === "yours") yours.push(path)
      else if (verdict === "unsure") unsure.push(path)
      if (
        verdict === "yours" &&
        own.length === 0 &&
        ![...commands, ...spans.hooks].some((span) => at === null || span.from <= at)
      )
        others.push(path)
    }
    return { yours, unsure, others }
  }

  // Files outside the root: the prompt's first before of each, and the hash the segment left.
  const outsideOf = async (prompt: Prompt, snapshots: Snapshots, writes: FileWrite[], turn: OutsideTurn) => {
    const outside: Outside[] = []
    const outsideKept: string[] = []
    const yours: string[] = []
    const unsure: string[] = []
    const plans = plansFolder()
    const calls = Map.groupBy(
      writes.filter((write) => inRoot(snapshots.root, write.file) === null && dirname(write.file) !== plans),
      (write) => write.file,
    )
    for (const [file, group] of calls) {
      const found = new Map(group.map((call) => [call.id, befores.get(beforeKey(call.id, file))]))
      for (const call of group) befores.delete(beforeKey(call.id, file))
      if (group.some((call) => !call.main)) {
        outsideKept.push(file)
        continue
      }
      let before = prompt.outsideBefore.get(file)
      if (before === undefined) {
        const first = found.get(group[0]?.id ?? "")
        // oxlint-disable-next-line no-await-in-loop -- a few files, each a git call
        const blob = first?.bytes ? await keepBytes(snapshots.store, first.bytes) : null
        before = first && (first.bytes === null || blob !== null) ? { blob, mode: first.mode } : false
        prompt.outsideBefore.set(file, before)
      }
      // oxlint-disable-next-line no-await-in-loop
      const now = await fileHash(snapshots.store, file)
      if (before === false || now === undefined) {
        outsideKept.push(file)
        continue
      }
      outside.push({ path: file, before: before.blob, after: now, mode: before.mode })
      const at = writtenAt(file, turn.since)
      if (at === null) continue
      // The bytes read as a call was allowed say what it found.
      const told = (turn.calls.get(file) ?? []).map(({ ids: [first = ""], ...touch }): FileCall => {
        const read = found.get(first)
        return Object.assign(touch, { found: read ? keyOf(read.bytes) : touch.found })
      })
      const verdict = otherHand({
        calls: told,
        commands: commandsOn(turn.spans.commands, file),
        hooks: turn.spans.hooks,
        start: turn.since,
        before: undefined,
        after: keyOf(readNow(file).bytes),
        at,
      })
      if (verdict === "yours") yours.push(file)
      else if (verdict === "unsure") unsure.push(file)
    }
    return { outside, outsideKept, yours, unsure }
  }

  const segment = async (
    prompt: Prompt,
    kind: Segment["kind"],
    from: Take,
    after: Promise<Shot | null>,
    writes: FileWrite[],
    spans: Spans,
    // Agent only: the commands subagents ran for the prompt.
    commands: Command[] = [],
  ): Promise<Segment> => {
    const since = from.base?.at ?? from.at
    const ours = owned.filter((one) => one.to >= since)
    const calling = opened.then((snapshots) => (snapshots ? callsByFile(snapshots, since) : new Map<string, Touch[]>()))
    // After the segment's end, and after the prompt's segments before it.
    const outsideFiles = prompt.outsideDone.then(async () => {
      const [snapshots, calls] = await Promise.all([opened, calling, after])
      return snapshots
        ? outsideOf(prompt, snapshots, writes, { since, spans, calls })
        : { outside: [], outsideKept: [], yours: [], unsure: [] }
    })
    prompt.outsideDone = outsideFiles.catch(() => {})
    const [snapshots, before, end, files] = await Promise.all([opened, from.point, after, outsideFiles])
    const paths = writes.flatMap(({ file, kind: writeKind }) => {
      const path = snapshots ? inRoot(snapshots.root, file) : null
      return path === null ? [] : [{ path, kind: writeKind }]
    })
    let changes = snapshots && before && end ? await snapshots.changes(before.tree, end.tree) : []
    const touched = new Set(paths.map((write) => write.path))
    let beside: Change[] = []
    if (kind === "agent") {
      beside = changes.filter(({ path, status }) => {
        const maybe = snapshots && !touched.has(path) ? commandsOn(commands, path) : []
        if (!snapshots || maybe.length === 0) return false
        const at = status === "D" ? null : writtenAt(join(snapshots.root, path), since)
        // Files have finer times than the clock.
        if (ours.some((one) => one.paths.has(path) && (at === null || at <= one.to + 1))) return false
        const file = { calls: [], commands: maybe, hooks: [], start: since, before: undefined, after: undefined, at }
        return otherHand(file) !== "yours"
      })
      changes = changes.filter((change) => touched.has(change.path))
    }
    let base: Segment["base"] = null
    const earlier = from.base ? await from.base.point : null
    if (from.base && earlier && snapshots && before && end) {
      const candidates = (await snapshots.changes(earlier.tree, before.tree)).flatMap((change) =>
        touched.has(change.path) ? [change.path] : [],
      )
      // Only where the agent's own first call found the file as the base holds it; a change of the user's in the gap
      // stays out of the turn.
      const held = await snapshots.entries(earlier.tree, candidates)
      const moved = new Set(
        candidates.filter((path) => {
          const first = writes.find((write) => inRoot(snapshots.root, write.file) === path)
          const found = first?.main ? originals.get(beforeKey(first.id, first.file)) : undefined
          const entry = held.get(path)
          if (found === undefined) return false
          if (found === null) return entry === undefined
          return entry !== undefined && (entry.sha.length === 64 ? found.sha256 : found.sha1) === entry.sha
        }),
      )
      if (moved.size > 0) {
        const fromBase = await snapshots.changes(earlier.tree, end.tree)
        changes = [
          ...changes.filter((change) => !moved.has(change.path)),
          ...fromBase.filter((change) => moved.has(change.path)),
        ]
        base = { before: bare(earlier), beforeAt: from.base.at, paths: [...moved] }
      }
    }
    const called = await calling
    // Without what its calls told as they ran, the preview holds an agent segment's files against the chat.
    const judged = kind === "agent" && changes.every(({ path }) => called.has(path))
    const hands =
      (kind === "turn" || judged) && snapshots && before && end
        ? await otherHands(snapshots, { before, end, since, changes, spans, calls: called })
        : { yours: [], unsure: [], others: [] }
    const quiet = called.size === 0 && spans.commands.length === 0 && spans.hooks.length === 0
    const unheld = kind === "turn" && before && end && !quiet ? changedUnheld(before, end, changes) : []
    // A rewind leaves these alone, as it does what changed between two turns.
    const others = new Set(hands.others.filter((path) => !touched.has(path)))
    changes = changes.filter((change) => !others.has(change.path))
    const modes: Record<string, number> = {}
    for (const { path } of [...changes, ...beside]) {
      const mode = (base?.paths.includes(path) ? earlier : before)?.modes?.get(path)
      if (mode !== undefined) modes[path] = mode
    }
    return {
      kind,
      before: before && bare(before),
      beforeAt: from.at,
      after: end && bare(end),
      changes,
      beside: beside.length > 0 ? beside : undefined,
      writes: paths,
      base,
      outside: files.outside,
      outsideKept: files.outsideKept,
      modes,
      yours: [...hands.yours.filter((path) => !others.has(path)), ...files.yours],
      unsure: [...hands.unsure, ...files.unsure, ...beside.map((change) => change.path)],
      unheld,
      judged: judged || undefined,
    }
  }

  const record = (prompt: Prompt) => {
    writing = writing
      .then(async () => {
        const snapshots = await opened
        if (!snapshots) return
        // Most commands of a subagent change no file.
        const segments = (await Promise.all(prompt.segments)).filter(
          (one) =>
            one.kind !== "agent" || one.beside || one.writes.length + one.outside.length + one.outsideKept.length,
        )
        const latestAfter: Record<string, string> = {}
        for (const { after, changes } of segments)
          for (const { path } of changes) if (after) latestAfter[path] = after.id
        const moved = await prompt.moved
        const manifest: Manifest = {
          uuid: prompt.uuid,
          sessionId: prompt.sessionId,
          sentAt: prompt.sentAt,
          segments,
          latest: latestAfter,
          shells: [...prompt.shells],
          ...(moved.length > 0 && { moved }),
        }
        writeManifest(snapshots.store, manifest)
        for (const part of segments)
          for (const point of [part.before, part.after, part.base?.before]) if (point) named.add(point.id)
        log.info("prompt manifest written", {
          uuid: prompt.uuid,
          segments: segments.map((part) => ({
            kind: part.kind,
            before: part.before?.id ?? null,
            after: part.after?.id ?? null,
            changes: part.changes.length,
            writes: part.writes.length,
          })),
          shells: manifest.shells.length,
        })
      })
      .catch((error: unknown) => log.warn("prompt manifest not written", { uuid: prompt.uuid, error: String(error) }))
  }

  return {
    snapshots: opened,

    offReason: () => reason,

    async before(uuid, sessionId, session) {
      const beforeAt = Date.now()
      // The check runs once the take starts, after `taking` and `prompt` are set.
      const taking: Promise<Shot | null> = take(() => prompt.current.before !== taking || !open.has(uuid))
      const prompt: Prompt = {
        uuid,
        sessionId,
        session: session.state,
        sentAt: beforeAt,
        out: false,
        segments: [],
        current: { before: taking, beforeAt, from: null, own: true },
        shells: new Set(),
        outsideBefore: new Map(),
        outsideDone: Promise.resolve(),
        moved: opened.then((snapshots) =>
          (snapshots ? olderPrompts(session.state, snapshots.store) : []).map((item) => item.uuid),
        ),
      }
      open.set(uuid, prompt)
      // A turn that ends meanwhile gives the prompt that turn's after as its before, which is then waited for.
      const deadline = beforeAt + BEFORE_CAP_MS
      let waited = prompt.current.before
      while (true) {
        // oxlint-disable-next-line no-await-in-loop -- each wait depends on what the one before found
        const point = await within(waited, Math.max(0, deadline - Date.now()))
        // A turn's after stays the before even when it comes late; only the prompt's own take is given up.
        if (point === undefined && prompt.current.before === waited && prompt.current.own) {
          log.warn("prompt sent before its snapshot", { uuid, ms: BEFORE_CAP_MS })
          discard(waited)
          prompt.current = { ...prompt.current, before: Promise.resolve(null), own: false }
        }
        if (point === undefined || prompt.current.before === waited) break
        waited = prompt.current.before
      }
      prompt.sentAt = Date.now()
      prompt.out = true
    },

    drop(uuid) {
      const prompt = open.get(uuid)
      if (prompt) abandon(prompt)
    },

    async asked(id, writes) {
      await Promise.all(
        writes.map(async (file) => {
          // The answer does not wait for the store to open; a file found inside the root afterwards is let go.
          if (root !== null && inRoot(root, file) !== null) return
          const key = beforeKey(id, file)
          befores.set(key, await readBefore(file))
          void opened.then((snapshots) => {
            if (!snapshots || inRoot(snapshots.root, file) !== null) befores.delete(key)
          })
        }),
      )
      // It runs from now on, not from when it was asked for.
      const call = ran.get(id)
      if (call) call.from = Date.now()
    },

    async stop() {
      stopped = true
      await Promise.race([Promise.all(running), Bun.sleep(STOP_WAIT_MS)])
      await writing
      const snapshots = await opened
      const stray = [...ids].filter((id) => !named.has(id))
      if (!snapshots || stray.length === 0) return
      await Promise.all(stray.map((id) => snapshots.drop(id).catch(() => {})))
      log.info("snapshots no manifest names dropped", { count: stray.length })
    },

    async settle() {
      if (followers.some((follower) => follower.waiting())) void take()
      await Promise.all([writing, importing])
    },

    adopt(sessionId, backups) {
      importing = importing.then(async () => {
        const snapshots = await opened
        if (snapshots) await importBackups(snapshots, sessionId, backups)
      })
    },

    snapshot: () => take(),

    helper(session, helper, asker) {
      const follower = followers.find((one) => one.state === session.state)
      if (!follower) return
      const { state } = helper
      follower.helpers.push(state)
      createRoot(() => createEffect(on([() => state.turn, () => state.status], () => endCalls(state), { defer: true })))
      helper.onTool((event) => {
        if (!followers.includes(follower)) return
        toolRan(event, helper.state, asker())
        if (event.type !== "tool.end" || event.status !== "done") return
        const at = Date.now()
        const uuid = asker()
        for (const { path, change } of event.files) {
          const write = {
            id: event.id,
            file: path,
            kind: change === "create" ? "create" : "update",
            main: false,
          } as const
          follower.helped.push({ uuid, write, at })
        }
      })
    },

    async running(uuid) {
      await writing
      const prompt = open.get(uuid)
      if (!prompt?.out) return undefined
      const point = await prompt.current.before
      return point && bare(point)
    },

    async add(uuid, back) {
      const snapshots = await opened
      if (!snapshots) return false
      const ours = followers.flatMap((follower) => follower.closed.get(uuid) ?? [])[0]
      if (ours) {
        ours.segments.push(Promise.resolve(back))
        record(ours)
      } else
        writing = writing
          .then(() => {
            const manifest = readManifest(snapshots.store, uuid)
            if (!manifest) return
            writeManifest(snapshots.store, { ...manifest, segments: [...manifest.segments, back] })
            for (const point of [back.before, back.after]) if (point) named.add(point.id)
          })
          .catch((error: unknown) => log.warn("prompt manifest not written", { uuid, error: String(error) }))
      await writing
      const written = readManifest(snapshots.store, uuid)?.segments ?? []
      return written.some((part) => part.before !== null && part.before.id === back.before?.id)
    },

    release: discard,

    own(paths) {
      const one = { paths: new Set(paths), to: Infinity }
      owned.push(one)
      return () => {
        one.to = Date.now()
      }
    },

    keep(names) {
      for (const id of names) named.add(id)
    },

    follow(session, source) {
      const state = session.state
      session.onFileOriginal((toolUseId, path, original) => {
        const bytes = original === null ? null : Buffer.from(original)
        originals.set(
          beforeKey(toolUseId, path),
          bytes && { sha1: blobId(bytes, ""), sha256: blobId(bytes, "0".repeat(64)) },
        )
      })
      session.onTool((event) => toolRan(event, state))
      followed.set(session, source)
      noteOpen()
      // Prompts whose first turn ended, and the latest of them, which a turn the agent starts by itself goes on.
      const closed = new Map<string, Prompt>()
      let last: Prompt | null = null
      // Agent calls already counted: in a turn, or in an agent segment.
      const seen = new Set<ItemId>()

      // The agent calls made since the last take belong to no turn: each prompt that started their agent gets them
      // as a segment from that take to this one.
      const unseen = () => agentWrites(state).filter((call) => !seen.has(call.id) && closed.has(call.uuid))
      // When the turn that runs began. What a subagent in a chat of its own writes from then on is in its segment.
      const turnFrom = () =>
        Math.min(
          ...[...open.values()].flatMap((prompt) =>
            prompt.session === state && prompt.out ? [prompt.current.beforeAt] : [],
          ),
        )
      const spansNow = (): Spans => {
        const now = Date.now()
        return {
          commands: commandSpans([state, ...follower.helpers], ran.values()),
          hooks: hooks.map(({ from, to }) => ({ from, to: to ?? now })),
        }
      }
      // The commands subagents ran since the last take while no turn did, by the prompt that asked for their work.
      const commanded = (): Map<string, Command[]> => {
        const byPrompt = new Map<string, Command[]>()
        const since = latest?.at ?? Infinity
        if (closed.size === 0 || since >= turnFrom()) return byPrompt
        const inside = agentCalls(state)
        for (const call of ran.values()) {
          const helps = follower.helpers.includes(call.session)
          const uuid = helps ? call.asker : call.session === state ? inside.get(call.id) : undefined
          if (!helps && uuid === undefined) continue
          const prompt = uuid !== undefined && closed.has(uuid) ? uuid : (last?.uuid ?? "")
          const spans = commandSpans([], [call]).filter((span) => span.to >= since)
          if (spans.length > 0) byPrompt.set(prompt, [...(byPrompt.get(prompt) ?? []), ...spans])
        }
        return byPrompt
      }
      const close = (after: Take) => {
        const commands = commanded()
        const found = agentWrites(state).filter((call) => !seen.has(call.id))
        for (const call of found) seen.add(call.id)
        const begun = turnFrom()
        const helped = follower.helped.filter((one) => one.at < begun)
        follower.helped = follower.helped.filter((one) => one.at >= begun)
        const own = helped.map(({ uuid, write }) => ({
          uuid: uuid !== undefined && closed.has(uuid) ? uuid : (last?.uuid ?? ""),
          write,
        }))
        const byPrompt = Map.groupBy(
          [...found, ...own].filter((call) => closed.has(call.uuid)),
          (call) => call.uuid,
        )
        if (byPrompt.size + commands.size === 0 || !latest) return false
        const from = latest
        kept.add(from.point)
        const spans = spansNow()
        for (const uuid of new Set([...byPrompt.keys(), ...commands.keys()])) {
          const calls = byPrompt.get(uuid) ?? []
          const prompt = closed.get(uuid)
          if (!prompt) continue
          prompt.segments.push(
            segment(
              prompt,
              "agent",
              from,
              after.point,
              calls.map((call) => call.write),
              spans,
              commands.get(uuid),
            ),
          )
          record(prompt)
        }
        return true
      }
      const follower: Follower = {
        state,
        waiting: () =>
          unseen().length > 0 ||
          commanded().size > 0 ||
          (closed.size > 0 && follower.helped.some((one) => one.at < turnFrom())),
        close,
        closed,
        helpers: [],
        helped: [],
      }
      followers.push(follower)

      const turnEnded = () => {
        endCalls(state)
        noteOpen()
        for (const call of agentWrites(state)) seen.add(call.id)
        const at = promptsAt(state)
        const closing: Prompt[] = []
        const waiting: Prompt[] = []
        for (const prompt of open.values()) {
          if (prompt.session !== state) continue
          const index = at.get(prompt.uuid)
          const item = index === undefined ? undefined : state.byId[state.items[index] ?? ""]
          // Gone with a /clear, or never sent.
          if (item?.kind !== "user" || item.queue === "not sent") abandon(prompt)
          else if (item.queue === "queued" || !prompt.out) waiting.push(prompt)
          else closing.push(prompt)
        }
        if (closing.length === 0 && waiting.length === 0) return
        const now = Date.now()
        const spans = spansNow()
        const after = take()
        const helped = follower.helped.map((one) => one.write)
        if (closing.length > 0) follower.helped = []
        // A message that waited through this turn runs next, from the files as this turn left them.
        for (const prompt of waiting) {
          if (prompt.current.own) discard(prompt.current.before)
          prompt.current = { before: after, beforeAt: takenAt(), from: state.items.at(-1) ?? null, own: false }
        }
        for (const prompt of closing.toSorted((a, b) => a.sentAt - b.sentAt)) {
          open.delete(prompt.uuid)
          closed.set(prompt.uuid, prompt)
          last = prompt
          const { current } = prompt
          const start = at.get(prompt.uuid) ?? 0
          const from = Math.max(start, current.from === null ? -1 : state.items.indexOf(current.from))
          const writes = [...writesFrom(state, from + 1), ...helped]
          for (const shell of runningShells(state, start + 1)) prompt.shells.add(shell)
          const begin: Take = { point: current.before, at: current.beforeAt, base: current.base }
          prompt.segments.push(segment(prompt, "turn", begin, after, writes, spans))
          record(prompt)
        }
        // A call that was denied or failed never reaches a segment, so what was kept for it goes with the turn.
        const staleBefores = [...befores.keys()]
        const staleOriginals = [...originals.keys()]
        const staleCalls = [...ran].flatMap(([id, call]) => (call.to === null ? [] : [id]))
        const staleHooks = new Set(hooks)
        void Promise.allSettled(closing.flatMap((prompt) => prompt.segments)).then(() => {
          for (const id of staleBefores) befores.delete(id)
          for (const id of staleOriginals) originals.delete(id)
          for (const id of staleCalls) ran.delete(id)
          hooks = hooks.filter((hook) => !staleHooks.has(hook))
          for (const [path, list] of touches) {
            const later = list.filter((touch) => touch.to > now)
            if (later.length > 0) touches.set(path, later)
            else touches.delete(path)
          }
        })
      }

      // A turn the agent starts by itself goes on the last prompt as a segment of its own, from a snapshot taken now.
      const agentStarted = () => {
        if (!last || open.has(last.uuid) || !promptsAt(state).has(last.uuid)) return
        const base = latest && !discarded.has(latest.point) ? latest : undefined
        if (base) kept.add(base.point)
        last.current = {
          before: take(),
          beforeAt: takenAt(),
          from: state.items.at(-1) ?? null,
          own: true,
          base,
        }
        open.set(last.uuid, last)
      }

      return createRoot((dispose) => {
        createEffect(
          on(
            () => state.turn,
            (turn, previous) => {
              if (turn === "agent" && previous === null) agentStarted()
              else if (turn === null && previous) turnEnded()
            },
            { defer: true },
          ),
        )
        // Gone while no turn ran, its background agents with it.
        createEffect(
          on(
            () => state.status,
            () => endCalls(state),
            { defer: true },
          ),
        )
        // An earlier part of the conversation was read back.
        createEffect(on(() => state.items[0], noteOpen, { defer: true }))
        return () => {
          if (follower.waiting()) void take()
          for (const one of [state, ...follower.helpers]) endCalls(one, true)
          const index = followers.indexOf(follower)
          if (index !== -1) followers.splice(index, 1)
          followed.delete(session)
          noteOpen()
          dispose()
        }
      })
    },
  }
}
