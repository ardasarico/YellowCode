import { log } from "../../../log/log.ts"
import { spawnLimited } from "../../../spawn.ts"
import { folderTrusted } from "../../../trust/folder.ts"

// `code` is null when claude did not end in time and was stopped.
export type CliResult = { code: number | null; stdout: string; stderr: string }

const CLI_TIMEOUT_MS = 20_000

// Variables claude puts on the processes it starts (2.1.305) that mark them as children of its session. Its settings
// editors refuse to run under them, and they describe that session rather than the user's setup, which every other
// variable may be (a proxy, Bedrock, no nonessential traffic). claude also sets AI_AGENT and TRACEPARENT there; their
// names are not claude's own, so they are kept.
const SESSION_MARKERS = new Set([
  "CLAUDECODE",
  "CLAUDE_CODE_CHILD_SESSION",
  "CLAUDE_CODE_SESSION_ID",
  "CLAUDE_CODE_SESSION_ATTENDED",
  "CLAUDE_CODE_ENTRYPOINT",
  "CLAUDE_PID",
  "CLAUDE_EFFORT",
])

export function hostEnv(env: Record<string, string | undefined> = process.env): Record<string, string> {
  const kept: Record<string, string> = {}
  for (const [key, value] of Object.entries(env))
    if (value !== undefined && !SESSION_MARKERS.has(key)) kept[key] = value
  return kept
}

// In a folder without the user's yes only their own settings load: no project hook, env, helper, plugin, MCP server, skill
// or CLAUDE.md. --safe-mode alone still takes the project's env and apiKeyHelper, which can name another API address.
export const projectArgs = (cwd: string): string[] => (folderTrusted(cwd) ? [] : ["--setting-sources=user"])

// The editors do not lock their files, so two runs at once could lose a write.
let queue: Promise<unknown> = Promise.resolve()

// One `claude <args>` run in the session's project, with the binary the session runs, after any run before it.
// Settings files change only through claude itself.
export function runClaude(args: string[], options: { cwd: string; stdin?: string; timeoutMs?: number }) {
  const run = queue.then(() => runNow(args, options))
  queue = run.catch(() => {})
  return run
}

async function runNow(
  args: string[],
  { timeoutMs = CLI_TIMEOUT_MS, ...options }: { cwd: string; stdin?: string; timeoutMs?: number },
): Promise<CliResult> {
  const started = performance.now()
  // The next run waits for this one, which spawnLimited always ends.
  const run = await spawnLimited(["claude", ...args], { ...options, env: hostEnv(), timeoutMs })
  const result = { ...(run ?? { code: null, stdout: "" }), stderr: Bun.stripANSI(run?.stderr ?? "").trim() }
  log.info(`claude ${args.join(" ")}`, { code: result.code, ms: Math.round(performance.now() - started) })
  return result
}
