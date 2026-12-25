import type { Detection } from "../../agent/agent.ts"
import { detectBinary, firstLine } from "../shared/version.ts"

export const findBinary = (path = process.env["PATH"] ?? ""): string | null => Bun.which("pi", { PATH: path })

// "1.4.0", "pi 1.4.0" and "v1.4.0" all give "1.4.0"; suffixes such as "-beta.2" stay.
export const parseVersion = (output: string): string | null =>
  /^(?:pi\s+)?v?(\d+\.\d+\.\d+\S*)$/.exec(firstLine(output))?.[1] ?? null

export const detect = (path?: string): Promise<Detection> =>
  detectBinary(findBinary(path), {
    name: "Pi",
    command: "pi",
    // Also the first whose plugins and MCP servers YellowCode can turn off.
    oldest: "1.4.0",
    update: "pi update",
    parse: parseVersion,
  })
