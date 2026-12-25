import type { Detection } from "../../agent/agent.ts"
import { log } from "../../log/log.ts"
import { hostEnv } from "../../source/claude-cli.ts"
import { spawnLimited } from "../../spawn.ts"
import { olderWarning, UNKNOWN_VERSION } from "../shared/version.ts"

const VERSION_TIMEOUT_MS = 5000
// The oldest version the fixtures were recorded with.
const OLDEST = "2.1.293"

// "2.1.305 (Claude Code)" gives "2.1.305".
function parseVersion(output: string): string | null {
  return /^(\d+\.\d+\.\d+\S*)/.exec(output.trim())?.[1] ?? null
}

// Asks the claude sessions start with for its version; nothing else runs.
export async function detect(): Promise<Detection> {
  const binary = Bun.which("claude", { PATH: process.env["PATH"] ?? "" })
  if (!binary) return { installed: false }
  const result = await spawnLimited([binary, "--version"], { timeoutMs: VERSION_TIMEOUT_MS, env: hostEnv() }).catch(
    () => null,
  )
  if (result?.code !== 0) {
    log.warn("claude --version failed", binary)
    return { installed: false }
  }
  const version = parseVersion(result.stdout) ?? UNKNOWN_VERSION
  if (version === UNKNOWN_VERSION) log.warn("claude --version gave no version", binary)
  const warning = olderWarning("Claude Code", version, OLDEST, "claude update")
  return { installed: true, version, blocked: null, signedIn: null, warning }
}
