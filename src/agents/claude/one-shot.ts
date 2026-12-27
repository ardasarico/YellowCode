import { z } from "zod"
import type { OneShotOptions } from "../../agent/agent.ts"
import { parseJson } from "../../json.ts"
import { log } from "../../log/log.ts"
import { hostEnv, projectArgs } from "./connection/cli.ts"
import { spawnLimited } from "../../spawn.ts"

const ONE_SHOT_TIMEOUT_MS = 30_000
const Result = z.looseObject({ result: z.string() })

// Asks Haiku, or the model named, through the claude binary, with no tools, customizations or saved session. `from`
// is resumed as a copy that is not saved either.
export async function oneShot(prompt: string, cwd: string, options: OneShotOptions = {}): Promise<string | null> {
  const model = `--model=${options.model?.id ?? "haiku"}`
  const from = options.from ? ["--resume", options.from.id, "--fork-session"] : []
  const run = await spawnLimited(
    [
      "claude",
      ...projectArgs(cwd),
      "-p",
      model,
      ...from,
      "--safe-mode",
      "--no-session-persistence",
      "--tools",
      "",
      "--output-format=json",
    ],
    {
      cwd,
      env: hostEnv(),
      stdin: prompt,
      timeoutMs: options.timeoutMs ?? ONE_SHOT_TIMEOUT_MS,
      onQuit: () => {},
    },
  )
  if (run?.code !== 0) {
    log.warn("one-shot failed", { code: run?.code ?? null, late: run === null, stderrChars: run?.stderr.length ?? 0 })
    log.debug("one-shot stderr", run?.stderr ?? "")
    // An API error comes as the result, with a failing exit code.
    const said = run ? parseJson(run.stdout) : null
    const error = said?.ok ? Result.safeParse(said.value) : null
    options.failed?.(run ? (error?.data?.result ?? "") : "No answer in time")
    return null
  }
  const output = run.stdout
  const json = parseJson(output)
  const result = json.ok ? Result.safeParse(json.value) : null
  if (!result?.success) {
    log.warn("one-shot: unexpected output", { chars: output.length })
    log.debug("one-shot output", output.slice(0, 500))
    return null
  }
  return result.data.result
}
