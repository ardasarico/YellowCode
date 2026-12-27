import { log } from "../log/log.ts"
import { covers } from "../rewind/common.ts"
import {
  type Capture,
  type Point,
  promptManifests,
  type Segment,
  type Shot,
  shownChanges,
} from "../rewind/live-rewind.ts"
import { type OutsideFile, restoreOutside, undoOutside } from "../rewind/outside.ts"
import { blobOf, chatPaths, checkRewind, promptsOf } from "../rewind/preview.ts"
import { applyRestore, createdIn, planRestore, type RestorePlan } from "../rewind/restore.ts"
import type { Snapshots } from "../rewind/snapshots.ts"
import type { ItemId, Session } from "../session/types.ts"
import { wholeChat } from "./whole-chat.ts"

// Puts one file back to what it held before a turn, with the checks of a rewind, and brings it back again. Each is noted
// as a segment of the newest prompt, so a later rewind does not take it for an edit of the user's.

// What stops it until the user agrees: files with work of someone other than the agent, or perhaps, as a command ran
// while they changed, as the chat names them, and how many later prompts changed the file, whose changes go too.
export type Losing = { edited: string[]; unsure: string[]; later: number }

export type PutBack =
  // The prompt or a later one has no full snapshots.
  | { kind: "untracked" }
  | { kind: "failed"; reason: string }
  // Nothing was written.
  | ({ kind: "asks" } & Losing)
  // The file stays as it is.
  | { kind: "kept"; reason: string }
  // `undoable`: it can be brought back again.
  | { kind: "done"; paths: string[]; undoable: boolean }

type Work = { plan: RestorePlan; outside: OutsideFile[]; undo: boolean }

// `outside` brings back the files outside the root.
type Moved = { inside: string[]; outside: OutsideFile[] }
type Noted = { safety: Shot; beforeAt: number; undo: boolean } & Moved

const NOTHING: Losing = { edited: [], unsure: [], later: 0 }

// Why it cannot start; the agent would write at the same time, and /redo needs the files as the rewind left them.
const refused = (session: Session): string | null =>
  session.turn !== null
    ? "wait until the turn ends"
    : session.rewound !== null
      ? "a rewind is open; /redo or send first"
      : null

const newestOf = (session: Session) => promptsOf(session).findLast((item) => item.queue === null)?.uuid

// The files as they were are in the safety snapshot, or stored by undoOutside.
const write = async (
  snapshots: Snapshots,
  { plan, outside }: Work,
  writing: () => void,
): Promise<Moved | { reason: string }> => {
  const undo = await undoOutside(snapshots.store, outside)
  writing()
  const result = await applyRestore(plan)
  const kept = new Set(undo.map((file) => file.path))
  const moved = await restoreOutside(
    snapshots.store,
    outside.filter((file) => kept.has(file.path)),
  )
  const outer = new Set([...moved.restored, ...moved.deleted])
  const inside = [...result.restored, ...result.deleted]
  if (inside.length + outer.size === 0) return { reason: result.kept[0]?.reason ?? "it changed since" }
  return { inside, outside: undo.filter((file) => outer.has(file.path)) }
}

const bare = ({ id, tree, unknown }: Point): Point => ({ id, tree, unknown })

export function createPutBack(capture: Capture, cwd: string) {
  // One at a time: each starts from the files as the one before left them.
  let queue: Promise<unknown> = Promise.resolve()
  const inTurn = (work: () => Promise<PutBack>): Promise<PutBack> => {
    const next = queue.then(work).catch((error: unknown): PutBack => {
      log.warn("file not put back", String(error))
      return { kind: "failed", reason: "couldn't read the snapshots" }
    })
    queue = next
    return next
  }

  // Works from a snapshot taken now, which stays only when something was put back.
  const withSafety = async (
    session: Session,
    work: (snapshots: Snapshots, safety: Shot, chat: Session) => Promise<PutBack | Work>,
  ): Promise<PutBack> => {
    const snapshots = await capture.snapshots
    if (!snapshots) return { kind: "untracked" }
    const chat = wholeChat(session, snapshots.store)
    const newest = newestOf(chat)
    if (newest === undefined) return { kind: "untracked" }
    const reason = refused(session)
    if (reason) return { kind: "failed", reason }
    await capture.settle()
    const beforeAt = Date.now()
    const point = capture.snapshot()
    const safety = await point
    if (!safety) return { kind: "failed", reason: "couldn't take a snapshot" }
    let used = false
    try {
      const found = await work(snapshots, safety, chat)
      if ("kind" in found) return found
      const written = capture.own(found.plan.steps.map((step) => step.path))
      const done = await write(snapshots, found, () => (used = true)).finally(written)
      if ("reason" in done) {
        used = false
        return { kind: "kept", reason: done.reason }
      }
      const noted = await note(snapshots, newest, { safety, beforeAt, undo: found.undo, ...done }).catch(
        (error: unknown) => {
          log.warn("file put back is not noted", String(error))
          return "not noted" as const
        },
      )
      if (noted === "no change") {
        used = false
        return { kind: "kept", reason: "it is like that already" }
      }
      const shown = chatPaths(snapshots.root, session.info?.cwd || cwd)
      const paths = [...done.inside.map(shown), ...done.outside.map((file) => file.path)]
      return { kind: "done", paths, undoable: noted === "noted" }
    } finally {
      if (!used) capture.release(point)
    }
  }

  const note = async (
    snapshots: Snapshots,
    uuid: string,
    done: Noted,
  ): Promise<"noted" | "not noted" | "no change"> => {
    const { safety, beforeAt, undo, inside, outside } = done
    const point = capture.snapshot()
    const after = await point
    if (!after) return "not noted"
    const ours = new Set(inside)
    const changes = (await snapshots.changes(safety.tree, after.tree)).filter((change) => ours.has(change.path))
    if (changes.length + outside.length === 0) {
      capture.release(point)
      return "no change"
    }
    const modes: Record<string, number> = {}
    for (const { path } of changes) {
      const mode = safety.modes?.get(path)
      if (mode !== undefined) modes[path] = mode
    }
    const segment: Segment = {
      kind: "back",
      undo: undo || undefined,
      before: bare(safety),
      beforeAt,
      after: bare(after),
      changes,
      writes: [],
      base: null,
      outside,
      outsideKept: [],
      modes,
    }
    return (await capture.add(uuid, segment)) ? "noted" : "not noted"
  }

  return {
    refused,

    // `turn` holds the turn's prompts, and `paths` the file's as the turn names it, a renamed one's both.
    putBack: (session: Session, turn: readonly ItemId[], paths: readonly string[], agreed: Losing = NOTHING) =>
      inTurn(() =>
        withSafety(session, async (snapshots, safety, chat) => {
          const only = new Set(paths)
          const prompts = promptsOf(chat)
          const at = prompts.findIndex((item) => item.id === turn[0])
          const end = prompts.findLastIndex((item) => turn.includes(item.id))
          const check = await checkRewind(snapshots, chat, session.info?.cwd || cwd, at, safety, null, only)
          if (!check) return { kind: "untracked" }
          const later = promptManifests(snapshots.store, prompts.slice(end + 1)).filter((manifest) =>
            manifest?.segments.some(
              (segment) =>
                segment.kind !== "back" &&
                [...shownChanges(segment), ...segment.outside].some((file) => only.has(file.path)),
            ),
          ).length
          const { edited, unsure } = check
          const seen = new Set([...agreed.edited, ...agreed.unsure])
          // One the user knew as unsure has turned out to hold other work.
          const more = edited.some((path) => !agreed.edited.includes(path)) || unsure.some((path) => !seen.has(path))
          if (later > agreed.later || more) return { kind: "asks", edited, unsure, later }
          return { plan: check.plan, outside: check.outside, undo: false }
        }),
      ),

    // Brings back what putBack took from the file. "asks" when it changed since.
    bringBack: (session: Session, path: string, agreed: Losing = NOTHING) =>
      inTurn(() =>
        withSafety(session, async (snapshots, safety, chat) => {
          const segments = promptManifests(snapshots.store, promptsOf(chat)).flatMap((one) => one?.segments ?? [])
          const last = segments
            .toSorted((a, b) => a.beforeAt - b.beforeAt)
            .findLast((segment) => [...shownChanges(segment), ...segment.outside].some((file) => file.path === path))
          if (last?.kind !== "back" || last.undo || !last.before || !last.after)
            return { kind: "failed", reason: "the agent changed it since" }
          const { before, after } = last
          const names = last.changes.map((change) => change.path)
          const [was, left, now] = await Promise.all(
            [before, after, safety].map((point) => snapshots.entries(point.tree, names)),
          )
          const changed = names.filter(
            (name) => covers(safety.unknown, name) || blobOf(now?.get(name)) !== blobOf(left?.get(name)),
          )
          const edited = changed.map(chatPaths(snapshots.root, session.info?.cwd || cwd))
          if (edited.some((name) => !agreed.edited.includes(name)))
            return { kind: "asks", edited, later: 0, unsure: [] }
          const plan = await planRestore({
            snapshots,
            target: { files: new Map(names.map((name) => [name, was?.get(name) ?? null])) },
            targetAt: last.beforeAt,
            modes: new Map(Object.entries(last.modes ?? {})),
            safety,
            after: safety,
            paths: names,
            created: createdIn([last.changes]),
            writes: [],
          })
          return { plan, outside: last.outside, undo: true }
        }),
      ),
  }
}
