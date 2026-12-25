// Reading a session's mode from its agent's list.
import type { ModeRow, ModeKind } from "./lists.ts"
import type { ModeId } from "./ids.ts"

// What the user sees for a mode: its label in the agent's list, or the id the agent reported.
export const modeLabel = (modes: ModeRow[], id: string): string => modes.find((mode) => mode.id === id)?.label ?? id

// A mode as mods see it; an id the agent did not list is its own label, of kind "other".
export function modeOf(modes: ModeRow[], id: string | null): { id: string; label: string; kind: ModeKind } | null {
  if (id === null) return null
  const row = modes.find((mode) => mode.id === id)
  return { id, label: row?.label ?? id, kind: row?.kind ?? "other" }
}

// Shift+Tab walks the modes that cycle, in list order; any other mode goes to the first, and none yet counts as the
// first.
export function nextMode(modes: ModeRow[], current: ModeId | null): ModeId | null {
  const cycle = modes.filter((mode) => mode.cycle)
  const at = current === null ? 0 : cycle.findIndex((mode) => mode.id === current)
  return (at === -1 ? cycle[0] : cycle[(at + 1) % cycle.length])?.id ?? null
}
