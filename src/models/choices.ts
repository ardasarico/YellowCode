// The models the running provider offers, by the id the app knows each by.
import type { ModelRef } from "../agent/ids.ts"
import type { ModelRow, EffortRow } from "../agent/lists.ts"

// A Claude replay has no model list, so these stand in until the live process provides one.
export const MODELS = ["claude-haiku-5-5", "claude-sonnet-5-5", "claude-opus-5-5", "claude-fable-5-1"]

// `id` is shown and compared with what the agent reports, `ref` is the listed row that switches to it. `older`: one of
// those claude's own /model keeps under "More models".
export type ModelChoice = { id: string; ref: ModelRef; older?: boolean }

let choices: ModelChoice[] = []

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

// Each row goes under the id it stands for. The rows after the last family row (opus, sonnet, …) are the older ones: a
// new model such as claude-fable-5-2 can come among the family rows before it has a family name. No row is older when
// there are no family rows. Rows of an agent with several providers are each a choice.
export function modelChoices(models: ModelRow[]): ModelChoice[] {
  if (models.some(({ ref }) => ref.provider !== null))
    return models.flatMap(({ ref }) =>
      ref.provider === null ? [] : [{ id: providerModelId(ref.provider, ref.id), ref }],
    )
  const last = models.findLastIndex(({ ref }) => !ref.id.startsWith("claude-") && ref.id !== "default")
  const seen = new Set<string>()
  return models.flatMap(({ ref, resolves }, index) => {
    const id = resolves ?? ref.id
    if (seen.has(id) || (last >= 0 && ref.id === "default")) return []
    seen.add(id)
    return [last >= 0 && index > last ? { id, ref, older: true } : { id, ref }]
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

// The models of the running provider.
export const ownChoices = (): ModelChoice[] =>
  choices.length > 0 ? choices : MODELS.map((id) => ({ id, ref: { provider: null, id } }))
