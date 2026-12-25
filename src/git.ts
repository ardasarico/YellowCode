import { gitEnv, SAFE_CONFIG } from "./rewind/common.ts"
import { spawnLimited } from "./spawn.ts"

// The git calls YellowCode makes by itself in the user's project, before or without a yes to it: the repository's own
// config and objects may be anyone's, so they must not get a program run. A diff also takes --no-ext-diff and
// --no-textconv.
const command = (args: string[]) => ["git", ...SAFE_CONFIG, ...args]

// What it printed, trimmed; null when it failed or printed nothing.
export function gitSync(args: string[], cwd: string): string | null {
  try {
    const run = Bun.spawnSync(command(args), { cwd, env: gitEnv({}), stderr: "ignore", timeout: 2000 })
    return run.exitCode === 0 ? run.stdout.toString().trim() || null : null
  } catch {
    return null
  }
}

export const gitRead = (args: string[], cwd: string, timeoutMs: number) =>
  spawnLimited(command(args), { cwd, env: gitEnv({}), timeoutMs })
