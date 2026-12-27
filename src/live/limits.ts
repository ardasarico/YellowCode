// The account limits the providers told in this run; nothing of them is kept for the next one.
import type { AgentKind } from "../agent/agent.ts"
import type { AgentKindId } from "../agent/ids.ts"
import type { LimitsSource, SeenLimits } from "../ui/usage/usage-dialog.tsx"
import type { Session } from "../session/types.ts"

type Limits = Session["usage"]["limits"]
type LimitsKind = Pick<AgentKind, "id" | "name" | "shortName" | "caps" | "limits">

export function createLimits(deps: {
  cwd: string
  kindOf: (id: AgentKindId) => LimitsKind | undefined
  // The provider in use.
  running: () => LimitsKind
  added: () => { id: AgentKindId; name: string }[]
}) {
  const seen = new Map<AgentKindId, SeenLimits>()

  const source: LimitsSource = {
    providers() {
      const { id, name } = deps.running()
      return [{ id, name }, ...deps.added().filter((one) => one.id !== id)].map((one) => ({
        id: one.id,
        name: one.name,
        short: deps.kindOf(one.id)?.shortName ?? one.name,
      }))
    },
    reads(id) {
      const kind = deps.kindOf(id)
      if (kind?.limits) return "now"
      return kind?.caps.limits ? "session" : "never"
    },
    seen: (id) => seen.get(id) ?? null,
    async read(id) {
      const limits = await deps.kindOf(id)?.limits?.(deps.cwd)
      if (!limits) throw new Error("the provider reported none")
      const read = { limits, at: Date.now() }
      seen.set(id, read)
      return read
    },
  }

  return {
    source,
    // What a session tells of its limits stands in for a provider that is not asked, or does not answer.
    told({ fiveHour, week, models }: Limits): void {
      const windows = [
        ...(fiveHour ? [{ minutes: 300, model: null, ...fiveHour }] : []),
        ...(week ? [{ minutes: 10_080, model: null, ...week }] : []),
        ...Object.entries(models).map(([model, { utilization, resetsAt, minutes }]) => ({
          minutes: minutes ?? 10_080,
          model,
          utilization,
          resetsAt,
        })),
      ]
      if (windows.length > 0) seen.set(deps.running().id, { limits: { plan: null, windows }, at: Date.now() })
    },
    // When the limit that is out now is free again; null when none is, or the provider in use does not say.
    stillOut: async (): Promise<number | null> => {
      const { id } = deps.running()
      if (source.reads(id) !== "now") return null
      const { limits } = await source.read(id)
      const full = limits.windows.filter((window) => window.model === null && window.utilization >= 1)
      return Math.max(0, ...full.map((window) => window.resetsAt ?? 0)) || null
    },
  }
}
