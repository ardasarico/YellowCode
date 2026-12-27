import { randomBytes } from "node:crypto"
import { closeSync, fchmodSync, lstatSync, openSync, rmSync, type Stats, writeFileSync } from "node:fs"
import { basename, dirname, isAbsolute, join, relative, sep } from "node:path"
import type { Manifest } from "./live-rewind.ts"
import { realPath, replaceFile, saveFile } from "../files.ts"

// Pieces the rewind's capture, preview, restore and dialog share.

// A path in `unknown` stands for itself; one ending in "/" for everything under it.
export const covers = (unknown: readonly string[], path: string) =>
  unknown.some((entry) => entry === path || (entry.endsWith("/") && path.startsWith(entry)))

// What is at the path itself, undefined when nothing is. Under what is a file by now lstat throws, `throwIfNoEntry` or not.
export function statAt(path: string): Stats | undefined {
  try {
    return lstatSync(path, { throwIfNoEntry: false })
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOTDIR") return undefined
    throw error
  }
}

// The blob id git gives these bytes, in the hash `like` is written in (40 hex digits for sha1, 64 for sha256).
export function blobId(bytes: Uint8Array, like: string): string {
  const hasher = new Bun.CryptoHasher(like.length === 64 ? "sha256" : "sha1")
  hasher.update(`blob ${bytes.length}\0`)
  hasher.update(bytes)
  return hasher.digest("hex")
}

// The file's path relative to the snapshots' root, or null outside it. Where the file really is decides, so a
// symlink inside the root that points out leaves the file outside.
export function inRoot(root: string, file: string): string | null {
  if (!isAbsolute(file)) return null
  const path = relative(root, realPath(file) ?? file)
  if (path && path !== ".." && !path.startsWith(`..${sep}`) && !isAbsolute(path)) return path.split(sep).join("/")
  return null
}

// When the process started, in ps's words: a pid alone may belong to another process by now. Empty when ps cannot say.
export function startOf(pid: number): string {
  try {
    const ps = Bun.spawnSync(["ps", "-o", "lstart=", "-p", String(pid)], { env: { ...process.env, LC_ALL: "C" } })
    return ps.exitCode === 0 ? ps.stdout.toString().trim() : ""
  } catch {
    return ""
  }
}

export function writeManifest(store: string, manifest: Manifest): void {
  saveFile(join(store, "prompts", `${manifest.uuid}.json`), JSON.stringify(manifest))
}

export const writeJson = (file: string, value: unknown): void => replaceFile(file, JSON.stringify(value))

// A new file beside `path` holding the bytes, for the caller to rename over it. Throws when it cannot be written.
export function writeBeside(path: string, bytes: Uint8Array, mode: number): string {
  const temp = join(dirname(path), `.${basename(path)}.yc-${randomBytes(4).toString("hex")}`)
  const fd = openSync(temp, "wx", 0o600)
  try {
    writeFileSync(fd, bytes)
    fchmodSync(fd, mode)
  } catch (error) {
    rmSync(temp, { force: true })
    throw error
  } finally {
    closeSync(fd)
  }
  return temp
}
