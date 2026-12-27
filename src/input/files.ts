import { readdir } from "node:fs/promises"
import { homedir } from "node:os"
import { join, sep } from "node:path"
import { gitRead } from "../git.ts"
import { foldCase } from "../text.ts"

const LIMIT = 15
const WALK_LIMIT = 5000

export type FileEntry = { path: string; lower: string; lowerSegment: string }

let cached: Promise<FileEntry[]> | null = null

// A folder outside git, breadth first, so the limit cuts off what lies deepest. The home folder and those above it are
// not walked into: reading Documents or Desktop makes macOS ask for permission.
async function walkFiles(root: string, home = homedir()): Promise<string[]> {
  const shallow = `${home}${sep}`.startsWith(join(root, sep))
  const folders = [""]
  const files: string[] = []
  for (let at = 0; at < folders.length && at < WALK_LIMIT && files.length < WALK_LIMIT; at++) {
    const folder = folders[at]!
    // oxlint-disable-next-line no-await-in-loop -- one folder at a time, up to the limit
    const items = await readdir(join(root, folder), { withFileTypes: true }).catch(() => [])
    for (const item of items) {
      if (item.name.startsWith(".") || item.name === "node_modules") continue
      if (!item.isDirectory()) files.push(`${folder}${item.name}`)
      else if (shallow) files.push(`${folder}${item.name}/`)
      else folders.push(`${folder}${item.name}/`)
    }
  }
  return files.slice(0, WALK_LIMIT)
}

async function projectFiles(): Promise<string[]> {
  try {
    const list = ["ls-files", "-z", "--cached", "--others", "--exclude-standard"]
    const result = await gitRead(list, process.cwd(), 10_000)
    if (result?.code === 0) return result.stdout.split("\0").filter(Boolean)
  } catch {
    // No git here.
  }
  return walkFiles(process.cwd())
}

function withFolders(files: string[]): string[] {
  const entries = new Set<string>()
  for (const file of files) {
    entries.add(file)
    for (let slash = file.indexOf("/"); slash !== -1; slash = file.indexOf("/", slash + 1)) {
      entries.add(file.slice(0, slash + 1))
    }
  }
  return [...entries].toSorted()
}

function lastSegment(entry: string): string {
  const bare = entry.endsWith("/") ? entry.slice(0, -1) : entry
  return bare.slice(bare.lastIndexOf("/") + 1)
}

export function fileEntries(files: string[]): FileEntry[] {
  return withFolders(files).map((path) => {
    const lower = foldCase(path)
    return { path, lower, lowerSegment: lastSegment(lower) }
  })
}

function gaps(text: string, needle: string): number | null {
  if (text.includes(needle)) return 0
  let at = -1
  let count = 0
  for (const char of needle) {
    const next = text.indexOf(char, at + 1)
    if (next === -1) return null
    if (at !== -1 && next > at + 1) count++
    at = next
  }
  return count
}

function isChild(entry: string, folder: string): boolean {
  return entry !== folder && entry.startsWith(folder) && !entry.slice(folder.length, -1).includes("/")
}

export function searchEntries(entries: FileEntry[], query: string): string[] {
  if (query === "" || (query.endsWith("/") && entries.some(({ path }) => path === query))) {
    return entries.flatMap(({ path }) => (isChild(path, query) ? [path] : [])).slice(0, LIMIT)
  }
  const needle = foldCase(query)
  const ranked: { entry: string; inSegment: boolean; gaps: number }[] = []
  for (const { path, lower, lowerSegment } of entries) {
    const inSegment = gaps(lowerSegment, needle)
    const inPath = inSegment === null ? gaps(lower, needle) : inSegment
    if (inPath !== null) ranked.push({ entry: path, inSegment: inSegment !== null, gaps: inPath })
  }
  ranked.sort((a, b) => Number(b.inSegment) - Number(a.inSegment) || a.gaps - b.gaps || a.entry.length - b.entry.length)
  return ranked.slice(0, LIMIT).map((item) => item.entry)
}

export function forgetFiles(): void {
  cached = null
}

export async function suggestFiles(query: string): Promise<string[]> {
  cached ??= projectFiles().then(fileEntries)
  return searchEntries(await cached, query)
}
