import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { dirname } from "node:path"
import { z } from "zod"
import { parseJson } from "../../json.ts"
import { cachePath } from "../../paths.ts"
import { log } from "../../log/log.ts"
import { Agents, MOD_ID, Version } from "../manifest.ts"

const LIST_URL = "https://raw.githubusercontent.com/ardasarico/YellowCode/main/mods.json"

// Neither part is "." or "..", which would change the address asked for.
export const REPO = /^(?!\.{1,2}\/)[\w.-]+\/(?!\.{1,2}$)[\w.-]+$/
export const SHA = /^[0-9a-f]{40}$/

const ListedMod = z.object({
  id: z.string().regex(MOD_ID, "must be lowercase words joined by -"),
  name: z.string().min(1),
  description: z.string(),
  repo: z.string().regex(REPO, "must be owner/repo"),
  version: Version,
  sha: z.string().regex(SHA, "must be a full 40-character commit SHA"),
  treeHash: z.string().regex(/^sha256-[A-Za-z0-9+/]{43}=$/, "must be sha256-<base64>"),
  api: z.string().min(1),
  agents: Agents,
})

const Revoked = z.object({
  id: z.string().regex(MOD_ID, "must be lowercase words joined by -"),
  versions: z.union([z.array(z.string()), z.literal("all")]),
  shas: z.array(z.string().regex(SHA, "must be a full 40-character commit SHA")).optional(),
  reason: z.string().min(1),
})

// What is left of a revoke that cannot be read but still names its mod.
const Named = z.object({ id: Revoked.shape.id, reason: Revoked.shape.reason.catch("its revoke entry cannot be read") })

// mods.json also has a "format" number, raised when its meaning changes; nothing is refused over it.
const ListFile = z.object({ mods: z.array(z.unknown()), revoked: z.array(z.unknown()) })

export type ListedMod = z.output<typeof ListedMod>
type Revoked = z.output<typeof Revoked>
export type ModList = { mods: ListedMod[]; revoked: Revoked[] }
// `problems` names the entries that could not be read.
export type ListResult = { ok: true; list: ModList; problems: string[] } | { ok: false; problem: string }

function describe(path: PropertyKey[], error: z.ZodError): string {
  const issue = error.issues[0]
  const where = [...path, ...(issue?.path ?? [])].map(String).join(".") || "list"
  return `mods.json: ${where}: ${issue?.message ?? "invalid"}`
}

// Unknown fields are ignored, and one entry that cannot be read leaves the others.
export function parseList(value: unknown): ListResult {
  const file = ListFile.safeParse(value)
  if (!file.success) return { ok: false, problem: describe([], file.error) }
  const problems: string[] = []
  const mods: ListedMod[] = []
  for (const [index, entry] of file.data.mods.entries()) {
    const parsed = ListedMod.safeParse(entry)
    if (!parsed.success) problems.push(describe(["mods", index], parsed.error))
    else if (mods.some((mod) => mod.id === parsed.data.id))
      problems.push(`mods.json: mods.${index}.id: is listed twice`)
    else mods.push(parsed.data)
  }
  const revoked = file.data.revoked.flatMap((entry, index): Revoked[] => {
    const parsed = Revoked.safeParse(entry)
    if (parsed.success) return [parsed.data]
    problems.push(describe(["revoked", index], parsed.error))
    // Dropping it would turn a revoked mod back on, so it takes every version off.
    const named = Named.safeParse(entry).data
    return named ? [{ ...named, versions: "all" }] : []
  })
  return { ok: true, list: { mods, revoked }, problems }
}

export async function fetchList(): Promise<ListResult> {
  const url = process.env["YELLOWCODE_MOD_LIST"] ?? LIST_URL
  let text: string
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(15_000) })
    if (!response.ok) return { ok: false, problem: `mod list: HTTP ${response.status}` }
    text = await response.text()
  } catch (error) {
    return { ok: false, problem: `mod list: ${error instanceof Error ? error.message : String(error)}` }
  }
  const json = parseJson(text)
  if (!json.ok) return { ok: false, problem: "mods.json is not valid JSON" }
  const parsed = parseList(json.value)
  if (parsed.ok) for (const problem of parsed.problems) log.warn(`mod list: ${problem}`)
  return parsed
}

const fetchedListeners = new Set<(list: ModList) => void>()

// Called with each list refreshList fetched, once it is cached.
export function onListFetched(listener: (list: ModList) => void): () => void {
  fetchedListeners.add(listener)
  return () => fetchedListeners.delete(listener)
}

// Fetches the list and caches it when that worked.
export async function refreshList(now = Date.now()): Promise<ListResult> {
  const fetched = await fetchList()
  if (fetched.ok) {
    writeCachedList(fetched.list, now)
    for (const listener of fetchedListeners) listener(fetched.list)
  }
  return fetched
}

const cacheFile = () => cachePath("mods.json")

const CachedList = z.object({ fetchedAt: z.number(), list: z.unknown() })

export type CachedList = { fetchedAt: number; list: ModList }

export function readCachedList(): CachedList | null {
  let text: string
  try {
    text = readFileSync(cacheFile(), "utf8")
  } catch {
    return null
  }
  const json = parseJson(text)
  if (!json.ok) return null
  const cached = CachedList.safeParse(json.value).data
  const parsed = cached ? parseList(cached.list) : null
  return cached && parsed?.ok ? { fetchedAt: cached.fetchedAt, list: parsed.list } : null
}

export function writeCachedList(list: ModList, fetchedAt = Date.now()): void {
  const path = cacheFile()
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
  // The process's own, so two windows writing at once do not take each other's.
  const temp = `${path}.${process.pid}.tmp`
  writeFileSync(temp, JSON.stringify({ fetchedAt, list }, null, 2))
  renameSync(temp, path)
}
