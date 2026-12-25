import { existsSync, mkdirSync, readdirSync, renameSync, rmdirSync, rmSync, statSync } from "node:fs"
import { dirname, join } from "node:path"
import { gunzipSync } from "node:zlib"
import { compatible, incompatibleText, MOD_ID, readManifest } from "../manifest.ts"
import { linkRuntime } from "../runtime.ts"
import { editedLocally } from "./checks.ts"
import { REPO, SHA } from "./list.ts"
import { type InstallRecord, readRecord, writeRecord } from "./record.ts"
import { dirEntries, hashEntries } from "./tree-hash.ts"
import { errorText } from "../../errors.ts"

// A mod is source files; what it depends on comes from bun install.
const MAX_DOWNLOAD = 50 * 1024 * 1024
const MAX_UNPACKED = 200 * 1024 * 1024

// A mod-local copy of these would shadow the ones linked in by linkRuntime and give the mod a second Solid.
const SHARED = new Set(["solid-js", "@opentui", "yellowcode"])

export type InstallTarget = {
  id: string
  repo: string
  sha: string
  // null for an unlisted mod: nothing to compare with, the computed hash is only recorded.
  treeHash: string | null
  listed: boolean
  // The ref an unlisted mod was added from, kept in the record's source so an update can resolve it again.
  ref?: string
}

export type InstallResult = { ok: true; record: InstallRecord } | { ok: false; problem: string }

// Installs a mod from GitHub at an exact commit into <modsFolder>/<id>. On any failure the mods folder is left as it was.
export async function installAt(target: InstallTarget, modsFolder: string): Promise<InstallResult> {
  const { id, repo, sha } = target
  if (!MOD_ID.test(id)) return { ok: false, problem: `"${id}" is not a mod id` }
  if (!REPO.test(repo)) return { ok: false, problem: `"${repo}" is not owner/repo` }
  if (!SHA.test(sha)) return { ok: false, problem: `"${sha}" is not a full 40-character commit SHA` }

  const created = mkdirSync(modsFolder, { recursive: true, mode: 0o700 })
  // Inside the mods folder, so the final rename never crosses filesystems.
  const temp = join(modsFolder, `.tmp-${id}-${Date.now()}`)
  let failed = false
  try {
    const kept = replaceProblem(modsFolder, id)
    if (kept !== null) throw new Error(kept)
    const tree = await download(repo, sha, temp, id)
    const { files, symlinks } = dirEntries(tree)
    if (symlinks.length > 0) throw new Error(`the mod has symlinks: ${symlinks.join(", ")}`)
    const treeHash = hashEntries(files)
    if (target.treeHash !== null && treeHash !== target.treeHash)
      throw new Error(`tree hash mismatch: the list has ${target.treeHash}, the download is ${treeHash}`)

    const manifest = readManifest(tree)
    if (!manifest.ok) throw new Error(manifest.problem)
    if (!compatible(manifest.manifest)) throw new Error(incompatibleText(manifest.manifest.api))

    await installDependencies(tree)
    const copies = sharedCopies(tree)
    if (copies.length > 0) throw new Error(`the mod installs its own ${copies.join(", ")}`)

    const record: InstallRecord = {
      source: `github:${repo}${target.ref ? `@${target.ref}` : ""}`,
      sha,
      treeHash,
      version: manifest.manifest.version,
      listed: target.listed,
      installedAt: new Date().toISOString(),
    }
    swapIn(tree, join(modsFolder, id), join(temp, "previous"), () => writeRecord(modsFolder, id, record))
    linkRuntime(modsFolder)
    return { ok: true, record }
  } catch (error) {
    failed = true
    return { ok: false, problem: errorText(error) }
  } finally {
    rmSync(temp, { recursive: true, force: true })
    if (failed && created) removeEmpty(modsFolder, created)
  }
}

// From `folder` up to `top`, as long as each is empty: others write into the same home while a download runs.
function removeEmpty(folder: string, top: string): void {
  for (let at = folder; ; at = dirname(at)) {
    try {
      rmdirSync(at)
    } catch {
      return
    }
    if (at === top) return
  }
}

// Only a mod that was installed here and left as it was may be replaced.
function replaceProblem(modsFolder: string, id: string): string | null {
  const folder = join(modsFolder, id)
  if (!existsSync(folder)) return null
  const record = readRecord(modsFolder, id)
  if (!record) return "a local mod is in its folder; remove the folder first"
  return editedLocally(folder, record) ? "the installed copy was edited locally; remove its folder first" : null
}

async function download(repo: string, sha: string, temp: string, id: string): Promise<string> {
  const base = process.env["YELLOWCODE_CODELOAD"] ?? "https://codeload.github.com"
  const response = await fetch(`${base}/${repo}/tar.gz/${sha}`, { signal: AbortSignal.timeout(120_000) })
  if (!response.ok) throw new Error(`couldn't download it from GitHub (HTTP ${response.status})`)
  const bytes = await within(response, MAX_DOWNLOAD)
  const links = tarLinks(unpacked(bytes))
  if (links.length > 0) throw new Error(`the mod has symlinks: ${links.join(", ")}`)
  const extracted = join(temp, "extracted")
  await new Bun.Archive(bytes).extract(extracted)
  const top = readdirSync(extracted)
  if (top.length !== 1 || !statSync(join(extracted, top[0]!)).isDirectory())
    throw new Error("the download is not a single folder")
  // Named after the id, since readManifest checks the manifest's id against the folder name.
  const tree = join(temp, id)
  renameSync(join(extracted, top[0]!), tree)
  return tree
}

const tooLarge = () => new Error("the mod is too large to install")

async function within(response: Response, limit: number): Promise<Uint8Array<ArrayBuffer>> {
  const body: ReadableStream<Uint8Array> | null = response.body
  if (!body) return new Uint8Array()
  const chunks: Uint8Array[] = []
  let size = 0
  for await (const chunk of body) {
    size += chunk.length
    if (size > limit) throw tooLarge()
    chunks.push(chunk)
  }
  return new Uint8Array(Buffer.concat(chunks))
}

function unpacked(bytes: Uint8Array): Uint8Array {
  try {
    return gunzipSync(bytes, { maxOutputLength: MAX_UNPACKED })
  } catch (error) {
    throw error instanceof Error && "code" in error && error.code === "ERR_BUFFER_TOO_LARGE" ? tooLarge() : error
  }
}

// Bun's extract drops a link that points outside the folder without a word, so links are found in the tar headers.
function tarLinks(tar: Uint8Array): string[] {
  const decoder = new TextDecoder()
  const field = (start: number, length: number) => {
    const bytes = tar.subarray(start, start + length)
    const end = bytes.indexOf(0)
    return decoder.decode(end === -1 ? bytes : bytes.subarray(0, end))
  }
  const links: string[] = []
  for (let at = 0; at + 512 <= tar.length && tar[at] !== 0;) {
    const written = field(at + 124, 12).trim() || "0"
    // Past a size that does not read, the headers after it are not found, links among them.
    if (!/^[0-7]+$/.test(written)) throw new Error("the download's file list cannot be read")
    const size = Number.parseInt(written, 8)
    const type = tar[at + 156]
    if (type === 0x31 || type === 0x32) {
      const prefix = field(at + 345, 155)
      const name = (prefix ? `${prefix}/` : "") + field(at, 100)
      // Without the archive's top folder, as the check after extraction names them.
      links.push(name.slice(name.indexOf("/") + 1))
    }
    at += 512 + Math.ceil(size / 512) * 512
  }
  return links
}

async function installDependencies(tree: string): Promise<void> {
  if (!existsSync(join(tree, "package.json"))) return
  if (!existsSync(join(tree, "bun.lock"))) throw new Error("the mod has a package.json but no bun.lock")
  const install = Bun.spawn(
    [
      process.execPath,
      "install",
      "--frozen-lockfile",
      "--production",
      "--ignore-scripts",
      "--omit=peer",
      "--config=/dev/null",
    ],
    // BUN_BE_BUN makes a standalone binary act as bun; plain bun ignores it.
    { cwd: tree, env: { ...process.env, BUN_BE_BUN: "1" }, stdin: "ignore", stdout: "ignore", stderr: "pipe" },
  )
  const [code, stderr] = await Promise.all([install.exited, new Response(install.stderr).text()])
  if (code !== 0) throw new Error(`bun install failed: ${stderr.trim().split("\n").at(-1) ?? ""}`)
}

// Walks all of node_modules, the .bun store included, since a nested copy resolves just the same.
function sharedCopies(tree: string): string[] {
  const found: string[] = []
  const walk = (dir: string, rel: string) => {
    for (const item of readdirSync(dir, { withFileTypes: true })) {
      const path = `${rel}/${item.name}`
      if (SHARED.has(item.name)) found.push(path)
      else if (item.isDirectory()) walk(join(dir, item.name), path)
    }
  }
  if (existsSync(join(tree, "node_modules"))) walk(join(tree, "node_modules"), "node_modules")
  return found
}

function swapIn(tree: string, target: string, previous: string, finish: () => void): void {
  const had = existsSync(target)
  if (had) renameSync(target, previous)
  let moved = false
  try {
    renameSync(tree, target)
    moved = true
    finish()
  } catch (error) {
    if (moved) renameSync(target, tree)
    if (had) renameSync(previous, target)
    throw error
  }
}
