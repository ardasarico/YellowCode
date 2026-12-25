import type { Detection } from "../../agent/agent.ts"
import { log } from "../../log/log.ts"
import { spawnLimited } from "../../spawn.ts"
import type { Profile } from "./profile.ts"

const VERSION_TIMEOUT_MS = 5000

export const findBinary = ({ binary }: Pick<Profile, "binary">, path = process.env["PATH"] ?? ""): string | null =>
  Bun.which(binary, { PATH: path })

export const blockedBy = ({ minimum }: Pick<Profile, "minimum">, version: string): string | null =>
  Bun.semver.order(version, minimum) === -1 ? `needs ${minimum} or newer` : null

// Asks the binary for its version only; nothing of ACP is started. One older than the profile's minimum is blocked: an
// old `grok` is another program, and an old Copilot lacks what YellowCode builds on.
export async function detect(profile: Profile, path?: string): Promise<Detection> {
  const binary = findBinary(profile, path)
  if (!binary) return { installed: false }
  const result = await spawnLimited([binary, "--version"], { timeoutMs: VERSION_TIMEOUT_MS }).catch(() => null)
  const version = result?.code === 0 ? profile.version(result.stdout) : null
  if (version === null) {
    log.warn(`${profile.binary} --version gave no version`, binary)
    return { installed: false }
  }
  return { installed: true, version, blocked: blockedBy(profile, version), signedIn: null }
}
