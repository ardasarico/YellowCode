import type { Detection } from "../../agent/agent.ts"
import { detectBinary } from "../shared/version.ts"
import { hostEnv } from "./connection/cli.ts"

const CLAUDE = {
  name: "Claude Code",
  command: "claude",
  oldest: "2.1.293",
  update: "claude update",
  // "2.1.305 (Claude Code)" gives "2.1.305".
  parse: (output: string) => /^(\d+\.\d+\.\d+\S*)/.exec(output.trim())?.[1] ?? null,
}

// The claude sessions start with.
export const detect = (): Promise<Detection> =>
  detectBinary(Bun.which("claude", { PATH: process.env["PATH"] ?? "" }), { ...CLAUDE, env: hostEnv() })
