import { createSignal } from "solid-js"
import { createStore } from "solid-js/store"
import type { AgentKindId, EffortId, ModeId, ModelRef } from "../agent/ids.ts"
import type { EffortRow, ModeKind, ModelRow, ModeRow } from "../agent/lists.ts"
import {
  type AgentPrefs,
  changedList,
  DEFAULT_SETTINGS,
  type ModelMarks,
  modelKey,
  saveChange,
  defaultModeIn,
  saveFailed,
  settingsNow,
  type StoredSettings,
} from "./settings-file.ts"

// A Claude replay has no model list, so these stand in until the live process provides one.
export const MODELS = ["claude-haiku-5-5", "claude-sonnet-5-5", "claude-opus-5-5", "claude-fable-5-1"]

// A model Shift+←→ steps to: `id` is shown and compared with what the agent reports, `ref` is the listed row that
// switches to it.
export type ModelChoice = { id: string; ref: ModelRef }

let choices: ModelChoice[] = []

// Something that did not happen (a model the agent refused, an agent that could not start, …); a new object each
// time, so the same text shows again.
export const [controlProblem, setControlProblem] = createSignal<{ text: string } | null>(null)

export function setModelChoices(next: ModelChoice[]): void {
  choices = next
}

// What the agent is told to switch to for a model: the listed row of its choice, which the agent may switch to faster
// than the full id.
export function modelRef(id: string): ModelRef {
  return choices.find((choice) => choice.id === id)?.ref ?? { provider: null, id }
}

// The id the knobs keep for a model of an agent with several providers, which can list one id under two of them.
export const providerModelId = (provider: string, id: string): string => `${provider}/${id}`

// The rows up to the last family row (opus, sonnet, …), as claude's own /model shows them before "More models": a new
// model such as claude-fable-5-2 can come among them before it has a family name. Each row goes under the id it
// stands for; every row when there are no family rows. Rows of an agent with several providers are each a choice.
export function modelChoices(models: ModelRow[]): ModelChoice[] {
  if (models.some(({ ref }) => ref.provider !== null))
    return models.flatMap(({ ref }) =>
      ref.provider === null ? [] : [{ id: providerModelId(ref.provider, ref.id), ref }],
    )
  const last = models.findLastIndex(({ ref }) => !ref.id.startsWith("claude-") && ref.id !== "default")
  const rows = last >= 0 ? models.slice(0, last + 1).filter(({ ref }) => ref.id !== "default") : models
  const seen = new Set<string>()
  return rows.flatMap(({ ref, resolves }) => {
    const id = resolves ?? ref.id
    if (seen.has(id)) return []
    seen.add(id)
    return [{ id, ref }]
  })
}

// The effort levels of the model the session uses; a model the agent did not list has the first row's.
export function effortsOf(models: ModelRow[], model: string | null): EffortRow[] {
  const row = models.find(
    ({ ref, resolves }) =>
      model !== null &&
      (ref.provider === null
        ? ref.id === model || resolves === model
        : providerModelId(ref.provider, ref.id) === model),
  )
  return (row ?? models[0])?.efforts ?? []
}

// Settings for the open session only; they are never saved.
export type SessionSettings = { peerMessages: "run" | "ask"; peerVisible: "yes" | "no" }

export const DEFAULT_SESSION_SETTINGS: SessionSettings = { peerMessages: "run", peerVisible: "yes" }

export type Settings = StoredSettings &
  SessionSettings & {
    model: string | null
    effort: EffortId | null
    ultracode: boolean
  }

const [settings, setSettings] = createStore<Settings>({
  ...DEFAULT_SETTINGS,
  ...DEFAULT_SESSION_SETTINGS,
  model: null,
  effort: "high",
  ultracode: false,
})

export { settings }

// The start mode last picked in this window, which its running session goes to as well. One that came from another window
// is for new sessions only.
const [pickedMode, setPickedMode] = createSignal<{ agent: AgentKindId; mode: ModeId | null } | null>(null)
export { pickedMode }

export function initSettings(stored: StoredSettings): void {
  setSettings(stored)
}

// Settings that could not be saved, which last until the app quits.
const unsaved = new Set<string>()

// Takes over what another window saved. A session that runs keeps its permission mode: only pickedMode changes it.
export function refreshSettings(): void {
  const now = settingsNow()
  if (!now) return
  const mine = new Map<string, unknown>(Object.entries(settings))
  const others = Object.entries(now).filter(
    ([key, value]) =>
      !unsaved.has(key) &&
      // A file without any would leave this window none.
      !(key === "providers" && value === undefined) &&
      JSON.stringify(value) !== JSON.stringify(mine.get(key)),
  )
  if (others.length > 0) setSettings(Object.fromEntries(others))
}

// What the agent says the session uses, or nothing shown while that is unknown.
export function setKnobs(knobs: Partial<Pick<Settings, "model" | "effort" | "ultracode">>): void {
  setSettings(knobs)
}

export function setSessionSettings(patch: Partial<SessionSettings>): void {
  setSettings(patch)
}

// Saves what `update` makes of the value in the file, and goes on with the result: what another window saved there since
// comes with it.
function change<K extends keyof StoredSettings>(
  key: K,
  update: (saved: StoredSettings[K]) => StoredSettings[K] | undefined,
): void {
  const { value, saved } = saveChange(key, update, settings)
  setSettings({ [key]: value })
  if (saved) return void unsaved.delete(key)
  unsaved.add(key)
  // Last: a changed setting clears the notice this shows.
  saveFailed()
}

export function setSetting<K extends keyof StoredSettings>(key: K, value: StoredSettings[K]): void {
  change(key, () => value)
}

export function resetSetting(key: keyof StoredSettings): void {
  change(key, () => undefined)
}

// A mod's id goes on or off the list; `ids` is this window's list after that.
export function setDisabledMods(ids: string[]): void {
  const before = settings.disabledMods
  change("disabledMods", (saved) => changedList(saved, before, ids))
}

// `keys` null goes back to the action's defaults.
export function setActionKeys(action: string, keys: string[] | null): void {
  change("keys", (saved) => {
    const { [action]: _, ...others } = saved
    return keys === null ? others : { ...others, [action]: keys }
  })
}

// The start mode of /settings; null leaves it to what the project was last used with.
export const savedModeOf = (agent: AgentKindId): ModeId | null => defaultModeIn(settings, agent)

const changePrefs = (agent: AgentKindId, update: (prefs: AgentPrefs) => AgentPrefs): void =>
  change("agents", (saved) => ({ ...saved, [agent]: update(saved[agent] ?? {}) }))

// The mode the agent already has changes nothing, so the running session is not switched again.
export function setDefaultMode(agent: AgentKindId, mode: ModeId): void {
  if (savedModeOf(agent) !== mode) setPickedMode({ agent, mode })
  changePrefs(agent, (prefs) => ({ ...prefs, defaultMode: mode }))
}

// Whether the agent's one-time warning is still to show; asking marks it shown.
export function firstWarning(agent: AgentKindId): boolean {
  if (settings.agents[agent]?.warned === true) return false
  changePrefs(agent, (prefs) => ({ ...prefs, warned: true }))
  return true
}

// Whether the notice about the shared `name` over the agent's own is still to show; asking marks it shown.
export function firstReplaced(agent: AgentKindId, name: string): boolean {
  if (settings.agents[agent]?.replacedTold?.includes(name) === true) return false
  changePrefs(agent, ({ replacedTold: told = [], ...prefs }) => ({
    ...prefs,
    replacedTold: told.includes(name) ? told : [...told, name],
  }))
  return true
}

// Back to the project's last mode, for new sessions; the running one keeps its own.
export const resetDefaultMode = (agent: AgentKindId): void =>
  changePrefs(agent, (prefs) => ({ ...prefs, defaultMode: undefined }))

// A pick says what changed, so only a change goes to the agent; null when nothing did.
export function pickModel(id: string): string | null {
  if (settings.model === id) return null
  setSettings("model", id)
  return id
}

export function pickEffort(level: EffortId): EffortId | null {
  if (settings.effort === level) return null
  setSettings("effort", level)
  return level
}

// The models /model and Shift+←→ offer, as ids.
export const modelIds = () => (choices.length > 0 ? choices.map(({ id }) => id) : MODELS)

// Nothing to step from while the agent has not said what it uses (or the model has no effort levels).
export function stepEffort(levels: EffortId[], step: 1 | -1): EffortId | null {
  if (settings.effort === null) return null
  const index = levels.indexOf(settings.effort)
  const next = levels[Math.min(levels.length - 1, Math.max(0, index + step))]
  return next === undefined ? null : pickEffort(next)
}

const isMarked = (marks: keyof ModelMarks, provider: AgentKindId, ref: ModelRef): boolean =>
  settings.models[marks].includes(modelKey(provider, ref))

function toggleMark(marks: keyof ModelMarks, provider: AgentKindId, ref: ModelRef): void {
  const key = modelKey(provider, ref)
  const saved = settings.models[marks]
  const next = saved.includes(key) ? saved.filter((one) => one !== key) : [...saved, key]
  change("models", (models) => ({ ...models, [marks]: changedList(models[marks], saved, next) }))
}

export const isFavorite = (provider: AgentKindId, ref: ModelRef): boolean => isMarked("favorites", provider, ref)
export const toggleFavorite = (provider: AgentKindId, ref: ModelRef): void => toggleMark("favorites", provider, ref)
export const isHidden = (provider: AgentKindId, ref: ModelRef): boolean => isMarked("hidden", provider, ref)
export const toggleHidden = (provider: AgentKindId, ref: ModelRef): void => toggleMark("hidden", provider, ref)

export function addProvider(provider: AgentKindId): void {
  const added = settings.providers ?? []
  if (added.includes(provider)) return
  change("providers", (saved = added) => changedList(saved, added, [...added, provider]))
}

// Why the provider stays, or null once it is removed. The one in use and the last one left stay.
export function removeProvider(provider: AgentKindId, inUse: AgentKindId): string | null {
  const added = settings.providers ?? []
  if (!added.includes(provider)) return null
  if (provider === inUse) return "cannot remove the provider in use"
  if (added.length === 1) return "cannot remove the last provider"
  // Another window may have removed the others.
  change("providers", (saved = added) => {
    const left = saved.filter((one) => one !== provider)
    return left.length > 0 ? left : saved
  })
  return settings.providers?.includes(provider) === true ? "cannot remove the last provider" : null
}

// The model a start opens. A provider that is not added runs only the session it was opened for, so its models are
// not kept.
export function keepLastModel(provider: AgentKindId, ref: ModelRef): void {
  const last = settings.lastModel
  if (ref.id === "" || !(settings.providers ?? []).includes(provider)) return
  if (last?.provider === provider && last.ref.provider === ref.provider && last.ref.id === ref.id) return
  setSetting("lastModel", { provider, ref: { provider: ref.provider, id: ref.id } })
}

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

export function toggleUltracode(): boolean {
  setSettings("ultracode", (on) => !on)
  return settings.ultracode
}
