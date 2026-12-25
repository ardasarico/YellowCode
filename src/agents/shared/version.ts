// The version a provider's binary gives, against the oldest one YellowCode was tested with. Nothing else of it runs.
import type { Detection } from "../../agent/agent.ts"
import { log } from "../../log/log.ts"
import { spawnLimited } from "../../spawn.ts"

const VERSION_TIMEOUT_MS = 5000

// Stands for a version text YellowCode cannot read. Such a provider still opens.
export const UNKNOWN_VERSION = "unknown"

const numbers = (version: string) =>
  version
    .split(".")
    .slice(0, 3)
    .map((part) => Number.parseInt(part, 10))

// What to tell of one older than `oldest`; nothing for any other, or for a version that cannot be read. An older one
// is not refused: none is known to fail, only none was tried.
function olderWarning(name: string, version: string, oldest: string, update: string): string | undefined {
  const given = numbers(version)
  const least = numbers(oldest)
  const at = least.findIndex((part, index) => given[index] !== part)
  const older = at >= 0 && (given[at] ?? Number.NaN) < (least[at] ?? 0)
  if (!older) return undefined
  return `${name} ${version} is older than ${oldest}, the oldest version YellowCode was tested with. Update it with \`${update}\`.`
}

// What `--version` printed; null when it failed.
export async function printedVersion(binary: string, env?: Record<string, string>): Promise<string | null> {
  const run = await spawnLimited([binary, "--version"], { timeoutMs: VERSION_TIMEOUT_MS, env }).catch(() => null)
  return run?.code === 0 ? run.stdout : null
}

export type Versioned = {
  name: string
  // The command the binary goes by.
  command: string
  // The oldest version the fixtures were recorded with.
  oldest: string
  update: string
  // The version in what `--version` printed.
  parse(output: string): string | null
  env?: Record<string, string>
}

export async function detectBinary(binary: string | null, about: Versioned): Promise<Detection> {
  if (!binary) return { installed: false }
  const output = await printedVersion(binary, about.env)
  if (output === null) {
    log.warn(`${about.command} --version failed`, binary)
    return { installed: false }
  }
  const version = about.parse(output) ?? UNKNOWN_VERSION
  if (version === UNKNOWN_VERSION) log.warn(`${about.command} --version gave no version`, binary)
  const warning = olderWarning(about.name, version, about.oldest, about.update)
  return { installed: true, version, blocked: null, signedIn: null, warning }
}

export const firstLine = (output: string): string => output.trim().split("\n")[0]?.trim() ?? ""
