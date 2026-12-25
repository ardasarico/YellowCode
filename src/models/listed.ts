// The models each provider listed, as the app reads them from the catalog, and what a running session adds to it.
import type { Agent } from "../agent/agent.ts"
import type { AgentKindId, ModelRef } from "../agent/ids.ts"
import type { EffortRow, ModelGroup, ModelRow } from "../agent/lists.ts"
import { detectSafely } from "../agent/registry.ts"
import { log } from "../log/log.ts"
import { readCatalog, saveListed, saveWindow } from "./catalog.ts"
import { ensureCatalog, type Probed } from "./refresh.ts"

// Null: the provider has no catalog entry.
export const listedRows = (id: AgentKindId): ModelRow[] | null =>
  readCatalog().providers[id]?.groups.flatMap((group) => group.models) ?? null

export const catalogOf = (id: AgentKindId): ModelRow[] => listedRows(id) ?? []

export const rowIn = (id: AgentKindId, model: ModelRef): ModelRow | undefined =>
  catalogOf(id).find((one) => one.ref.provider === model.provider && one.ref.id === model.id)

// The levels of the model a session starts on, or of any while that is the provider's own; null when not known.
export function effortsFor(id: AgentKindId, model: ModelRef | null): EffortRow[] | null {
  const rows = catalogOf(id).filter(
    ({ ref, resolves }) => model === null || (ref.provider === model.provider && [ref.id, resolves].includes(model.id)),
  )
  return rows.length > 0 ? rows.flatMap((row) => row.efforts) : null
}

export function createListed(kinds: Probed[], cwd: string) {
  // Once per provider in this process, on first need: its models are listed when missing or listed by another version.
  const ensured = new Map<AgentKindId, Promise<boolean>>()

  const ensure = (id: AgentKindId): Promise<boolean> => {
    const kind = kinds.find((one) => one.id === id)
    if (!kind) return Promise.resolve(false)
    let check = ensured.get(id)
    if (!check) {
      check = ensureCatalog(kind, cwd)
      ensured.set(id, check)
      void check.then((done) => {
        if (!done) ensured.delete(id)
      })
    }
    return check
  }

  return {
    ensure,
    rows: async (id: AgentKindId): Promise<ModelRow[]> => {
      await ensure(id)
      return catalogOf(id)
    },
  }
}

// The running provider's models go to the catalog, which /model reads for the other providers. claude names its
// version only with its first turn, so its detection's stands in until then.
export async function keepModels(kind: Probed, agent: Pick<Agent, "version">, groups: ModelGroup[]): Promise<void> {
  const version = agent.version || (await detectSafely(kind).then((found) => (found.installed ? found.version : "")))
  if (version === "") return
  try {
    saveListed(kind.id, version, groups)
  } catch (error) {
    log.warn("cannot keep the models list", String(error))
  }
}

export function keepWindow(provider: AgentKindId, model: string, window: number): void {
  try {
    saveWindow(provider, model, window)
  } catch (error) {
    log.warn("cannot keep the context window", String(error))
  }
}
