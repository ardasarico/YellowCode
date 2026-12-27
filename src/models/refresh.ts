// Fills a provider's catalog entry from a short-lived process of its own, when the entry is missing, was listed by
// another version, or lacks context windows. Runs on first need (the picker, the subagent tool), never at startup.
import type { AgentKind } from "../agent/agent.ts"
import type { AgentKindId } from "../agent/ids.ts"
import { log } from "../log/log.ts"
import { catalogFile, readCatalog, saveListed } from "./catalog.ts"

const PROBE_MS = 60_000

export type Probed = Pick<AgentKind, "id" | "detect" | "listModels">

const probes = new Map<AgentKindId, Promise<boolean>>()
// The providers whose windows were asked for in this run, by catalog file. One that failed is not asked again.
const asked = new Set<string>()

// True when the catalog holds the provider's list for the version installed now.
export function ensureCatalog(kind: Probed, cwd = process.cwd(), file = catalogFile()): Promise<boolean> {
  const running = probes.get(kind.id)
  if (running) return running
  const check = refresh(kind, cwd, file).finally(() => probes.delete(kind.id))
  probes.set(kind.id, check)
  return check
}

async function refresh(kind: Probed, cwd: string, file: string): Promise<boolean> {
  if (!kind.listModels) return false
  const found = await kind.detect().catch(() => null)
  if (!found?.installed || found.blocked !== null) return false
  const saved = readCatalog(file).providers[kind.id]
  const models = saved?.groups.flatMap((group) => group.models) ?? []
  // A list with no models is asked for again: the provider may not have been ready when it was saved.
  if (saved?.version !== found.version || models.length === 0) return probe(kind, found.version, cwd, file)
  // One a session told may lack context windows. It will do meanwhile.
  const key = `${file}\0${kind.id}\0${found.version}`
  if (!saved.probed && !asked.has(key) && models.some((model) => model.window === null)) {
    asked.add(key)
    void probe(kind, found.version, cwd, file)
  }
  return true
}

async function probe(kind: Probed, version: string, cwd: string, file: string): Promise<boolean> {
  if (!kind.listModels) return false
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("timed out")), PROBE_MS)
  })
  try {
    const groups = await Promise.race([kind.listModels(cwd), late])
    saveListed(kind.id, version, groups, file, true)
    log.info(`${kind.id}: models listed`, {
      groups: groups.length,
      models: groups.reduce((sum, group) => sum + group.models.length, 0),
    })
    return true
  } catch (error) {
    // The error can quote the agent's output, so only its length is logged.
    log.warn(`${kind.id}: listing the models failed`, { chars: String(error).length })
    return false
  } finally {
    clearTimeout(timer)
  }
}
