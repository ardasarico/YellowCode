// The account's plan and limits out of a get_usage answer, claude's own words for them in its /usage.
import type { AccountLimits, AccountWindow } from "../../agent/agent.ts"
import { usageReply } from "../../protocol/messages.ts"
import type { z } from "zod"
import { probing } from "./probe.ts"

const LIMITS_MS = 20_000
const FIVE_HOURS = 300
const WEEK = 7 * 24 * 60

type Window = { utilization: number | null; resets_at: string | null }

// A window nothing was used of yet has no reset time.
function windowOf(minutes: number, model: string | null, window: Window | null | undefined): AccountWindow[] {
  if (!window || window.utilization === null) return []
  const resetsAt = window.resets_at === null ? Number.NaN : Date.parse(window.resets_at)
  return [{ minutes, model, utilization: window.utilization / 100, resetsAt: Number.isNaN(resetsAt) ? null : resetsAt }]
}

export function accountLimits(usage: z.output<typeof usageReply>): AccountLimits {
  const limits = usage.rate_limits
  const scoped = limits?.model_scoped ?? []
  return {
    plan: usage.subscription_type ?? null,
    windows: [
      ...windowOf(FIVE_HOURS, null, limits?.five_hour),
      ...windowOf(WEEK, null, limits?.seven_day),
      ...(scoped.length > 0
        ? scoped.flatMap((window) => windowOf(WEEK, window.display_name, window))
        : [...windowOf(WEEK, "Opus", limits?.seven_day_opus), ...windowOf(WEEK, "Sonnet", limits?.seven_day_sonnet)]),
    ],
  }
}

export const readLimits = (cwd: string): Promise<AccountLimits> =>
  probing(cwd, LIMITS_MS, async (ask) => {
    await ask("initialize")
    const usage = usageReply.safeParse(await ask("get_usage", { skip_behaviors: true }))
    if (!usage.success) throw new Error("unexpected reply")
    return accountLimits(usage.data)
  })
