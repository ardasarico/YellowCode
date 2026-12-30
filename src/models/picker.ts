// What /model lists: Favorites, then one group per added provider, each cut until expanded or searched.
import type { AgentKindId, ModelRef } from "../agent/ids.ts"
import { resolveName } from "../subagents/mentions.ts"
import { plainId } from "./named.ts"

export const CUT = 20
// For a group whose provider tells its older models apart.
export const CUT_WITH_OLDER = 6

// `id` is what the provider's knobs compare with the model it reports.
export type PickerModel = {
  provider: AgentKindId
  id: string
  ref: ModelRef
  label: string
  resolves?: string | null
  note?: string
  older?: boolean
}

// `models` null: the provider's list is still being looked up.
export type PickerGroup = { provider: AgentKindId; name: string; models: PickerModel[] | null }

export type PickerLine =
  | { kind: "model"; model: PickerModel; favorite: boolean; hidden: boolean }
  | { kind: "more"; provider: AgentKindId; count: number; next: PickerModel }
  | { kind: "loading"; provider: AgentKindId }

export type PickerSection = { title: string; favorites: boolean; lines: PickerLine[] }

export type PickerView = {
  query: string
  showHidden: boolean
  expanded: ReadonlySet<AgentKindId>
  favorite: (model: PickerModel) => boolean
  hidden: (model: PickerModel) => boolean
  // Listed also when the cut would leave it out.
  current?: (model: PickerModel) => boolean
}

// True when `model` is the one `now` names, dated or suffixed or not.
export const isModelOf = (model: PickerModel, now: { provider: AgentKindId; id: string }): boolean =>
  model.provider === now.provider && (model.id === now.id || model.id === plainId(now.id))

export function matches(model: PickerModel, query: string): boolean {
  const needle = query.trim().toLowerCase()
  if (!needle) return true
  const ref = model.ref.provider === null ? model.ref.id : `${model.ref.provider}/${model.ref.id}`
  const names = [model.label, model.id, ref, `${model.provider}/${ref}`, model.resolves ?? ""]
  return names.some((text) => text.toLowerCase().includes(needle))
}

export function pickerSections(groups: PickerGroup[], view: PickerView): PickerSection[] {
  const line = (model: PickerModel): PickerLine => ({
    kind: "model",
    model,
    favorite: view.favorite(model),
    hidden: view.hidden(model),
  })
  const shown = (models: PickerModel[]) =>
    models.filter((model) => (view.showHidden || !view.hidden(model)) && matches(model, view.query))
  const favorites = shown(groups.flatMap((group) => group.models ?? [])).filter(view.favorite)
  const sections: PickerSection[] = []
  if (favorites.length > 0) sections.push({ title: "Favorites", favorites: true, lines: favorites.map(line) })
  for (const group of groups) {
    if (group.models === null) {
      sections.push({ title: group.name, favorites: false, lines: [{ kind: "loading", provider: group.provider }] })
      continue
    }
    const models = shown(group.models)
    const length = group.models.some((model) => model.older) ? CUT_WITH_OLDER : CUT
    const cut = !view.query.trim() && !view.expanded.has(group.provider) && models.length > length
    const past = cut ? models.slice(length) : []
    const kept = past.filter((model) => view.current?.(model))
    const lines = (cut ? [...models.slice(0, length), ...kept] : models).map(line)
    const rest = past.filter((model) => !kept.includes(model))
    const [next] = rest
    if (next) lines.push({ kind: "more", provider: group.provider, count: rest.length, next })
    if (lines.length > 0) sections.push({ title: group.name, favorites: false, lines })
  }
  return sections
}

// What Shift+←→ walks: the favorites in the picker's order, hidden ones left out.
export const favoriteWalk = (groups: PickerGroup[], view: Pick<PickerView, "favorite" | "hidden">): PickerModel[] =>
  groups.flatMap((group) => group.models ?? []).filter((model) => view.favorite(model) && !view.hidden(model))

// The models a typed /model name stands for: those it names exactly, else those whose names contain it. Of exact
// matches on several providers, the `preferred` one's.
export function modelsNamed(groups: PickerGroup[], name: string, preferred?: AgentKindId): PickerModel[] {
  const all = groups.flatMap((group) => group.models ?? [])
  const choices = all.map((row) => ({ provider: { id: row.provider }, row }))
  const exact = resolveName(name, choices).map(({ row }) => row)
  if (exact.length === 0) return all.filter((model) => matches(model, name))
  const mine = exact.filter((model) => model.provider === preferred)
  return mine.length > 0 ? mine : exact
}
