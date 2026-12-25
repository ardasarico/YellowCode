// The names of claude's own MCP servers that start a program. claude starts them in the session's folder and has no way
// to move them, so they stay off while the folder has no yes. Only names are kept: the file holds keys and account
// details too.
import { readFileSync } from "node:fs"
import { homedir } from "node:os"
import { isAbsolute, join } from "node:path"
import { z } from "zod"
import { parseJson } from "../../json.ts"
import { folderTrusted, real, trustRoot } from "../../trust/folder.ts"

const Servers = z.record(z.string(), z.object({ url: z.unknown().optional() })).optional()
const Config = z.object({
  mcpServers: Servers,
  projects: z.record(z.string(), z.object({ mcpServers: Servers }).optional().catch(undefined)).optional(),
})

// claude takes a settings value it cannot read as none at all, and this is what it takes as a name there.
const NAME = /^[A-Za-z0-9_-]+$/
const MAX_NAMES = 200

export const claudeConfigFile = () => join(process.env["CLAUDE_CONFIG_DIR"] || homedir(), ".claude.json")

// Null when they cannot be told, and every one of claude's own has to stay off.
export function programServers(cwd: string, file = claudeConfigFile()): string[] | null {
  let text: string
  try {
    text = readFileSync(file, "utf8")
  } catch (error) {
    return error instanceof Error && "code" in error && error.code === "ENOENT" ? [] : null
  }
  const json = parseJson(text)
  const config = json.ok ? Config.safeParse(json.value) : null
  if (!config?.success) return null
  const here = real(cwd)
  const root = trustRoot(cwd)
  const holds = (folder: string) => folder === root || folder === "/" || `${here}/`.startsWith(`${folder}/`)
  const lists = [
    config.data.mcpServers,
    ...Object.entries(config.data.projects ?? {}).flatMap(([folder, project]) =>
      isAbsolute(folder) && holds(real(folder)) ? [project?.mcpServers] : [],
    ),
  ]
  const names = [
    ...new Set(
      lists.flatMap((list) =>
        Object.entries(list ?? {}).flatMap(([name, server]) => (typeof server.url === "string" ? [] : [name])),
      ),
    ),
  ]
  return names.length > MAX_NAMES || names.some((name) => !NAME.test(name)) ? null : names
}

export const serversOff = (cwd: string): string[] | null => (folderTrusted(cwd) ? [] : programServers(cwd))
