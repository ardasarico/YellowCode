import { chatPaths, promptsOf, tracked } from "../rewind/preview.ts"
import { type Capture, type Outside, promptManifests, type Segment, shownChanges } from "../rewind/live-rewind.ts"
import { covers } from "../rewind/common.ts"
import { keepBytes, outsideNow } from "../rewind/outside.ts"
import type { Sides, Snapshots, TreeEntry } from "../rewind/snapshots.ts"
import { shownItems } from "../session/rewind.ts"
import type { ItemId, Session } from "../session/types.ts"
import { log } from "../log/log.ts"
import { wholeChat } from "./whole-chat.ts"
import { randomUUID } from "node:crypto"
import { existsSync, readFileSync } from "node:fs"
import { isAbsolute, join } from "node:path"
import { type ChangedFile, diffOf, type FileDiff, parseListing, type Totals, totals } from "./changed-file.ts"

// What the agent changed, by turn and in the whole session, from the snapshots a rewind uses: with every provider, also
// outside git.

export type Turn = {
  // More than one when messages were sent while it ran.
  prompts: ItemId[]
  at: number
  running: boolean
  // False when a snapshot is missing, so not all of its changes are known.
  tracked: boolean
  segments: Segment[]
}

export type TurnFile = ChangedFile & {
  // Whose work is in it besides the agent's: the user's or another window's, or perhaps, as a command ran then.
  by: "yours" | "unsure" | null
  // The user put it back; it is shown with what the turn had done.
  putBack: boolean
  // Two trees with the file's two sides.
  trees: { from: string; to: string } | null
  // Set for a file outside the project's root. Its lines are not counted, only shown.
  outside: Outside | null
}

// `notHeld`: files the agent wrote whose text is not kept, as git ignores them or they are too big.
export type TurnChanges = { files: TurnFile[]; notHeld: string[] }
export type SessionChanges = TurnChanges & { untracked: number }

// The snapshot of a turn that still runs. Names like it are also dropped when the rewind dialog opens (preview.ts).
const LOOK = "preview-"
const CACHED = 100

// Undefined: not known.
type Side = TreeEntry | null | undefined
type Path = { before: Side; after: Side; mixed: boolean }

export function createTurnReader(snapshots: Snapshots, capture: Capture) {
  const compared = new Map<string, ReturnType<Snapshots["compare"]>>()

  // Ended turns do not change, and the window asks for the same ones over and over.
  const compare = (files: ReadonlyMap<string, Sides>) => {
    const key = JSON.stringify([...files])
    const known = compared.get(key)
    if (known) return known
    const found = snapshots.compare(files)
    compared.set(key, found)
    for (const old of compared.keys()) if (compared.size > CACHED) compared.delete(old)
    found.catch(() => compared.delete(key))
    return found
  }

  const now = async () => {
    const id = `${LOOK}${randomUUID()}`
    const taken = await snapshots.take(id)
    await snapshots.drop(id).catch((error: unknown) => log.warn("snapshot not dropped", String(error)))
    return taken && { id: "", tree: taken.tree, unknown: taken.unknown }
  }

  // The turns whose prompts the chat shows, oldest first, with those from before it moved here. One that runs is
  // measured up to now, which takes a snapshot.
  async function turns(session: Session): Promise<Turn[]> {
    // What a background agent wrote since the last turn gets its segment.
    if (session.turn === null) await capture.settle()
    const chat = wholeChat(session, snapshots.store)
    const shown = new Set(shownItems(chat.items, chat.rewound))
    const prompts = promptsOf(chat).filter((item) => item.queue === null && !item.held && shown.has(item.id))
    const starts = new Map<ItemId, Segment["before"]>()
    if (session.turn !== null)
      for (const { id, uuid } of prompts) {
        // oxlint-disable-next-line no-await-in-loop -- only prompts of the running turn wait for anything
        const start = uuid === undefined ? undefined : await capture.running(uuid)
        if (start !== undefined) starts.set(id, start)
      }
    const end = [...starts.values()].some(Boolean) ? await now() : null
    const manifests = promptManifests(snapshots.store, prompts)
    const found: Turn[] = []
    for (const [index, prompt] of prompts.entries()) {
      const manifest = manifests[index] ?? null
      const start = starts.get(prompt.id)
      const running = start !== undefined
      const segments = [...(manifest?.segments ?? [])]
      if (start && end) {
        // oxlint-disable-next-line no-await-in-loop
        const changes = await snapshots.changes(start.tree, end.tree)
        const last = { before: start, beforeAt: Date.now(), after: end, changes, writes: [], base: null }
        segments.push({ kind: "turn", ...last, outside: [], outsideKept: [] })
      }
      const known = running ? Boolean(start && end) && (manifest === null || tracked(manifest)) : tracked(manifest)
      const turn: Turn = {
        prompts: [prompt.id],
        at: manifest?.sentAt ?? 0,
        running,
        tracked: known,
        segments,
      }
      const previous = found.at(-1)
      if (previous && sameTurn(previous, turn)) {
        previous.prompts.push(prompt.id)
        previous.segments.push(...segments)
        previous.tracked &&= known
      } else found.push(turn)
    }
    return found
  }

  // Each path the segments changed with what it held before the first and after the last of them.
  async function pathsOf(all: readonly Segment[]): Promise<Map<string, Path>> {
    const segments = inOrder(all)
    const pairs: [string, string][] = []
    const pair = (from: string, to: string) => pairs.push([from, to]) - 1
    const read = segments.flatMap((segment) => {
      const { before, after, base } = segment
      if (!before || shownChanges(segment).length === 0) return []
      if (segment.kind === "imported") return [{ segment, main: pair(snapshots.emptyTree, before.tree), based: -1 }]
      if (!after) return []
      return [{ segment, main: pair(before.tree, after.tree), based: base ? pair(base.before.tree, after.tree) : -1 }]
    })
    const sides = await snapshots.sides(pairs)
    const found = new Map<string, Path>()
    let previous: Segment | undefined
    for (const { segment, main, based } of read) {
      for (const { path } of shownChanges(segment)) {
        const own = segment.base?.paths.includes(path) ? based : main
        const at = segment.kind === "imported" ? importedSides(segment, sides[main], path) : sides[own]?.get(path)
        if (!at) continue
        const seen = found.get(path)
        // Messages sent while a turn ran start inside it, so their before says nothing about what came in between.
        const between = seen && segment.kind !== "back" && !(previous && sameEnd(previous, segment))
        const changed =
          between && at.before !== undefined && seen.after !== undefined && at.before?.sha !== seen.after?.sha
        found.set(path, {
          before: seen ? seen.before : at.before,
          after: at.after,
          mixed: (seen?.mixed ?? false) || changed === true,
        })
      }
      previous = segment
    }
    return found
  }

  async function changesOf(segments: readonly Segment[], back: ReadonlySet<string>): Promise<TurnChanges> {
    const paths = await pathsOf(segments)
    // One blob that is gone (the project's git dropped it) would stop the comparison of all.
    const wanted = [...paths.values()].flatMap(({ before, after }) => [before, after])
    const blobs = wanted.flatMap((side) => (side && side.mode !== "160000" ? [side.sha] : []))
    const missing = await snapshots.missing(blobs)
    const readable = (side: Side): side is TreeEntry | null =>
      side !== undefined && (side === null || !missing.has(side.sha))
    const known = new Map<string, Sides>()
    const files: ChangedFile[] = []
    for (const [path, { before, after }] of paths) {
      if (readable(before) && readable(after)) {
        if (before?.sha !== after?.sha || before?.mode !== after?.mode) known.set(path, { before, after })
      } else {
        const status = before === null ? "added" : after === null ? "deleted" : "changed"
        files.push({ path, from: null, status, plus: null, minus: null, what: "unknown" })
      }
    }
    const trees = known.size > 0 ? await compare(known) : null
    if (trees) files.push(...parseListing(trees.listing))

    const yours = new Set(segments.flatMap((segment) => segment.yours ?? []))
    const unsure = new Set(segments.flatMap((segment) => segment.unsure ?? []))
    const by = (path: string): TurnFile["by"] =>
      yours.has(path) || paths.get(path)?.mixed ? "yours" : unsure.has(path) ? "unsure" : null
    const inside = files.map((file) =>
      Object.assign(file, {
        by: by(file.path) ?? (file.from === null ? null : by(file.from)),
        putBack: back.has(file.path),
        trees: trees && { from: trees.from, to: trees.to },
        outside: null,
      }),
    )
    const outer = outsideOf(segments).map((outside): TurnFile => ({
      path: outside.path,
      from: null,
      status: outside.before === null ? "added" : outside.after === null ? "deleted" : "changed",
      plus: null,
      minus: null,
      what: "text",
      by: by(outside.path),
      putBack: back.has(outside.path),
      trees: null,
      outside,
    }))
    return {
      files: [...inside, ...outer].toSorted((a, b) => (a.path < b.path ? -1 : 1)),
      notHeld: await notHeld(segments, paths),
    }
  }

  // Files the calls wrote that no snapshot holds, and big ones or permissions that changed.
  async function notHeld(segments: readonly Segment[], paths: ReadonlyMap<string, Path>): Promise<string[]> {
    // One it made and removed again left nothing behind.
    const written = segments
      .flatMap((segment) => segment.writes)
      .filter(({ path, kind }) => kind === "update" || existsSync(join(snapshots.root, path)))
    const unseen = [...new Set(written.map((write) => write.path))].filter((path) => !paths.has(path))
    const last = segments.findLast((segment) => segment.after)?.after
    const held = last && unseen.length > 0 ? await snapshots.entries(last.tree, unseen) : new Map<string, TreeEntry>()
    const others = segments.flatMap((segment) => [...(segment.unheld ?? []), ...segment.outsideKept])
    return [...new Set([...unseen.filter((path) => !held.has(path)), ...others])].filter((path) => !paths.has(path))
  }

  const ofTurn = (all: readonly Turn[], turn: Turn) =>
    changesOf(
      turn.segments.filter((segment) => segment.kind !== "back"),
      putBackPaths(all),
    )

  // The files as the session left them. One that was put back to what it held before the session shows what it had been.
  async function ofSession(all: readonly Turn[]): Promise<SessionChanges> {
    const segments = all.flatMap((turn) => turn.segments)
    const back = putBackPaths(all)
    const net = await changesOf(segments, new Set())
    const still = new Set(net.files.flatMap((file) => [file.path, ...(file.from === null ? [] : [file.from])]))
    const gone = new Set([...back].filter((path) => !still.has(path)))
    const untracked = all.filter((turn) => !turn.tracked).length
    if (gone.size === 0) return { ...net, untracked }
    const agent = segments.filter((segment) => segment.kind !== "back")
    const undone = await changesOf(agent, gone)
    const files = [...net.files, ...undone.files.filter((file) => file.putBack)]
    return { ...undone, files: files.toSorted((a, b) => (a.path < b.path ? -1 : 1)), untracked }
  }

  return {
    turns,
    ofTurn,
    ofSession,

    // For the turn's end row: without the files only someone else changed. Mostly from the manifest alone, so a long
    // session that opens again runs no git for it.
    async summary(turn: Turn): Promise<Totals> {
      const agent = turn.segments.filter((segment) => segment.kind !== "back")
      const written = new Set(agent.flatMap((segment) => segment.writes.map((write) => write.path)))
      const yours = agent.flatMap((segment) => segment.yours ?? []).filter((path) => !isAbsolute(path))
      const foreign = new Set(yours.filter((path) => !written.has(path)))
      const changing = agent.flatMap((segment) => {
        const changes = shownChanges(segment).filter((change) => !foreign.has(change.path))
        return changes.length > 0 ? [{ ...segment, changes }] : []
      })
      const statuses = new Set(changing.flatMap((segment) => segment.changes.map((change) => change.status)))
      const outer = outsideOf(agent).length
      // Several segments may change one file, and a file added and one deleted may be a rename.
      const exact = changing.length > 1 || (statuses.has("A") && statuses.has("D"))
      const changes = exact ? await changesOf(agent, new Set()).catch(() => null) : null
      if (changes) return totals(changes.files.filter((file) => !foreign.has(file.path)))
      const known = totals(changing.flatMap((segment) => segment.changes))
      return { ...known, files: known.files + outer }
    },

    // Null when its text is not there any more.
    async diff(file: TurnFile): Promise<FileDiff | null> {
      try {
        if (file.outside) return await outsideDiff(file.outside)
        if (file.what === "unknown" || !file.trees) return null
        const paths = [file.path, ...(file.from === null ? [] : [file.from])]
        return diffOf(await snapshots.patch(file.trees.from, file.trees.to, paths))
      } catch (error) {
        log.warn("diff not read", String(error))
        // The trees are under no ref, so they may have been pruned.
        compared.clear()
        return null
      }
    },

    shown: (session: Session, cwd: string) => chatPaths(snapshots.root, session.info?.cwd || cwd),
  }

  // What a file outside the root holds now is only stored to compare it, and only while it is what the turn left.
  async function outsideDiff({ path, before, after }: Outside): Promise<FileDiff | null> {
    if (after !== null) {
      if ((await outsideNow(snapshots.store, path)) !== after) return null
      if ((await keepBytes(snapshots.store, readFileSync(path))) !== after) return null
    }
    const { from, to } = await snapshots.compare(
      new Map([["file", { before: plainEntry(before), after: plainEntry(after) }]]),
    )
    return diffOf(await snapshots.patch(from, to, ["file"]))
  }
}

const plainEntry = (sha: string | null) => (sha === null ? null : { mode: "100644", sha })

// By time: an agent may write for an earlier prompt after later turns.
const inOrder = (segments: readonly Segment[]) => segments.toSorted((a, b) => a.beforeAt - b.beforeAt)

// Whether both segments ended with the same turn, as those of messages sent while it ran do.
const sameEnd = (a: Segment, b: Segment) => a.after !== null && a.after.id !== "" && a.after.id === b.after?.id

function sameTurn(a: Turn, b: Turn): boolean {
  if (a.running && b.running) return true
  return a.segments.some((one) => one.kind === "turn" && b.segments.some((other) => sameEnd(one, other)))
}

function importedSides(segment: Segment, before: ReadonlyMap<string, Sides> | undefined, path: string) {
  const held = before?.get(path)?.after ?? null
  const left = segment.left?.[path]
  return {
    before: segment.before && covers(segment.before.unknown, path) ? undefined : held,
    after: left === undefined ? undefined : { mode: held?.mode ?? "100644", sha: left },
  }
}

// The files whose last change was that the user put them back.
function putBackPaths(all: readonly Turn[]): Set<string> {
  const found = new Set<string>()
  for (const segment of inOrder(all.flatMap((turn) => turn.segments)))
    for (const { path } of [...shownChanges(segment), ...segment.outside])
      if (segment.kind === "back" && !segment.undo) found.add(path)
      else found.delete(path)
  return found
}

// Files outside the root, from before the first of the segments to after the last.
function outsideOf(segments: readonly Segment[]): Outside[] {
  const files = new Map<string, Outside>()
  for (const file of inOrder(segments).flatMap((segment) => segment.outside)) {
    const first = files.get(file.path)
    files.set(file.path, first ? { ...first, after: file.after } : file)
  }
  return [...files.values()].filter((file) => file.before !== file.after)
}
