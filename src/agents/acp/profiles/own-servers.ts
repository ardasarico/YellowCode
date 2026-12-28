// The MCP servers the user set up in Copilot, Grok and fx themselves. All start them in the session's folder, where a
// program found by name, such as with `npx`, can be the project's own. Their entries hold keys, so only the names go
// further than this, and what each one runs.
import { readFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { parseJson, isRecord } from "../../../json.ts"
import { identityOf, type ServerIdentity } from "../../../mcp/safe-text.ts"
import { programServers } from "../../claude/own-mcp.ts"
import { at } from "../wire.ts"

type Env = Record<string, string | undefined>
export type OwnServer = { name: string; program: boolean; identity: ServerIdentity | null }

// Null when there is a file that cannot be read.
function read(path: string): string | null {
  try {
    return readFileSync(path, "utf8")
  } catch (error) {
    return error instanceof Error && "code" in error && error.code === "ENOENT" ? "" : null
  }
}

function serversIn(text: string | null): OwnServer[] {
  const json = parseJson((text ?? "").replace(/^\s*\/\/.*$/gm, ""))
  const servers = json.ok ? at(json.value, "mcpServers") : null
  if (!isRecord(servers)) return []
  return Object.entries(servers).map(([name, entry]) => ({
    name,
    program: typeof at(entry, "url") !== "string",
    identity: identityOf(entry),
  }))
}

export const copilotServers = (env: Env = process.env, home = homedir()): OwnServer[] =>
  serversIn(read(join(env["COPILOT_HOME"] || join(home, ".copilot"), "mcp-config.json")))

export const fxServers = (env: Env = process.env, home = homedir()): OwnServer[] =>
  serversIn(read(join(env["FX_HOME"] || join(home, ".fx"), "mcp.json")))

// Whether Grok's own config has a server that starts a program. Nothing of ours turns one of those off, and Grok leaves
// its `cwd` out. A config that cannot be read counts as a yes.
export function grokPrograms(env: Env = process.env, home = homedir()): boolean {
  const folder = env["GROK_HOME"] || join(home, ".grok")
  return ["config.toml", "managed_config.toml"].some((name) => {
    const text = read(join(folder, name))
    if (text === null) return true
    try {
      const servers = at(Bun.TOML.parse(text), "mcp_servers")
      return (
        isRecord(servers) &&
        Object.values(servers).some(
          (entry) => typeof at(entry, "command") === "string" && at(entry, "enabled") !== false,
        )
      )
    } catch {
      return true
    }
  })
}

// Those Grok takes from Claude Code and Cursor, which a variable each turns off.
export const grokBorrowed = (cwd: string, home = homedir()): string[] => [
  ...new Set([
    ...(programServers(cwd) ?? []),
    ...serversIn(read(join(home, ".cursor", "mcp.json"))).map(({ name }) => name),
  ]),
]
