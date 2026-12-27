// What a session that takes another's place keeps of its permission mode.
import type { ModeId } from "../agent/ids.ts"
import type { ModeKind, ModeRow } from "../agent/lists.ts"
import { byWidth, narrower } from "../subagents/mode.ts"

// The modes that change nothing.
const STILL: ReadonlySet<ModeKind> = new Set(["plan", "readonly"])

// The mode a session runs, or a narrower one asked for that it has not said it runs yet. Null when it runs none it
// lists.
export function modeNow(rows: readonly ModeRow[], running: ModeId | null, asked: ModeId | undefined): ModeRow | null {
  const [first = null, second] = [running, asked].flatMap(
    (id) => rows.find((row) => row.id === id && row.group === null) ?? [],
  )
  return second && first && narrower(second.kind, first.kind) ? second : first
}

// `wider`: `mode` lets more through without asking than the one it stands for; it is the narrowest there is, or null
// when no mode is known.
export type Across = { mode: ModeRow | null; wider: boolean }

// The mode of `rows`, another provider's, that stands for `from`. Null: nothing of `from` has to go over. A mode that
// asks before every change, or refuses it, goes over as one that asks too, or as read only, which asks as well or
// changes nothing.
export function keptAcross(from: ModeRow | null, rows: readonly ModeRow[]): Across | null {
  const stands = from?.refuses ? "default" : from?.kind
  if (stands === undefined || !(STILL.has(stands) || stands === "default")) return null
  const usable = rows.filter((row) => row.available && row.group === null)
  const kinds: ModeKind[] = stands === "default" ? ["default", "readonly"] : [stands, ...STILL]
  const fits = kinds.flatMap((kind) => usable.find((row) => row.kind === kind) ?? [])[0]
  if (fits) return { mode: fits, wider: false }
  const wider = usable.filter((row) => row.kind === "other" || narrower(stands, row.kind))
  return { mode: byWidth(wider)[0] ?? null, wider: true }
}
