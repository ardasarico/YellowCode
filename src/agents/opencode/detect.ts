import { homedir } from "node:os"
import { join } from "node:path"
import type { Detection } from "../../agent/agent.ts"
import { detectBinary, firstLine, UNKNOWN_VERSION } from "../shared/version.ts"

// The first version seen to keep a project's config off in a folder without a yes (private-service.ts). opencode 1 speaks
// another protocol.
export const OLDEST = "2.4.3"

// The installer puts opencode in ~/.opencode/bin, which is not always on PATH.
export function findBinary(path = process.env["PATH"] ?? "", home = homedir()): string | null {
  return Bun.which("opencode", { PATH: path }) ?? Bun.which("opencode", { PATH: join(home, ".opencode", "bin") })
}

const OPENCODE = {
  name: "opencode",
  command: "opencode",
  oldest: OLDEST,
  update: "opencode upgrade",
  // "opencode v2.2.0", "v2.2.0" and "2.2.0" all give "2.2.0".
  parse: (output: string) => /^(?:opencode\s+)?v?(\d+\.\d+\.\d+\S*)$/.exec(firstLine(output))?.[1] ?? null,
}

export async function detect(path?: string, home?: string): Promise<Detection> {
  const found = await detectBinary(findBinary(path, home), OPENCODE)
  if (!found.installed || found.version === UNKNOWN_VERSION || Bun.semver.order(found.version, OLDEST) >= 0)
    return found
  return { ...found, blocked: `needs opencode ${OLDEST} or newer, run \`opencode upgrade\``, warning: undefined }
}
