// The models claude lists, read from a claude that runs no turn: initialize, then per model set_model and
// get_context_usage for its window.
/* oxlint-disable no-await-in-loop -- one model at a time on one claude */
import { z } from "zod"
import type { ModelGroup, ModelRow } from "../../agent/lists.ts"
import { modelsOf } from "./lists.ts"
import { probing } from "./probe.ts"

const PROBE_MS = 30_000

const initialized = z.looseObject({ models: z.array(z.unknown()) })
const usage = z.looseObject({ maxTokens: z.number().int().positive() })

const group = (models: ModelRow[]): ModelGroup[] => [{ provider: null, applies: "now", models }]

// set_model takes claude about a second for each older model, and only one at a time gives the right windows.
export const listModels = (cwd: string, early?: (groups: ModelGroup[]) => void): Promise<ModelGroup[]> =>
  probing(cwd, PROBE_MS, async (ask) => {
    const listed = initialized.safeParse(await ask("initialize"))
    if (!listed.success) throw new Error("claude listed no models")
    const rows = modelsOf(listed.data.models)
    if (rows.length > 0) early?.(group(rows))
    const models: ModelRow[] = []
    for (const row of rows) {
      const window = await ask("set_model", { model: row.ref.id })
        .then(() => ask("get_context_usage", { detail: "summary" }))
        .then(
          (answer) => usage.safeParse(answer).data?.maxTokens ?? null,
          () => null,
        )
      models.push({ ...row, window })
    }
    return group(models)
  })
