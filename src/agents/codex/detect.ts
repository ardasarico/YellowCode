import type { Detection } from "../../agent/agent.ts"
import { detectBinary, firstLine } from "../shared/version.ts"

export const findBinary = (path = process.env["PATH"] ?? ""): string | null => Bun.which("codex", { PATH: path })

// "codex-cli 0.165.0", "codex 0.165.0" and "0.165.0" all give "0.165.0"; suffixes such as "-alpha.1" stay.
export const parseVersion = (output: string): string | null =>
  /^(?:codex(?:-cli)?\s+)?v?(\d+\.\d+\.\d+\S*)$/.exec(firstLine(output))?.[1] ?? null

// Any version is let through: app-server says what it can do once it runs.
export const detect = (path?: string): Promise<Detection> =>
  detectBinary(findBinary(path), {
    name: "Codex",
    command: "codex",
    oldest: "0.165.0",
    update: "codex update",
    parse: parseVersion,
  })
