import { BIG_FILE, gitEnv, SAFE_CONFIG } from "./rewind/common.ts"
import { type Spawned, spawnLimited } from "./spawn.ts"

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

export const gitRead = (
  args: string[],
  cwd: string,
  timeoutMs: number,
  { env = {}, stdin }: { env?: Record<string, string>; stdin?: string } = {},
) => spawnLimited(command(args), { cwd, env: gitEnv(env), timeoutMs, stdin })

// A filter runs its program on each changed file that is read, and .gitattributes says which files. Even one from the
// user's own config is not safe here: git-lfs runs commands the repository's config names. So a diff of the files on disk
// runs with every filter off.
const FILTERS = ["config", "--null", "--name-only", "--get-regexp", "^filter\\."]
const FILTER_OFF = { clean: "", smudge: "", process: "", required: "false" }

// `git diff` against the files on disk, without git's locks. Allowed to refresh the index it writes it, whatever
// --no-optional-locks says, so it may not, and a raw listing also names files of which only the time changed. `filters`
// names the filters that would have run. The caller gives no option that brings a program back.
export async function gitDiff(
  args: string[],
  cwd: string,
  timeoutMs: number,
): Promise<{ run: Spawned | null; filters: Set<string> }> {
  const listed = await gitRead(FILTERS, cwd, timeoutMs)
  const names = (listed?.stdout ?? "").split("\0").flatMap((key) => /^filter\.([\s\S]*)\.[^.]+$/.exec(key)?.[1] ?? [])
  const filters = new Set(names)
  // Not as -c arguments, which end a name at its first "=".
  const off = [...filters].flatMap((name) =>
    Object.entries(FILTER_OFF).map(([key, value]) => [`filter.${name}.${key}`, value] as const),
  )
  const env: Record<string, string> = { GIT_CONFIG_COUNT: String(off.length) }
  for (const [at, [key, value]] of off.entries()) {
    env[`GIT_CONFIG_KEY_${at}`] = key
    env[`GIT_CONFIG_VALUE_${at}`] = value
  }
  const safe = ["--no-ext-diff", "--no-textconv", "--submodule=short", "--ignore-submodules=dirty", "--no-color"]
  // Listing failed: which filters there are is not known, so nothing is read.
  if (listed === null || (listed.code ?? 2) > 1) return { run: null, filters }
  const diff = ["--no-optional-locks", ...BIG_FILE, "-c", "diff.autoRefreshIndex=false", "diff", ...safe, ...args]
  return { run: await gitRead(diff, cwd, timeoutMs, { env }), filters }
}
