// What was last used in each project, on this machine: the provider, and of each provider the model, the effort and the
// permission mode. A new session of the project starts with them. One small file for each project, so windows in other
// projects never write over each other's.
import { readFileSync } from "node:fs"
import { z } from "zod"
import type { AgentKindId, ModeId } from "../agent/ids.ts"
import type { EffortRow, ModeRow } from "../agent/lists.ts"
import { parseJson } from "../json.ts"
import { log } from "../log/log.ts"
import { memoryProject } from "../memory/store.ts"
import { homePath, projectFolder } from "../paths.ts"
import { defaultModeIn, type LastModel, startModeIn, type StoredSettings } from "./settings-file.ts"
import { saveFile } from "../files.ts"

const Used = z.object({
  model: z.object({ provider: z.string().nullable(), id: z.string() }).optional(),
  effort: z.string().optional(),
  mode: z.string().optional(),
})
export type Used = z.infer<typeof Used>

const Last = z.object({ version: z.literal(1), provider: z.string().optional(), providers: z.record(z.string(), Used) })
type Last = Omit<z.infer<typeof Last>, "version">

// Every worktree of a repository is one project, as for its memory.
const lastFile = (cwd: string): string => homePath("projects", `${projectFolder(memoryProject(cwd))}.json`)

function readLast(path: string): Last {
  try {
    const json = parseJson(readFileSync(path, "utf8"))
    const found = json.ok ? Last.safeParse(json.value).data : undefined
    if (found) return found
  } catch {}
  return { providers: {} }
}

export const lastUsed = (cwd: string, provider: AgentKindId, path = lastFile(cwd)): Used =>
  readLast(path).providers[provider] ?? {}

// What a start in the project opens: what it was last used with, else the model last used anywhere.
export function lastOpened(cwd: string, saved: StoredSettings, path = lastFile(cwd)): LastModel | undefined {
  const { provider, providers } = readLast(path)
  if (provider === undefined || saved.providers?.includes(provider) === false) return saved.lastModel
  return { provider, ref: providers[provider]?.model ?? null }
}

// `moves` false: the project's next start stays with the provider it had, as after a run that --model started.
export function keepUsed(cwd: string, provider: AgentKindId, used: Used, path = lastFile(cwd), moves = true): void {
  const last = readLast(path)
  const before = last.providers[provider]
  const next: Last = {
    provider: moves ? provider : last.provider,
    providers: { ...last.providers, [provider]: { ...before, ...used } },
  }
  if (JSON.stringify(next) === JSON.stringify({ provider: last.provider, providers: last.providers })) return
  try {
    saveFile(path, JSON.stringify({ version: 1, ...next }))
  } catch (error) {
    log.warn("cannot keep what this project was last used with", error)
  }
}

// A mode that asks nothing is never kept, nor one the agent does not list.
export function keepMode(
  cwd: string,
  provider: AgentKindId,
  id: ModeId,
  rows: ModeRow[],
  path = lastFile(cwd),
  moves = true,
): void {
  const row = rows.find((mode) => mode.id === id && mode.group === null)
  if (row && row.kind !== "bypass") keepUsed(cwd, provider, { mode: id }, path, moves)
}

// The mode a new session starts in: the start mode of /settings, else the project's last one.
export const startModeOf = (saved: StoredSettings, provider: AgentKindId, last: Used): ModeId | null =>
  defaultModeIn(saved, provider) ?? last.mode ?? startModeIn(saved, provider)

// The levels differ by model, so one the model does not list is left out. `null`: its levels are not known yet.
export const startEffortOf = (last: Used, efforts: EffortRow[] | null): string | null =>
  last.effort !== undefined && (efforts === null || efforts.some((level) => level.id === last.effort))
    ? last.effort
    : null
