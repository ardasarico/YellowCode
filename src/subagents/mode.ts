import type { ModeId } from "../agent/ids.ts"
import type { ModeKind, ModeRow } from "../agent/lists.ts"

export type Permissions = "read-only" | "edits" | "inherit"

// `confirm`: even the child's narrowest mode is wider than allowed, so it runs in `mode` only on the user's yes.
// `asks`: it runs in `mode` with asks for every edit and shell command.
export type ChildMode = { fit: "ok" | "confirm"; mode: ModeRow; asks: boolean } | { fit: "none" }

const ORDER: ModeKind[] = ["readonly", "plan", "default", "edits", "auto", "bypass"]
export const FREE = new Set<ModeKind>(["auto", "bypass"])
const WIDEST: Record<Permissions, ModeKind> = { "read-only": "readonly", edits: "edits", inherit: "bypass" }

// A parent mode of unknown width counts as the narrowest.
const rank = (kind: ModeKind) => Math.max(ORDER.indexOf(kind), 0)

const width = ({ kind }: ModeRow) => (ORDER.includes(kind) ? rank(kind) : ORDER.length)
// The narrowest first; one of unknown width comes last.
export const byWidth = (rows: readonly ModeRow[]): ModeRow[] => rows.toSorted((a, b) => width(a) - width(b))

export const narrower = (mode: ModeKind, than: ModeKind) => rank(mode) < rank(than)

// Codex has nothing between Plan and Default. Its Plan makes no change at all, while its Read Only asks before one, so
// that is what a child gets under a session that asks. One that may edit gets Default where the session itself is free.
const beyondPlan = (parent: ModeKind, permissions: Permissions, rows: ModeRow[]) =>
  (permissions === "edits" && FREE.has(parent) ? rows.find((row) => row.kind === "auto") : undefined) ??
  rows.find((row) => row.kind === "readonly")

// `asking`: a mode the provider can run with every edit and shell command asked, which then counts as a default mode.
export function childMode(
  parent: ModeKind,
  permissions: Permissions,
  rows: ModeRow[],
  asking: ModeId | null = null,
): ChildMode {
  const limit = Math.min(rank(parent), rank(WIDEST[permissions]))
  const usable = rows.filter((row) => row.available && row.group === null)
  const asked = usable.find((row) => row.id === asking)
  const known = [...usable, ...(asked ? [{ ...asked, kind: "default" as const }] : [])]
    .filter((row) => ORDER.includes(row.kind))
    .toSorted((a, b) => rank(a.kind) - rank(b.kind))
  const asks = (row: ModeRow) => asked !== undefined && row.id === asked.id && row.kind === "default"
  const narrowest = known[0]
  if (!narrowest) return { fit: "none" }
  const widest = known.findLast((row) => rank(row.kind) <= limit)
  const fits =
    widest?.kind === "plan" && parent !== "plan" ? (beyondPlan(parent, permissions, known) ?? widest) : widest
  if (fits) return { fit: "ok", mode: fits, asks: asks(fits) }
  // What a read-only child asks for beyond reading is refused (asks.ts), so a plan mode that asks first will do for it.
  // The one provider with an `asking` mode, opencode, runs commands in its plan mode without a word.
  if (permissions === "read-only" && narrowest.kind === "plan" && asking === null)
    return { fit: "ok", mode: narrowest, asks: false }
  // A free parent lends its freedom to a child that has only free modes, as pi does.
  const free = permissions === "inherit" && FREE.has(parent) && FREE.has(narrowest.kind)
  return { fit: free ? "ok" : "confirm", mode: narrowest, asks: asks(narrowest) }
}
