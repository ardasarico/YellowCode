import {
  chmodSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  type Stats,
  statSync,
  writeFileSync,
} from "node:fs"
import { homedir } from "node:os"
import { basename, dirname, join } from "node:path"

export function tildePath(path: string): string {
  const home = homedir()
  return path === home || path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path
}

// Null where there is nothing to look at. `throwIfNoEntry` covers only a missing file: a path through another file, into a
// folder this user can't open or with a name that is too long still throws.
export function statOf(path: string): Stats | null {
  try {
    return statSync(path)
  } catch {
    return null
  }
}

// The real path of a file that may not exist yet: its deepest existing folder (or itself) resolved, the rest as given.
export function realPath(file: string): string | null {
  let existing = file
  const rest: string[] = []
  while (true) {
    try {
      return join(realpathSync(existing), ...rest)
    } catch {
      const parent = dirname(existing)
      if (parent === existing) return null
      rest.unshift(basename(existing))
      existing = parent
    }
  }
}

// Written beside the file and renamed over it, so a failed write leaves the old one whole. The name beside it is the
// process's own, so two YellowCodes never take each other's. Throws when it cannot be written.
export function replaceFile(path: string, text: string, mode?: number): void {
  const temp = `${path}.${process.pid}.tmp`
  try {
    writeFileSync(temp, text, { mode })
    // The umask can take from the mode above, and a file left behind keeps the one it had.
    if (mode !== undefined) chmodSync(temp, mode)
    renameSync(temp, path)
  } catch (error) {
    rmSync(temp, { force: true })
    throw error
  }
}

// The same for a file that may be the first in its folder, which only this user can open.
export function saveFile(path: string, text: string, mode?: number): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
  replaceFile(path, text, mode)
}

// Leaves a file that holds the text already as it is.
export function saveIfChanged(path: string, text: string, mode?: number): void {
  try {
    if (readFileSync(path, "utf8") === text) return
  } catch {
    // Not written yet.
  }
  saveFile(path, text, mode)
}
