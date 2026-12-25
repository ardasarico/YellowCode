import { homedir } from "node:os"
import { join } from "node:path"
import type { Detection } from "../../agent/agent.ts"
import { detectBinary, firstLine } from "../shared/version.ts"

// The installer puts opencode in ~/.opencode/bin, which is not always on PATH.
export function findBinary(path = process.env["PATH"] ?? "", home = homedir()): string | null {
  return Bun.which("opencode", { PATH: path }) ?? Bun.which("opencode", { PATH: join(home, ".opencode", "bin") })
}

const OPENCODE = {
  name: "opencode",
  command: "opencode",
  // A folder without a yes needs a newer one (private-service.ts).
  oldest: "2.2.0",
  update: "opencode upgrade",
  // "opencode v2.2.0", "v2.2.0" and "2.2.0" all give "2.2.0".
  parse: (output: string) => /^(?:opencode\s+)?v?(\d+\.\d+\.\d+\S*)$/.exec(firstLine(output))?.[1] ?? null,
}

export async function detect(path?: string, home?: string): Promise<Detection> {
  const found = await detectBinary(findBinary(path, home), OPENCODE)
  // opencode 1 speaks another protocol.
  return found.installed && Number(found.version.split(".")[0]) < 2
    ? { ...found, blocked: "needs opencode 2, run `opencode upgrade`", warning: undefined }
    : found
}
