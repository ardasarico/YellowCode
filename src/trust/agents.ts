// What GitHub Copilot, Grok Build and fx run of a project whatever YellowCode was told, so its question about the folder
// has to be answered first.
import { readdirSync, readFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { parseJson, isRecord } from "../json.ts"
import { type FolderTrust, folderTrust, real, trustFolders } from "./folder.ts"

type Env = Record<string, string | undefined>

// Whether the project has hooks of `.github/hooks`: Copilot runs those from the first message on in every folder.
// A folder that cannot be read counts as having them.
export function copilotHooks(cwd: string, home = homedir()): boolean {
  return trustFolders(cwd, home).some(({ folder }) => {
    try {
      return readdirSync(join(folder, ".github/hooks")).some((name) => name.endsWith(".json"))
    } catch (error) {
      return !missing(error)
    }
  })
}

const missing = (error: unknown) =>
  error instanceof Error && "code" in error && (error.code === "ENOENT" || error.code === "ENOTDIR")

const under = (path: string, folder: string) => path === folder || path.startsWith(folder === "/" ? "/" : `${folder}/`)

// The folders in Copilot's own list, each with its subfolders; null when the file cannot be read for sure.
function copilotList(text: string): string[] | null {
  const json = parseJson(text.replace(/^\s*\/\/.*$/gm, ""))
  if (!json.ok || !isRecord(json.value)) return null
  const list = json.value["trustedFolders"] ?? []
  return Array.isArray(list) ? list.filter((one): one is string => typeof one === "string") : null
}

// The folders in Grok's own list, each alone.
function grokList(text: string): string[] | null {
  try {
    const list: unknown = Bun.TOML.parse(text)
    const folders = isRecord(list) ? (list["folders"] ?? {}) : null
    if (!isRecord(folders)) return null
    return Object.entries(folders).flatMap(([folder, entry]) =>
      isRecord(entry) && entry["trusted"] === false ? [] : [folder],
    )
  } catch {
    return null
  }
}

// The folders whose servers or hooks the user said yes to in fx, each alone: a workspace of its settings, or a folder of
// its list for hooks. fx knows a server by its name, whatever the project makes of it later.
function fxList(text: string): string[] | null {
  const json = parseJson(text)
  if (!json.ok || !isRecord(json.value)) return null
  const { workspaces = {}, folders = [] } = json.value
  if (!isRecord(workspaces) || !Array.isArray(folders)) return null
  const served = Object.entries(workspaces).flatMap(([folder, entry]) => {
    if (!isRecord(entry)) return []
    const some = entry["enabledMcpjsonServers"]
    return entry["enableAllProjectMcpServers"] === true || (Array.isArray(some) && some.length > 0) ? [folder] : []
  })
  return [...served, ...folders.filter((one): one is string => typeof one === "string")]
}

const alone = (path: string, folder: string) => path === folder

const LISTS = {
  copilot: { files: ["config.json"], home: "COPILOT_HOME", own: ".copilot", read: copilotList, covers: under },
  grok: {
    files: ["trusted_folders.toml"],
    home: "GROK_HOME",
    own: ".grok",
    read: grokList,
    covers: alone,
  },
  fx: { files: ["settings.json", "hooks-trust.json"], home: "FX_HOME", own: ".fx", read: fxList, covers: alone },
}

// Whether the agent's own list trusts the folder. It then loads the project's hooks and MCP servers as soon as a session
// opens, and no option of ours stops it. A list that cannot be read counts as a yes.
export function agentTrusts(agent: keyof typeof LISTS, cwd: string, env: Env = process.env, home = homedir()): boolean {
  const { files, home: variable, own, read, covers } = LISTS[agent]
  const folders = trustFolders(cwd, home).map(({ folder }) => folder)
  return files.some((file) => {
    let text: string
    try {
      text = readFileSync(join(env[variable] || join(home, own), file), "utf8")
    } catch (error) {
      return !missing(error)
    }
    const listed = read(text)
    return listed === null || listed.map(real).some((one) => folders.some((folder) => covers(folder, one)))
  })
}

// What must not happen yet in the folder: the agent's start, or only a message to it. `trust` is why: no answer, or a no.
export type FolderGate = { holds: "start" | "messages"; trust: Exclude<FolderTrust, "trusted"> }

export function folderGate(agent: keyof typeof LISTS, cwd: string): FolderGate | null {
  const trust = folderTrust(cwd)
  if (trust === "trusted") return null
  if (agentTrusts(agent, cwd)) return { holds: "start", trust }
  return agent === "copilot" && copilotHooks(cwd) ? { holds: "messages", trust } : null
}
