import { randomUUID } from "node:crypto"
import { log } from "../log/log.ts"
import { onlyPaths, type RewindDry, rewindPoints, type Rewound, undone } from "../session/rewind.ts"
import type { ItemId, Session } from "../session/types.ts"
import { covers, startOf } from "./common.ts"
import { tildePath } from "../files.ts"
import { type Capture, type Point, promptManifests, type Shot } from "./live-rewind.ts"
import { type OutsideFile, restoreOutside, undoOutside } from "./outside.ts"
import { blobOf, chatPaths, checkRewind, type Pending, promptsOf, tracked } from "./preview.ts"
import { leftRecords, removeRecord, type SavedRedo, writeRecord } from "./record.ts"
import { applyRestore, planRestore } from "./restore.ts"
import type { Snapshots, TreeEntry } from "./snapshots.ts"

// `paths` are what changed, as the chat names them; `kept` what stayed as it was although a rewind would change it.
// "changed": it would lose work of the user's that was not `seen`; nothing was written.
// `which` says whether a rewind's own prompt or a later one was not tracked; none when nothing is tracked here.
export type FilesOutcome =
  | { kind: "untracked"; which?: "this" | "later" }
  | { kind: "failed"; reason: string }
  | ({ kind: "changed" } & RewindDry)
  | { kind: "done"; paths: string[]; kept: string[] }

// A rewind or /redo that ended with its process, so only some of `paths` changed. `at` is when it started.
export type Unfinished = { id: string; what: "rewind" | "redo"; at: number; paths: string[] }

export type FileRewind = {
  // Enter: puts back the files the prompts from `userId` on changed. Nothing is touched unless it is "done". `seen` is
  // the user's go-ahead: the files of RewindDry.edited they were shown and agreed to lose.
  rewind(session: Session, userId: ItemId, seen: ReadonlySet<string>): Promise<FilesOutcome>
  // /redo: brings back what the rewinds since the last send changed; "untracked" when they changed nothing.
  redo(session: Session): Promise<FilesOutcome>
  // The rewinds are final (the next send): their snapshots go.
  release(): void
  // The session is left with its rewinds: what /redo needs stays on disk until it is opened again.
  park(): void
  // A session opened again: takes up the rewind it was left with. "earlier" when the prompt it went back to is not read
  // back yet; null when there is none, or the conversation went on since.
  adopt(session: Session): Promise<Rewound | "earlier" | null>
  // At quit: parked, once a rewind still running is through.
  stop(): Promise<void>
  // Restores that were cut off, in this project.
  unfinished(): Promise<Unfinished[]>
  // Brings the files back to before the rewind that was cut off (or ends the /redo that was), or only forgets it.
  settleUnfinished(id: string, how: "put back" | "forget"): Promise<FilesOutcome>
  // Why a rewind of the session's files cannot start now, before anything else is done for it; null when it can.
  refused(session: Session): string | null
  // What the session's rewinds since the last send changed, for the next preview.
  pending(session: Session): Pending | null
}

// `point` is null for a snapshot an earlier process took, whose ref pruning takes away.
type Held = { point: Promise<Shot | null> | null; taken: Point; modes: Shot["modes"]; at: number }

// One rewind since the last send: R, taken just before it, and R_after, null when that take failed.
type Done = { safety: Held; after: Held | null }

type Doing = NonNullable<SavedRedo["doing"]>

// What /redo needs. Each path goes back to its bytes in the R of the rewind `source` names (the first one unless
// something changed the path between two rewinds), over what the latest R_after holds.
type Rewinds = {
  id: string
  // Null for a restore that was cut off, which belongs to no open session.
  session: Session | null
  sessionId: string | null
  // The latest rewind's prompt, and the uuids it is found by when the session is opened again.
  from: ItemId
  prompt: string
  newest: string
  shown: string[]
  done: Done[]
  paths: Set<string>
  source: Map<string, number>
  modes: Map<string, number>
  outside: Map<string, OutsideFile>
  doing: Doing | null
  left: SavedRedo["left"]
}

const lastAfter = (state: Rewinds) => state.done.findLast((one) => one.after)?.after ?? null

const newestSent = (session: Session) => promptsOf(session).findLast((item) => item.queue === null)?.uuid

type SavedPoint = SavedRedo["done"][number]["safety"]

const savedPoint = ({ taken: { id, tree, unknown }, at }: Held): SavedPoint => ({ id, tree, unknown, at })
const heldPoint = ({ at, ...taken }: SavedPoint): Held => ({ point: null, taken, modes: undefined, at })

function saved(state: Rewinds): SavedRedo {
  return {
    prompt: state.prompt,
    newest: state.newest,
    shown: state.shown,
    done: state.done.map((one) => ({ safety: savedPoint(one.safety), after: one.after && savedPoint(one.after) })),
    paths: [...state.paths].map((path) => ({
      path,
      source: state.source.get(path) ?? 0,
      mode: state.modes.get(path),
    })),
    outside: [...state.outside.values()],
    doing: state.doing,
    left: state.left,
  }
}

function loaded(id: string, sessionId: string | null, redo: SavedRedo, session: Session | null, from: ItemId): Rewinds {
  return {
    id,
    session,
    sessionId,
    from,
    prompt: redo.prompt,
    newest: redo.newest,
    shown: redo.shown,
    done: redo.done.map((one) => ({ safety: heldPoint(one.safety), after: one.after && heldPoint(one.after) })),
    paths: new Set(redo.paths.map((one) => one.path)),
    source: new Map(redo.paths.map((one) => [one.path, one.source])),
    modes: new Map(redo.paths.flatMap(({ path, mode }) => (mode === undefined ? [] : [[path, mode] as const]))),
    outside: new Map(redo.outside.map((file) => [file.path, file])),
    doing: redo.doing,
    left: redo.left,
  }
}

export function createFileRewind(capture: Capture | null, cwd: string): FileRewind {
  let rewinds: Rewinds | null = null
  let stopped = false
  let running: Promise<unknown> = Promise.resolve()
  let started: string | undefined

  const refsOf = (state: Rewinds) =>
    state.done.flatMap((one) => [one.safety.taken.id, ...(one.after ? [one.after.taken.id] : [])])

  // Also names the snapshots and stored blobs a pending /redo needs, so pruning leaves them alone.
  const save = (snapshots: Snapshots, state: Rewinds, pid: number | null = process.pid): boolean => {
    try {
      writeRecord(snapshots.store, {
        id: state.id,
        pid,
        started: pid === null ? "" : (started ??= startOf(pid)),
        sessionId: state.sessionId,
        createdAt: state.done[0]?.safety.at ?? Date.now(),
        refs: refsOf(state),
        blobs: [...state.outside.values()].flatMap((entry) => (entry.before ? [entry.before] : [])),
        redo: saved(state),
      })
      return true
    } catch (error) {
      log.warn("rewind record not written", String(error))
      return false
    }
  }

  const letGo = (one: Held) => {
    if (one.point) capture?.release(one.point)
  }

  const release = () => {
    const state = rewinds
    if (!state || !capture) return
    rewinds = null
    for (const { safety, after } of state.done) for (const one of [safety, after]) if (one) letGo(one)
    void capture.snapshots.then((snapshots) => {
      if (snapshots) removeRecord(snapshots.store, state.id)
    })
  }

  const park = async () => {
    const state = rewinds
    if (!state || !capture) return
    rewinds = null
    capture.keep(refsOf(state))
    const snapshots = await capture.snapshots
    if (snapshots) save(snapshots, state, null)
  }

  const hold = async (): Promise<Held | null> => {
    if (!capture) return null
    const at = Date.now()
    const point = capture.snapshot()
    const taken = await point.catch(() => null)
    return taken ? { point, taken, modes: taken.modes, at } : null
  }

  const pending = (session: Session): Pending | null => {
    if (!rewinds || rewinds.session !== session) return null
    const { paths, outside, from } = rewinds
    return { after: lastAfter(rewinds)?.taken ?? null, paths, outside, from }
  }

  // The state once a rewind took `safety`: its R is the target of every path new to the rewinds, and of every path
  // changed since the rewind before it (`between`).
  const withRewind = (state: Rewinds, safety: Held, paths: readonly string[], between: string[]): Rewinds => {
    const index = state.done.length
    const source = new Map(state.source)
    const modes = new Map(state.modes)
    const all = new Set([...state.paths, ...paths])
    const taking = [...paths.filter((path) => !source.has(path)), ...between.filter((path) => all.has(path))]
    for (const path of taking) {
      source.set(path, index)
      const mode = safety.modes?.get(path)
      if (mode === undefined) modes.delete(path)
      else modes.set(path, mode)
    }
    return { ...state, done: [...state.done, { safety, after: null }], paths: all, source, modes }
  }

  // Without its R_after, /redo could not tell the user's edits since the last rewind from what that rewind left.
  const refused = (session: Session) =>
    rewinds?.session === session && rewinds.done.at(-1)?.after === null
      ? "the last rewind left no snapshot; /redo or send first"
      : null

  const run = <T>(work: () => Promise<T>): Promise<T> => {
    const done = work()
    running = done.catch(() => {})
    return done
  }

  return {
    release,
    pending,
    refused,

    park() {
      void park()
    },

    async stop() {
      stopped = true
      await running
      await park()
    },

    rewind: (session, userId, seen) => run(() => rewindFiles(session, userId, seen)),

    redo: (session) =>
      run(async () => {
        const state = rewinds
        if (!capture || !state || state.session !== session) return { kind: "untracked" }
        try {
          const outcome = await redoFiles(state, " (changed after the rewind)")
          // One that failed can be tried again.
          if (outcome.kind === "done") release()
          return outcome
        } catch (error) {
          log.warn("redo restore failed", String(error))
          return { kind: "failed", reason: "couldn't read the snapshots" }
        }
      }),

    async adopt(session) {
      const snapshots = await capture?.snapshots
      const newest = newestSent(session)
      if (!snapshots || rewinds || newest === undefined) return null
      const record = leftRecords(snapshots.store).find(({ redo }) => redo.newest === newest && redo.doing === null)
      if (!record) return null
      const points = rewindPoints(session, null)
      const prompts = promptsOf(session)
      const at = prompts.findIndex((item) => item.uuid === record.redo.prompt)
      const point = points[at]
      if (!point) return "earlier"
      // Messages typed while the session opened are no part of what the rewind hides.
      const waiting = prompts.findIndex((item, index) => index > at && item.queue === "queued")
      const until = waiting === -1 ? points.length : waiting
      const last = waiting === -1 ? undefined : session.items[session.items.indexOf(prompts[waiting]?.id ?? "") - 1]
      rewinds = loaded(record.id, record.sessionId, record.redo, session, point.userId)
      save(snapshots, rewinds)
      const files = onlyPaths(undone(points, at), record.redo.shown)
      return { userId: point.userId, prompts: until - at, files, keptFiles: false, last }
    },

    async unfinished() {
      const snapshots = await capture?.snapshots
      if (!snapshots) return []
      const shown = chatPaths(snapshots.root, cwd)
      return leftRecords(snapshots.store).flatMap(({ id, redo: { doing, outside } }) =>
        doing && id !== rewinds?.id
          ? [
              {
                id,
                what: doing.what,
                at: doing.at,
                paths: [...doing.files.map((file) => shown(file.path)), ...outside.map((file) => tildePath(file.path))],
              },
            ]
          : [],
      )
    },

    settleUnfinished: (id, how) =>
      run(async () => {
        const snapshots = await capture?.snapshots
        const record = snapshots && leftRecords(snapshots.store).find((one) => one.id === id)
        if (!snapshots || !record) return { kind: "untracked" }
        if (how === "forget") {
          removeRecord(snapshots.store, id)
          return { kind: "done", paths: [], kept: [] }
        }
        try {
          const outcome = await redoFiles(loaded(id, null, record.redo, null, ""))
          // One that failed can be tried again.
          if (outcome.kind === "done") removeRecord(snapshots.store, id)
          return outcome
        } catch (error) {
          log.warn("unfinished restore not put back", String(error))
          return { kind: "failed", reason: "couldn't read the snapshots" }
        }
      }),
  }

  async function rewindFiles(session: Session, userId: ItemId, seen: ReadonlySet<string>): Promise<FilesOutcome> {
    const snapshots = await capture?.snapshots
    if (!capture || !snapshots) return { kind: "untracked" }
    if (stopped) return { kind: "failed", reason: "YellowCode is closing" }
    if (rewinds && rewinds.session !== session) await park()
    await capture.settle()
    const reason = refused(session)
    if (reason) return { kind: "failed", reason }
    const previous = rewinds?.done.at(-1)
    const prompts = promptsOf(session)
    const at = prompts.findIndex((item) => item.id === userId)

    const safety = await hold()
    if (!safety) return { kind: "failed", reason: "couldn't take a snapshot" }
    const folder = session.info?.cwd || cwd
    const shown = chatPaths(snapshots.root, folder)
    try {
      const check = await checkRewind(snapshots, session, folder, at, safety.taken, pending(session))
      if (!check) {
        letGo(safety)
        const manifests = promptManifests(snapshots.store, prompts)
        const later = manifests[at]?.segments[0]?.before && tracked(manifests[at])
        return { kind: "untracked", which: later ? "later" : "this" }
      }
      const { paths, deletes, edited, unsure, stays } = check
      // The dialog may be out of date, so what it did not show stops the rewind here.
      if (edited.some((path) => !seen.has(path))) {
        letGo(safety)
        return { kind: "changed", paths, deletes, edited, unsure, stays }
      }
      const between = previous?.after
        ? (await snapshots.changes(previous.after.taken.tree, safety.taken.tree)).map((change) => change.path)
        : []
      const undo = await undoOutside(snapshots.store, check.outside)
      const first: Rewinds = rewinds ?? {
        id: randomUUID(),
        session,
        sessionId: null,
        from: userId,
        prompt: "",
        newest: "",
        shown: [],
        done: [],
        paths: new Set(),
        source: new Map(),
        modes: new Map(),
        outside: new Map(),
        doing: null,
        left: [],
      }
      const before = await snapshots.entries(safety.taken.tree, [...check.touched])
      const next: Rewinds = {
        ...withRewind(first, safety, check.all, between),
        sessionId: session.info?.id ?? null,
        from: userId,
        prompt: prompts[at]?.uuid ?? "",
        newest: newestSent(session) ?? "",
        shown: paths,
        outside: new Map(first.outside),
        doing: {
          what: "rewind",
          at: safety.at,
          files: check.plan.steps
            .filter((step) => check.touched.has(step.path))
            .map(({ path, target }) => ({ path, from: blobOf(before.get(path)), to: blobOf(target ?? undefined) })),
        },
      }
      for (const file of undo) {
        const earlier = next.outside.get(file.path)
        next.outside.set(file.path, earlier ? { ...file, before: earlier.before, mode: earlier.mode } : file)
      }
      if (!save(snapshots, next)) {
        letGo(safety)
        return { kind: "failed", reason: "couldn't save what /redo needs" }
      }

      rewinds = next
      const written = capture.own([...check.touched])
      const result = await applyRestore(check.plan).finally(written)
      const undoable = new Set(undo.map((file) => file.path))
      const moved = await restoreOutside(
        snapshots.store,
        check.outside.filter((file) => undoable.has(file.path)),
      )
      const still = [...check.outside.map((file) => file.path).filter((path) => !undoable.has(path)), ...moved.kept]
      for (const path of still) {
        const earlier = first.outside.get(path)
        if (earlier) next.outside.set(path, earlier)
        else next.outside.delete(path)
      }
      const last = next.done.at(-1)
      if (last) last.after = await hold()
      next.left = last?.after ? [] : (next.doing?.files ?? [])
      next.doing = null
      next.shown = [...[...result.restored, ...result.deleted].map(shown), ...moved.restored, ...moved.deleted]
      save(snapshots, next)
      return {
        kind: "done",
        paths: next.shown,
        kept: [...new Set([...result.kept.map((file) => shown(file.path)), ...still.map(tildePath), ...check.left])],
      }
    } catch (error) {
      log.warn("rewind restore failed", String(error))
      if (rewinds?.done.at(-1)?.safety !== safety) letGo(safety)
      return { kind: "failed", reason: "couldn't read the snapshots" }
    }
  }

  // `why` follows the name of a kept file that something changed.
  async function redoFiles(state: Rewinds, why = ""): Promise<FilesOutcome> {
    const snapshots = await capture?.snapshots
    if (!snapshots) return { kind: "failed", reason: "the snapshots are gone" }
    const after = lastAfter(state)
    const safety = await hold()
    if (!safety) return { kind: "failed", reason: "couldn't take a snapshot" }
    try {
      // Each path's target, from the R its source names; one the R could not read stays out, so it is kept.
      const files = new Map<string, TreeEntry | null>()
      const targetAts = new Map<string, number>()
      const bySource = Map.groupBy(state.paths, (path) => state.source.get(path) ?? 0)
      for (const [index, paths] of bySource) {
        const from = state.done[index]?.safety
        if (!from) continue
        // oxlint-disable-next-line no-await-in-loop -- one per rewind
        const entries = await snapshots.entries(from.taken.tree, paths)
        for (const path of paths) {
          targetAts.set(path, from.at)
          if (!covers(from.taken.unknown, path)) files.set(path, entries.get(path) ?? null)
        }
      }
      const all = [...state.paths]
      const now = await snapshots.entries(safety.taken.tree, all)
      const left = after ? await snapshots.entries(after.taken.tree, all) : null
      const halves = new Map((state.doing?.files ?? state.left).map((file) => [file.path, file]))
      // What is not as the rewinds left it changed since and is kept.
      const changed: string[] = []
      // Those of them a snapshot could read, so it is known that something changed them.
      const edited = new Set<string>()
      const paths: string[] = []
      const created: string[] = []
      const steps: Doing["files"] = []
      for (const path of all) {
        const is = blobOf(now.get(path))
        const target = files.get(path)
        const to = blobOf(target ?? undefined)
        const known = target !== undefined && !covers(safety.taken.unknown, path)
        if (known && is === to) continue
        const half = halves.get(path)
        // A path the latest rewind did not touch, with no snapshot after one before it, is as it was.
        if (!half && !left) continue
        const own = half ? is === half.from || is === half.to : is === blobOf(left?.get(path))
        if (!own || (!half && after && covers(after.taken.unknown, path))) {
          changed.push(path)
          if (!own && !covers(safety.taken.unknown, path)) edited.add(path)
          continue
        }
        paths.push(path)
        // Absent from its target and there after the rewinds: made after that R was taken.
        if (target === null) created.push(path)
        if (known) steps.push({ path, from: is, to })
      }
      const plan = await planRestore({
        snapshots,
        target: { files },
        targetAt: state.done[0]?.safety.at ?? 0,
        targetAts,
        modes: state.modes,
        safety: safety.taken,
        after: safety.taken,
        paths,
        created,
        writes: [],
      })
      state.doing = { what: "redo", at: safety.at, files: steps }
      save(snapshots, state)
      const written = capture?.own(paths)
      const result = await applyRestore(plan).finally(written)
      const moved = await restoreOutside(snapshots.store, [...state.outside.values()])
      const shown = chatPaths(snapshots.root, state.session?.info?.cwd || cwd)
      return {
        kind: "done",
        paths: [...[...result.restored, ...result.deleted].map(shown), ...moved.restored, ...moved.deleted],
        kept: [
          ...changed.map((path) => shown(path) + (edited.has(path) ? why : "")),
          ...result.kept.map((file) => shown(file.path)),
          ...moved.kept.map(tildePath),
        ],
      }
    } finally {
      letGo(safety)
    }
  }
}
