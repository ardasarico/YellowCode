import type { Capture } from "../rewind/live-rewind.ts"
import type { ItemId, Session } from "../session/types.ts"
import type { FileDiff, Totals } from "./changed-file.ts"
import { createPutBack, type Losing, type PutBack } from "./put-back.ts"
import { createTurnReader, type SessionChanges, type Turn, type TurnChanges, type TurnFile } from "./turns.ts"
import { readUncommitted, type Uncommitted, uncommittedDiff, type UncommittedFile } from "./uncommitted.ts"

export type ReadUncommitted = Extract<Uncommitted, { kind: "read" }>

// What the screens ask about the changed files. Every answer is read anew.
export type Changes = {
  // Why the turns' files are not tracked here; null when they are, undefined while that is not known.
  offReason: () => string | null | undefined
  // Null when they are not tracked. `root` is the folder their paths start from.
  turns: (session: Session) => Promise<{ root: string; turns: Turn[] } | null>
  ofTurn: (all: readonly Turn[], turn: Turn) => Promise<TurnChanges>
  ofSession: (all: readonly Turn[]) => Promise<SessionChanges>
  summary: (turn: Turn) => Promise<Totals>
  diff: (file: TurnFile) => Promise<FileDiff | null>
  uncommitted: () => Promise<Uncommitted>
  uncommittedDiff: (state: ReadUncommitted, file: UncommittedFile) => Promise<FileDiff | null>
  putBack: (session: Session, turn: readonly ItemId[], paths: readonly string[], agreed?: Losing) => Promise<PutBack>
  bringBack: (session: Session, path: string, agreed?: Losing) => Promise<PutBack>
}

export function createChanges(capture: Capture, cwd: string): Changes {
  const opened = capture.snapshots.then(
    (snapshots) => snapshots && { root: snapshots.root, reader: createTurnReader(snapshots, capture) },
  )
  const reader = async () => {
    const found = await opened
    if (!found) throw new Error("files are not tracked here")
    return found.reader
  }
  const back = createPutBack(capture, cwd)
  return {
    offReason: () => capture.offReason(),
    async turns(session) {
      const found = await opened
      return found && { root: found.root, turns: await found.reader.turns(session) }
    },
    ofTurn: async (all, turn) => (await reader()).ofTurn(all, turn),
    ofSession: async (all) => (await reader()).ofSession(all),
    summary: async (turn) => (await reader()).summary(turn),
    diff: async (file) => (await reader()).diff(file),
    uncommitted: () => readUncommitted(cwd),
    uncommittedDiff,
    putBack: back.putBack,
    bringBack: back.bringBack,
  }
}
