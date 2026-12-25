// What a session that takes another's place keeps of its permission mode.
import type { ModeId } from "../agent/ids.ts"
import type { ModeKind, ModeRow } from "../agent/lists.ts"
import { narrower } from "../subagents/mode.ts"

// The modes that change nothing. One of these also goes to another provider, in its own word for it.
const STILL: ReadonlySet<ModeKind> = new Set(["plan", "readonly"])

// The mode a session runs, or a narrower one asked for that it has not said it runs yet. Null when it runs none it
// lists.
export function modeNow(rows: readonly ModeRow[], running: ModeId | null, asked: ModeId | undefined): ModeRow | null {
  const [first = null, second] = [running, asked].flatMap(
    (id) => rows.find((row) => row.id === id && row.group === null) ?? [],
  )
  return second && first && narrower(second.kind, first.kind) ? second : first
}

// The mode of `rows`, another provider's, that stands for `from`. Null: nothing of `from` has to go over. A missing
// row is `id: null`, which the user is told.
export function keptAcross(from: ModeRow | null, rows: readonly ModeRow[]): { id: ModeId | null } | null {
  if (!from || !STILL.has(from.kind)) return null
  const usable = rows.filter((row) => row.available && row.group === null && STILL.has(row.kind))
  return { id: (usable.find((row) => row.kind === from.kind) ?? usable[0])?.id ?? null }
}
