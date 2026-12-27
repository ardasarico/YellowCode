import { randomUUID } from "node:crypto"
import { existsSync, realpathSync } from "node:fs"
import { isAbsolute, join, relative } from "node:path"
import { log } from "../log/log.ts"
import type { RewindDry, RewindExtras, RewindPreview } from "../session/rewind.ts"
import type { ItemId, Session } from "../session/types.ts"
import { blobId, covers, inRoot, statAt } from "./common.ts"
import { tildePath } from "../files.ts"
import {
  type AgentWrite,
  agentWrites,
  type Capture,
  type Manifest,
  type Point,
  promptManifests,
  type Segment,
  shownChanges,
} from "./live-rewind.ts"
import { type OutsideFile, outsideNow, refsUnder, restoreOutside } from "./outside.ts"
import {
  applyRestore,
  createdIn,
  planRestore,
  type RestoreInput,
  type RestorePlan,
  type Target,
  type Write,
} from "./restore.ts"
import type { Snapshots, Taken, TreeEntry } from "./snapshots.ts"

const BLOB_MODES = new Set(["100644", "100755", "120000"])

export const promptsOf = (session: Session) =>
  session.items.flatMap((id) => {
    const item = session.byId[id]
    return item?.kind === "user" ? [item] : []
  })

export const blobOf = (entry: TreeEntry | undefined) => (entry && BLOB_MODES.has(entry.mode) ? entry.sha : null)

// Whether all the prompt changed is known. One that never went out changed nothing.
export const tracked = (manifest: Manifest | null) =>
  manifest !== null &&
  manifest.segments.every((segment) => segment.before && (segment.after || segment.kind === "imported"))

const imported = (manifest: Manifest | null) => manifest?.segments.some((segment) => segment.kind === "imported")

// An agent segment's after already holds an edit made while the agent ran, so the agent's own last call is the
// reference: it must have left what it says it left; a call that does not say cannot be checked.
function agentChanged(session: Session, last: AgentWrite | undefined, after: string | null): boolean {
  const call = last === undefined ? undefined : session.byId[last.id]
  const file = call?.kind === "tool" ? call.files.find((written) => written.path === last?.write.file) : undefined
  const left = file?.after ?? null
  return left === null || after === null || blobId(Buffer.from(left), after) !== after
}

// What a rewind to the prompt restores, as Enter and the dialog's dry run both build it; the safety snapshot is added
// by the caller, and stands in for `after` when only imported segments are undone. Null when the prompt or a later
// one has no full snapshots.
export async function restoreInput(
  snapshots: Snapshots,
  manifests: (Manifest | null)[],
  prompt: number,
): Promise<(Omit<RestoreInput, "safety" | "after"> & { target: Target; after: Point | null }) | null> {
  const undone = manifests.slice(prompt)
  if (!undone.every(tracked)) return null
  const first = manifests[prompt]?.segments[0]
  const segments = undone.flatMap((later) => later?.segments ?? [])
  const after = segments.findLast((segment) => segment.after)?.after ?? null
  if (!first?.before || (!after && first.kind !== "imported")) return null
  // What only a subagent's command may have changed stays, and so does a file that was only put back and brought back
  // again, which left it as it was.
  const besides = new Set(segments.flatMap(({ beside }) => (beside ?? []).map((change) => change.path)))
  const changed = new Set<string>()
  const brought = new Map<string, boolean>()
  for (const { kind, undo, changes } of segments)
    for (const { path } of changes)
      if (kind === "back") brought.set(path, undo === true)
      else changed.add(path)
  const stays = (path: string) => !changed.has(path) && (besides.has(path) || brought.get(path) === true)
  const input = {
    snapshots,
    targetAt: first.beforeAt,
    after,
    paths: segments.flatMap(({ changes }) => changes.flatMap(({ path }) => (stays(path) ? [] : [path]))),
    created: createdIn(segments.map((segment) => segment.changes)),
    writes: segments.flatMap((segment) => segment.writes),
    modes: modesBefore(segments),
  }
  if (!segments.some((segment) => segment.kind === "imported")) return { ...input, target: first.before }
  return { ...input, ...(await mixedTarget(snapshots, segments)) }
}

// The permissions each path had before the first segment that changed it, where they were noted.
function modesBefore(segments: Segment[]): Map<string, number> {
  const modes = new Map<string, number>()
  const seen = new Set<string>()
  for (const segment of segments)
    for (const { path } of segment.changes) {
      const mode = seen.has(path) ? undefined : segment.modes?.[path]
      if (mode !== undefined) modes.set(path, mode)
      seen.add(path)
    }
  return modes
}

// With imported segments among the undone ones, each path goes back to the before of the first segment that changed
// it: an imported segment's backups, or the before of the first live segment, as a rewind of live prompts alone does.
async function mixedTarget(snapshots: Snapshots, segments: Segment[]) {
  const live = segments.find((segment) => segment.kind !== "imported")
  const firstOf = new Map<string, Segment>()
  for (const segment of segments)
    for (const { path } of segment.changes)
      if (!firstOf.has(path)) firstOf.set(path, segment.kind === "imported" || !live ? segment : live)
  const files = new Map<string, TreeEntry | null>()
  const targetAts = new Map<string, number>()
  for (const [from, paths] of Map.groupBy(firstOf.keys(), (path) => firstOf.get(path))) {
    const before = from?.before
    if (!before) continue
    // oxlint-disable-next-line no-await-in-loop -- one per segment
    const entries = await snapshots.entries(before.tree, paths)
    for (const path of paths) {
      targetAts.set(path, from.beforeAt)
      // A path the before could not read is left out of the map, so the restore keeps it.
      if (!covers(before.unknown, path)) files.set(path, entries.get(path) ?? null)
    }
  }
  return { target: { files }, targetAts }
}

// What earlier rewinds since the last send changed: the snapshot after the latest, the paths they restored, and the
// files outside the root they changed, with what each holds now (`after`). `from` is the prompt the latest went back to:
// its turns and the ones after it are undone already.
export type Pending = {
  after: Point | null
  paths: ReadonlySet<string>
  outside: ReadonlyMap<string, OutsideFile>
  from: ItemId
}

// The files outside the root the prompts from `prompt` on changed: each goes back to what it held before the first
// of them, over what the last one left, or what an earlier rewind left. `kept` are the ones that cannot go back.
function outsideFiles(
  manifests: (Manifest | null)[],
  prompt: number,
  pending: Pending | null,
): { files: OutsideFile[]; kept: string[] } {
  const segments = manifests.slice(prompt).flatMap((later) => later?.segments ?? [])
  const kept = new Set(segments.flatMap((segment) => segment.outsideKept))
  const files = new Map<string, OutsideFile>()
  for (const segment of segments)
    for (const file of segment.outside) {
      const first = files.get(file.path)
      const after = pending?.outside.get(file.path)?.after
      files.set(file.path, {
        path: file.path,
        before: first ? first.before : file.before,
        after: after === undefined ? file.after : after,
        mode: first ? first.mode : file.mode,
      })
    }
  return { files: [...files.values()].filter((file) => !kept.has(file.path)), kept: [...kept] }
}

// As the chat names files: relative to the session's folder when inside it, else the full path.
export function chatPaths(root: string, cwd: string): (path: string) => string {
  let base = cwd
  try {
    base = realpathSync(cwd)
  } catch {}
  return (path) => {
    const full = join(root, path)
    const inside = relative(base, full)
    return inside === ".." || inside.startsWith("../") ? full : inside
  }
}

// Paths a user (or anyone) changed after the last segment that changed them, or after an earlier rewind put them
// back, as the snapshot `safety` holds them now.
async function conflictsNow(
  snapshots: Snapshots,
  session: Session,
  manifests: (Manifest | null)[],
  safety: Taken,
  pending: Pending | null,
): Promise<string[]> {
  const conflicts: string[] = []
  // The last segment that changed each path, with its prompt.
  const latest = new Map<string, { segment: Segment; prompt: number }>()
  for (const [prompt, manifest] of manifests.entries())
    for (const segment of manifest?.segments ?? [])
      for (const change of segment.changes) latest.set(change.path, { segment, prompt })
  const paths = [...latest.keys()]
  const now = await snapshots.entries(safety.tree, paths)
  const expected = new Map<string, TreeEntry>()
  const byAfter = Map.groupBy(paths, (path) => latest.get(path)?.segment.after?.tree ?? "")
  byAfter.delete("")
  const read = [...byAfter].map(([tree, group]) => snapshots.entries(tree, group))
  for (const entries of await Promise.all(read)) for (const [path, entry] of entries) expected.set(path, entry)
  // The last call an agent made that wrote each path, by prompt.
  const agentCalls = new Map<string, AgentWrite>()
  for (const call of agentWrites(session)) {
    const path = inRoot(snapshots.root, call.write.file)
    if (path !== null) agentCalls.set(`${call.uuid}\0${path}`, call)
  }
  // A path an earlier rewind restored is measured against what that rewind left.
  const rewound = pending?.after ? await snapshots.entries(pending.after.tree, [...pending.paths]) : null
  for (const path of paths) {
    if (rewound && pending?.paths.has(path)) {
      if (!covers(safety.unknown, path) && blobOf(now.get(path)) !== blobOf(rewound.get(path))) conflicts.push(path)
      continue
    }
    const found = latest.get(path)
    // The agent's backups have no after: what its last call left stands in, and a path where that is unknown is ⚠.
    if (found?.segment.kind === "imported") {
      const left = found.segment.left?.[path]
      if (!covers(safety.unknown, path) && (left === undefined || blobOf(now.get(path)) !== left)) conflicts.push(path)
      continue
    }
    const entry = expected.get(path)
    if (!found?.segment.after || covers(safety.unknown, path) || (entry && !BLOB_MODES.has(entry.mode))) continue
    const after = blobOf(entry)
    const uuid = manifests[found.prompt]?.uuid
    const { kind, judged, unsure } = found.segment
    const unknown = kind === "agent" && !judged && !unsure?.includes(path)
    const agent = unknown && agentChanged(session, agentCalls.get(`${uuid}\0${path}`), after)
    if (blobOf(now.get(path)) !== after || agent) conflicts.push(path)
  }

  return conflicts
}

const segmentsOf = (manifests: (Manifest | null)[]) => manifests.flatMap((manifest) => manifest?.segments ?? [])

const beforeOf = (segment: Segment, path: string) =>
  segment.base?.paths.includes(path) ? segment.base.before : segment.before

// What each path the undone segments changed held when someone other than the agent had changed it between two of them,
// null when they removed it: each changing segment's before is held against the target the restore uses, or what the
// changing segment before it left. A point that cannot tell skips the comparison. `hidden` is where an earlier rewind's
// prompts start, whose segments are undone: what that rewind left is then the last one's before.
async function changedBetween(
  snapshots: Snapshots,
  manifests: (Manifest | null)[],
  prompt: number,
  hidden: number,
  pending: Pending | null,
): Promise<Map<string, (string | null)[]>> {
  const segments = segmentsOf(manifests.slice(prompt))
  const shown = new Set(segmentsOf(manifests.slice(prompt, hidden)))
  const first = manifests[prompt]?.segments[0]
  const live = segments.find((segment) => segment.kind !== "imported")
  const mixed = segments.some((segment) => segment.kind === "imported")
  const changing = new Map<string, Segment[]>()
  for (const segment of segments)
    for (const { path } of segment.changes) changing.set(path, [...(changing.get(path) ?? []), segment])
  // As restoreInput and mixedTarget pick it.
  const targetOf = (from: Segment | undefined) =>
    mixed ? (from?.kind === "imported" || !live ? from : live)?.before : first?.before

  const reads = new Map<string, Set<string>>()
  const need = (point: Taken | null | undefined, path: string) => {
    if (point) reads.set(point.tree, (reads.get(point.tree) ?? new Set()).add(path))
  }
  for (const [path, list] of changing) {
    need(targetOf(list[0]), path)
    if (pending?.paths.has(path)) need(pending.after, path)
    for (const segment of list) {
      need(beforeOf(segment, path), path)
      need(segment.after, path)
    }
  }
  const read = [...reads].map(async ([tree, paths]) => [tree, await snapshots.entries(tree, [...paths])] as const)
  const trees = new Map(await Promise.all(read))
  // Null for no file, undefined when the point cannot tell.
  const blob = (point: Taken | null | undefined, path: string) => {
    if (!point || covers(point.unknown, path)) return undefined
    const entry = trees.get(point.tree)?.get(path)
    return entry && !BLOB_MODES.has(entry.mode) ? undefined : blobOf(entry)
  }

  const found = new Map<string, (string | null)[]>()
  for (const [path, list] of changing) {
    let previous = blob(targetOf(list[0]), path)
    const compare = (before: string | null | undefined) => {
      if (previous !== undefined && before !== undefined && before !== previous)
        found.set(path, [...(found.get(path) ?? []), before])
    }
    for (const segment of list) {
      if (!shown.has(segment)) continue
      // What a file put back held was the user's to give up then.
      if (segment.kind !== "back") compare(blob(beforeOf(segment, path), path))
      previous = segment.kind === "imported" ? segment.left?.[path] : blob(segment.after, path)
    }
    if (pending?.paths.has(path)) compare(blob(pending.after, path))
  }
  return found
}

// Files outside the root that held something else before a prompt than the changing prompt before it left there.
function outsideBetween(manifests: (Manifest | null)[], pending: Pending | null): Set<string> {
  const found = new Set<string>()
  const left = new Map<string, string | null>()
  for (const manifest of manifests) {
    const segments = manifest?.segments ?? []
    // Every segment of a prompt names what the file held before the prompt's first call.
    for (const { path, before } of segments.flatMap((segment) => (segment.kind === "back" ? [] : segment.outside)))
      if (left.has(path) && !found.has(path) && before !== left.get(path)) found.add(path)
    for (const { path, after } of segments.flatMap((segment) => segment.outside)) left.set(path, after)
  }
  for (const [path, file] of pending?.outside ?? [])
    if (left.has(path) && left.get(path) !== file.after) found.add(path)
  return found
}

// What the undone segments changed that no snapshot holds: files too big, permissions, and files their calls wrote that
// are ignored or in a nested repository.
async function unsnapped(snapshots: Snapshots, segments: Segment[], target: Target, after: Taken): Promise<string[]> {
  const changed = new Set(segments.flatMap((segment) => segment.changes.map((change) => change.path)))
  const unheld = segments.flatMap((segment) => segment.unheld ?? []).filter((path) => !changed.has(path))
  const first = new Map<string, Write["kind"]>()
  for (const { path, kind } of segments.flatMap((segment) => segment.writes))
    if (!changed.has(path) && !first.has(path)) first.set(path, kind)
  const paths = [...first.keys()]
  if (paths.length === 0) return unheld
  const trees = [after, ...("tree" in target ? [target] : [])]
  const held = await Promise.all(trees.map((taken) => snapshots.entries(taken.tree, paths)))
  // One a turn made and removed again left nothing behind.
  const there = (path: string) => first.get(path) === "update" || statAt(join(snapshots.root, path)) !== undefined
  return [...unheld, ...paths.filter((path) => !held.some((entries) => entries.has(path)) && there(path))]
}

// Paths no change names and no restore touches: ones a nested repository, an unreadable folder or a file too big to
// store made since the target, and ones the target could not read that are gone now.
async function unknownLeft(snapshots: Snapshots, target: Taken, after: Taken, listed: Set<string>) {
  const fresh = after.unknown.filter((path) => !covers(target.unknown, path) && !listed.has(path))
  const inTarget = await snapshots.entries(
    target.tree,
    fresh.map((path) => path.replace(/\/$/, "")),
  )
  const gone = target.unknown.filter(
    (path) => !covers(after.unknown, path) && !listed.has(path) && !existsSync(join(snapshots.root, path)),
  )
  return [...fresh.filter((path) => !inTarget.has(path.replace(/\/$/, ""))), ...gone]
}

// A rewind to the prompt worked out and run dry: what the dialog tells before Enter, and what Enter then does.
export type Check = RewindDry & {
  plan: RestorePlan
  // Paths inside the root, as the snapshots name them.
  all: readonly string[]
  touched: ReadonlySet<string>
  outside: OutsideFile[]
  // Files the restore does not even try, as the chat names them.
  left: string[]
}

// The manifest as if the prompt had changed only these files, those its subagents' commands may have changed too.
function limited(manifest: Manifest, only: ReadonlySet<string>): Manifest {
  const wanted = (path: string) => only.has(path)
  const segments = manifest.segments.map((segment) => ({
    ...segment,
    changes: shownChanges(segment).filter((change) => wanted(change.path)),
    beside: undefined,
    writes: segment.writes.filter((write) => wanted(write.path)),
    outside: segment.outside.filter((file) => wanted(file.path)),
    outsideKept: segment.outsideKept.filter(wanted),
    yours: segment.yours?.filter(wanted),
    unsure: segment.unsure?.filter(wanted),
    unheld: segment.unheld?.filter(wanted),
  }))
  return { ...manifest, segments }
}

// Null when the prompt has no full snapshots; a failure rejects, so the dialog can say the files were not checked.
export async function checkRewind(
  snapshots: Snapshots,
  session: Session,
  cwd: string,
  prompt: number,
  safety: Taken,
  pending: Pending | null,
  // Only these of the files, as the manifests name them.
  only?: ReadonlySet<string>,
): Promise<Check | null> {
  const prompts = promptsOf(session)
  const whole = promptManifests(snapshots.store, prompts)
  const manifests = only ? whole.map((manifest) => manifest && limited(manifest, only)) : whole
  const input = prompt < 0 ? null : await restoreInput(snapshots, manifests, prompt)
  if (!input) return null
  const plan = await planRestore({ ...input, safety, after: input.after ?? safety })
  const dry = await applyRestore(plan, { dryRun: true })
  log.debug("rewind dry run", { prompt, ...dry })
  const touched = new Set([...dry.restored, ...dry.deleted])
  const from = pending ? prompts.findIndex((item) => item.id === pending.from) : -1
  const hidden = from === -1 ? prompts.length : from
  const segments = segmentsOf(manifests.slice(prompt))
  const visible = segmentsOf(manifests.slice(prompt, hidden))

  const outer = outsideFiles(manifests, prompt, pending)
  const listed = new Set(dry.kept.map((file) => file.path))
  const [outsideDry, now, between, unheld, unread] = await Promise.all([
    restoreOutside(snapshots.store, outer.files, { dryRun: true }),
    conflictsNow(snapshots, session, manifests, safety, pending),
    changedBetween(snapshots, manifests, prompt, hidden, pending),
    unsnapped(snapshots, segments, input.target, input.after ?? safety),
    "tree" in input.target && input.after ? unknownLeft(snapshots, input.target, input.after, listed) : [],
  ])

  // What subagents' commands may have changed while no turn ran stays, unless it is as it was before.
  const beside = [...new Set(visible.flatMap((segment) => (segment.beside ?? []).map((change) => change.path)))]
  const start = manifests[prompt]?.segments[0]?.before
  const [then, still] =
    start && beside.length > 0
      ? await Promise.all([start, safety].map((point) => snapshots.entries(point.tree, beside)))
      : []
  const besides = beside.filter(
    (path) => !input.paths.includes(path) && blobOf(then?.get(path)) !== blobOf(still?.get(path)),
  )

  // Work is lost when the file goes back or away, and when the agent removed it and it does not come back.
  const paths = [...new Set(input.paths)]
  const lastAfter = pending?.after ?? input.after
  const [target, disk, last] = await Promise.all([
    "files" in input.target ? input.target.files : snapshots.entries(input.target.tree, paths),
    snapshots.entries(safety.tree, paths),
    lastAfter ? snapshots.entries(lastAfter.tree, paths) : null,
  ])
  const final = (path: string) => blobOf((touched.has(path) ? target : disk).get(path) ?? undefined)
  const gone = (path: string) => final(path) === null && last !== null && !last.has(path) && !disk.has(path)
  const lost = (path: string, held: string | null) =>
    touched.has(path) ? held !== final(path) : held !== null && gone(path)
  // What a file held when the user put it back was theirs to give up then, unless they brought it back since.
  const byTime = visible.toSorted((a, b) => a.beforeAt - b.beforeAt)
  const givenUp = (segment: Segment, path: string) => {
    const later = byTime
      .slice(byTime.indexOf(segment) + 1)
      .findLast(({ kind, changes }) => kind === "back" && changes.some((change) => change.path === path))
    return later !== undefined && !later.undo
  }
  const during = async (which: "yours" | "unsure") => {
    const found: string[] = []
    for (const segment of visible) {
      const own = (segment[which] ?? []).filter((path) => paths.includes(path) && !givenUp(segment, path))
      // oxlint-disable-next-line no-await-in-loop -- few segments have any
      const held = segment.after && own.length > 0 ? await snapshots.entries(segment.after.tree, own) : null
      found.push(...own.filter((path) => lost(path, blobOf(held?.get(path)))))
    }
    return found
  }
  const outsideTouched = new Set([...outsideDry.restored, ...outsideDry.deleted])
  const outsideOf = (which: "yours" | "unsure") => visible.flatMap((segment) => segment[which] ?? [])
  const hopped = outsideBetween(manifests.slice(prompt, hidden), pending)

  const inside = chatPaths(snapshots.root, cwd)
  const shown = (path: string) =>
    isAbsolute(path) ? path : path.endsWith("/") ? `${inside(path.slice(0, -1))}/` : inside(path)
  const names = (found: string[]) => [...new Set(found.map(shown))]
  const edited = names([
    ...now.filter((path) => touched.has(path)),
    ...[...between].flatMap(([path, held]) => (held.some((one) => lost(path, one)) ? [path] : [])),
    ...(await during("yours")),
    ...[...outsideOf("yours"), ...hopped].filter((path) => outsideTouched.has(path)),
  ])
  const unsure = names([...(await during("unsure")), ...outsideOf("unsure").filter((path) => outsideTouched.has(path))])
  const left = [...names([...unread, ...unheld, ...besides]), ...outer.kept.map(tildePath)]
  return {
    paths: names([...touched, ...outsideTouched]),
    deletes: names([...dry.deleted, ...outsideDry.deleted]),
    edited,
    unsure: unsure.filter((path) => !edited.includes(path)),
    stays: [...new Set([...names([...listed]), ...left, ...outsideDry.kept.map(tildePath)])],
    plan,
    all: paths,
    touched,
    outside: outer.files.filter((file) => outsideTouched.has(file.path)),
    left: [...left, ...outsideDry.kept.map(tildePath)],
  }
}

async function preview(
  snapshots: Snapshots,
  session: Session,
  cwd: string,
  selected: number,
  pending: Pending | null,
  // Why snapshots stopped after they were on.
  off: string | undefined,
): Promise<RewindExtras> {
  const manifests = promptManifests(snapshots.store, promptsOf(session))
  const shown = chatPaths(snapshots.root, cwd)

  const extras: RewindExtras = {
    off,
    bash: [],
    conflicts: [],
    untracked: [],
    imported: [],
    shells: [],
    restores: [],
    outside: [],
  }
  for (const [prompt, manifest] of manifests.entries()) {
    if (!tracked(manifest)) extras.untracked.push(prompt)
    if (imported(manifest)) extras.imported.push(prompt)
    if (!manifest) continue
    if (manifest.shells.length > 0) extras.shells.push({ prompt, names: manifest.shells })
    const written = new Set(manifest.segments.flatMap((segment) => segment.writes.map((write) => write.path)))
    for (const segment of manifest.segments) {
      for (const change of segment.changes) {
        if (written.has(change.path) && change.plus !== null && change.minus !== null)
          (extras.counts ??= []).push({ prompt, path: shown(change.path), plus: change.plus, minus: change.minus })
        if (!written.has(change.path))
          extras.bash.push({
            prompt,
            path: shown(change.path),
            plus: change.plus ?? 0,
            minus: change.minus ?? 0,
            // An imported path no call in the chat names was written by a subagent's call, and no command put a file back.
            edit: segment.kind === "imported" || segment.kind === "back",
          })
      }
    }
  }

  // A quit in the middle of an earlier preview leaves its ref behind.
  const left = await refsUnder(snapshots.store, "refs/yc/preview-")
  await Promise.all(left.map((ref) => snapshots.drop(ref.slice("refs/yc/".length))))
  const id = `preview-${randomUUID()}`
  const safety = await snapshots.take(id)
  // The tree stays in the store without the ref, and nothing prunes it while the dialog is open.
  await snapshots.drop(id)
  if (!safety) return extras
  for (const path of await conflictsNow(snapshots, session, manifests, safety, pending))
    extras.conflicts.push(shown(path))

  await outside(snapshots, manifests, extras, pending)
  // Each prompt's dry run, once; the dialog asks for the others while it is open.
  const runs = new Map<number, Promise<RewindDry | null>>()
  extras.dryRun = (prompt) => {
    let run = runs.get(prompt)
    if (!run) {
      run = checkRewind(snapshots, session, cwd, prompt, safety, pending).then(
        (found) =>
          found && {
            paths: found.paths,
            deletes: found.deletes,
            edited: found.edited,
            unsure: found.unsure,
            stays: found.stays,
          },
      )
      runs.set(prompt, run)
    }
    return run
  }
  // A failed one is left for the dialog, which asks again and says so.
  const first = await extras.dryRun(selected).catch(() => null)
  if (first) extras.restores.push({ prompt: selected, ...first })
  return extras
}

// Outside the project a file goes back only from what the capture kept of it, and only over what the agent left there.
// The ones that stay are listed by prompt.
async function outside(
  snapshots: Snapshots,
  manifests: (Manifest | null)[],
  extras: RewindExtras,
  pending: Pending | null,
) {
  const lastAfter = new Map<string, string | null>()
  for (const manifest of manifests)
    for (const segment of manifest?.segments ?? [])
      for (const file of segment.outside) lastAfter.set(file.path, file.after)
  for (const [path, file] of pending?.outside ?? []) lastAfter.set(path, file.after)
  const hashed = [...lastAfter.keys()].map(async (path) => [path, await outsideNow(snapshots.store, path)] as const)
  const now = new Map(await Promise.all(hashed))
  for (const [prompt, manifest] of manifests.entries())
    for (const segment of manifest?.segments ?? []) {
      for (const path of segment.outsideKept) extras.outside.push({ prompt, path: tildePath(path) })
      for (const { path } of segment.outside) {
        const found = now.get(path)
        if (found === undefined || found !== lastAfter.get(path)) extras.outside.push({ prompt, path: tildePath(path) })
      }
    }
}

// What the snapshots say about each prompt of the session, once the open agent segments are closed.
export function livePreview(
  capture: Capture | null,
  cwd: string,
  pending: (session: Session) => Pending | null = () => null,
): RewindPreview {
  return async (session, selected) => {
    const snapshots = await capture?.snapshots
    if (!capture || !snapshots) {
      const untracked = session.items.filter((id) => session.byId[id]?.kind === "user").map((_, at) => at)
      const off = capture?.offReason() ?? undefined
      return { bash: [], conflicts: [], untracked, off, imported: [], shells: [], restores: [], outside: [] }
    }
    await capture.settle()
    const off = capture.offReason() ?? undefined
    return preview(snapshots, session, session.info?.cwd || cwd, selected, pending(session), off)
  }
}
