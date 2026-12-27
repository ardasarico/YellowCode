import type { Changes } from "../../changes/changes.ts"
import type { Turn } from "../../changes/turns.ts"
import { shownText as messageText } from "../../session/agent-message.ts"
import { shownChanges } from "../../rewind/live-rewind.ts"
import { senderOf } from "../../session/rewind.ts"
import type { ItemId, Session } from "../../session/types.ts"
import { formatClock, plural } from "../format.ts"
import { shownText } from "../../text.ts"
import { type FileRow, turnRows, uncommittedRows } from "./rows.ts"

export const VIEWS = ["turn", "session", "uncommitted"] as const
export type View = (typeof VIEWS)[number]

// One view as it was read. `about` says what it shows, `empty` why there are no files. `turns` are the prompts of the
// turns `[` and `]` go through, oldest first: those that changed files, the latest and the shown one.
export type Loaded = {
  view: View
  about: string
  files: FileRow[]
  empty: string[]
  notHeld: string[]
  // The prompts of the shown turn, for x; those of the turn that first changed the file in the session's view.
  turnOf: (file: FileRow) => readonly ItemId[]
  turns: ItemId[]
  shown: ItemId | null
}

const none = { files: [], notHeld: [], turnOf: () => [], turns: [], shown: null }

export const pathsOf = (file: FileRow) => (file.from === null ? [file.id] : [file.id, file.from.id])

const touches = (turn: Turn, paths: readonly string[]) =>
  turn.segments.some(
    (segment) =>
      segment.kind !== "back" &&
      [...shownChanges(segment), ...segment.outside].some((file) => paths.includes(file.path)),
  )

const changedFiles = (turn: Turn) =>
  turn.segments.some(
    (one) => one.kind !== "back" && shownChanges(one).length + one.outside.length + one.writes.length > 0,
  )

function promptText(session: Session, turn: Turn): string {
  const item = session.byId[turn.prompts[0] ?? ""]
  const text = item?.kind === "user" ? shownText(messageText(item)).replace(/\s+/g, " ").trim() : ""
  const from = item?.kind === "user" ? senderOf(item) : null
  return text === "" ? "" : ` · ${from ? `← ${shownText(from)}: ` : ""}${text}`
}

export type Sources = { changes: Changes; session: Session; cwd: string; branch: string | null }

// The turn is named by one of its prompts; null for the latest.
export async function loadTurns(view: "turn" | "session", at: ItemId | null, from: Sources): Promise<Loaded> {
  const { changes, session, cwd } = from
  const found = await changes.turns(session)
  if (!found) {
    const why = changes.offReason()
    return { ...none, view, about: "", empty: ["Files are not tracked here.", ...(why ? [`Why: ${why}.`] : [])] }
  }
  const { root, turns } = found
  if (turns.length === 0) return { ...none, view, about: "", empty: ["No turns yet."] }
  if (view === "session") {
    const read = await changes.ofSession(turns)
    const missing = read.untracked > 0 ? ` · ${read.untracked} not tracked` : ""
    return {
      ...none,
      view,
      about: `What is left of ${plural(turns.length, "turn")}${missing}`,
      files: turnRows(read.files, root, cwd, changes),
      empty: ["This session changed no files."],
      notHeld: read.notHeld,
      turnOf: (file) => turns.find((turn) => touches(turn, pathsOf(file)))?.prompts ?? [],
    }
  }
  const index = at === null ? -1 : turns.findIndex((turn) => turn.prompts.includes(at))
  const turn = turns[index] ?? turns.at(-1)
  if (!turn) return { ...none, view, about: "", empty: ["No turns yet."] }
  const place = turns.indexOf(turn)
  const latest = place === turns.length - 1
  const which = latest ? "Latest turn" : `Turn ${place + 1} of ${turns.length}`
  const when = turn.running ? ", still running" : turn.at > 0 ? `, ${formatClock(turn.at)}` : ""
  const read = await changes.ofTurn(turns, turn)
  return {
    view,
    about: `${which}${when}${promptText(session, turn)}`,
    files: turnRows(read.files, root, cwd, changes),
    empty: turn.tracked
      ? [turn.running ? "This turn has changed no files yet." : "This turn changed no files."]
      : ["The files of this turn were not tracked."],
    notHeld: read.notHeld,
    turnOf: () => turn.prompts,
    turns: turns.flatMap((one) =>
      one === turn || one === turns.at(-1) || changedFiles(one) ? one.prompts.slice(0, 1) : [],
    ),
    shown: turn.prompts[0] ?? null,
  }
}

// Null when git could not say, so what was shown stays.
export async function loadUncommitted({ changes, cwd, branch }: Omit<Sources, "session">): Promise<Loaded | null> {
  const state = await changes.uncommitted()
  if (state.kind === "failed") return null
  if (state.kind === "no repository")
    return { ...none, view: "uncommitted", about: "", empty: ["This folder is not a git repository."] }
  const about =
    state.base === "HEAD" ? `Against the last commit${branch ? ` on ${shownText(branch)}` : ""}` : "No commits yet"
  return {
    ...none,
    view: "uncommitted",
    about,
    files: uncommittedRows(state, cwd, changes),
    empty: ["Everything is committed."],
  }
}
