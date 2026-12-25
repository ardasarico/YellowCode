// opencode's primary agents are its modes. The list comes through the allowlist, since an agent carries its provider
// request settings and headers.
import { z } from "zod"
import type { ModeId } from "../../agent/ids.ts"
import type { ModeKind, ModeRow } from "../../agent/lists.ts"
import type { WireModel } from "./translate.ts"
import { agentRow, readAllowed } from "./allow.ts"
import { planFolders } from "./plan.ts"
import type { Clock } from "./sse.ts"
import type { Query, Transport } from "./transport.ts"
import { answerOf, dataOf, rowsOf } from "./wire/envelope.ts"
import type { Rule } from "./wire/session.ts"

type AgentRow = z.output<typeof agentRow>

export const BUILD = "build"
const KINDS: Record<string, ModeKind> = { [BUILD]: "auto", plan: "plan" }

export type Modes = {
  rows: ModeRow[]
  // Where the plan modes write their plans, as opencode patterns.
  planFolders: string[]
  // The modes that run a model of their own while the session has no pick.
  models: Map<string, WireModel>
  // Each mode's permission rules, the config's among them.
  permissions: Map<string, Rule[]>
}

// An "all" agent runs as a primary one too. opencode lists its default agent first.
export function modesOf(agents: AgentRow[]): Modes {
  const primary = agents.filter((agent) => agent.mode !== "subagent" && agent.hidden !== true)
  const rows = primary.map((agent): ModeRow => ({
    id: agent.id,
    label: agent.id,
    description: agent.description ?? "",
    kind: KINDS[agent.id] ?? "other",
    cycle: true,
    available: true,
    group: null,
  }))
  const plans = primary.filter((agent) => KINDS[agent.id] === "plan")
  const models = new Map(primary.flatMap((agent) => (agent.model ? [[agent.id, agent.model] as const] : [])))
  const permissions = new Map(primary.map((agent) => [agent.id, agent.permissions ?? []] as const))
  return { rows, planFolders: plans.flatMap((agent) => planFolders(agent.permissions ?? [])), models, permissions }
}

// Null when opencode did not list them.
export async function readModes(transport: Transport, query?: Query): Promise<Modes | null> {
  const data = await readAllowed(transport, "/api/agent", "the agents", query)
  return Array.isArray(data) ? modesOf(rowsOf(data, agentRow, "agent")) : null
}

export const POLL_MS = 150
export const POLLS = 20

// The service answers with no agents while it is still loading a folder, and on the first folder it loads it may list
// its own before the project's. True when the list was read and is empty, or lacks `wanted`.
export const unlisted = (modes: Modes | null, wanted: ModeId | null) =>
  modes !== null && (modes.rows.length === 0 || (wanted !== null && !modes.rows.some((row) => row.id === wanted)))

// A folder still loading also lists opencode's own free models alone, and names one of them as the default. Its
// plugins, the built-in ones among them, are listed only once it has loaded, so this waits for those, for a while.
export async function awaitLoaded(transport: Transport, clock: Clock): Promise<void> {
  for (let poll = 0; poll < POLLS; poll++) {
    // oxlint-disable-next-line no-await-in-loop -- polls a folder that is loading
    const reply = await transport.request({ method: "GET", path: "/api/plugin" }).catch(() => null)
    const listed = reply ? answerOf(reply, dataOf(z.array(z.unknown())), "plugins") : null
    // Only an empty list says it is still loading. Nothing of its rows is kept.
    if (listed?.kind !== "ok" || listed.value.data.length > 0) return
    // oxlint-disable-next-line no-await-in-loop -- polls a folder that is loading
    await clock.sleep(POLL_MS, new AbortController().signal)
  }
}

// Reads such a list again for a while; gives the last read.
export async function pollModes(transport: Transport, wanted: ModeId | null, clock: Clock): Promise<Modes | null> {
  let modes: Modes | null = null
  for (let poll = 0; poll < POLLS; poll++) {
    // oxlint-disable-next-line no-await-in-loop -- polls a folder that is loading
    await clock.sleep(POLL_MS, new AbortController().signal)
    // oxlint-disable-next-line no-await-in-loop -- polls a folder that is loading
    modes = await readModes(transport)
    if (!unlisted(modes, wanted)) break
  }
  return modes
}
