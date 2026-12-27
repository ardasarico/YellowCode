// The user's yes or no to a project folder. Every provider starts with the project's own hooks, plugins, MCP servers
// and agent files off until the folder has a yes. Each start reads the answer itself, so one that forgets to ask has
// them off.
import { readFileSync, realpathSync, statSync } from "node:fs"
import { homedir } from "node:os"
import { basename, dirname, join, resolve } from "node:path"
import { z } from "zod"
import { parseJson } from "../json.ts"
import { log } from "../log/log.ts"
import { homePath } from "../paths.ts"
import { saveFile } from "../files.ts"

export type FolderTrust = "trusted" | "refused" | "new"

const Answers = z.record(z.string(), z.object({ trusted: z.boolean(), at: z.string() }))

// Answers by the folder trustRoot gives.
export const folderFile = () => homePath("trust.json")

export function real(path: string): string {
  try {
    return realpathSync(path)
  } catch {
    return resolve(path)
  }
}

function text(path: string): string | null {
  try {
    return readFileSync(path, "utf8").trim()
  } catch {
    return null
  }
}

const stat = (path: string) => statSync(path, { throwIfNoEntry: false })

// The nearest folder up from `folder` with a .git. Git itself is not asked: a repository's own config can name any other
// folder as its root.
function gitRoot(folder: string): string | null {
  for (let at = folder; ; at = dirname(at)) {
    if (stat(join(at, ".git"))) return at
    if (dirname(at) === at) return null
  }
}

// The main checkout of the worktree at `root`; null when it is none. A .git file can name any repository, so the
// repository has to name the worktree too.
function mainCheckout(root: string): string | null {
  const named = /^gitdir: (.+)$/m.exec(stat(join(root, ".git"))?.isFile() ? (text(join(root, ".git")) ?? "") : "")?.[1]
  if (!named) return null
  const own = real(resolve(root, named))
  const common = dirname(dirname(own))
  if (basename(dirname(own)) !== "worktrees" || basename(common) !== ".git") return null
  const back = text(join(own, "gitdir"))
  return back !== null && real(resolve(own, back)) === join(root, ".git") ? dirname(common) : null
}

// A yes for the home folder or one above it would cover everything the user has.
export function holdsHome(folder: string, home: string): boolean {
  return folder === "/" || folder === home || home.startsWith(`${folder}/`)
}

// The folder an answer is for: the root of the git repository, for a worktree that of its main checkout, else the folder
// itself.
export function trustRoot(cwd: string, home = homedir()): string {
  const folder = real(cwd)
  const root = gitRoot(folder)
  if (root === null || holdsHome(root, real(home))) return folder
  const main = mainCheckout(root)
  return main === null || holdsHome(main, real(home)) ? root : main
}

// The folders of the project from cwd up: to the git root, or cwd alone where the answer is for it alone.
export function foldersUp(cwd: string, home = homedir()): string[] {
  const folder = real(cwd)
  const root = gitRoot(folder)
  if (root === null || holdsHome(root, real(home))) return [folder]
  const folders: string[] = []
  for (let at = folder; ; at = dirname(at)) {
    folders.push(at)
    if (at === root) return folders
  }
}

// Every folder a provider may keep an answer of its own for: from cwd up to the git root, the home folder too, and the
// main checkout. `covered`: the user's answer holds for it.
export function trustFolders(cwd: string, home = homedir()): { folder: string; covered: boolean }[] {
  const covered = new Set([...foldersUp(cwd, home), trustRoot(cwd, home)])
  const folder = real(cwd)
  const root = gitRoot(folder)
  const all = new Set(covered)
  if (root !== null) {
    for (let at = folder; at !== root; at = dirname(at)) all.add(at)
    all.add(root)
    all.add(mainCheckout(root) ?? root)
  }
  return [...all].map((one) => ({ folder: one, covered: covered.has(one) }))
}

function readAnswers(store: string): z.output<typeof Answers> {
  const json = parseJson(text(store) ?? "")
  const answers = json.ok ? Answers.safeParse(json.value) : null
  return answers?.success ? answers.data : {}
}

// The answer about the folder and when it was given; null while there is none.
export const folderAnswer = (cwd: string, store = folderFile(), home = homedir()) =>
  readAnswers(store)[trustRoot(cwd, home)] ?? null

export function folderTrust(cwd: string, store = folderFile(), home = homedir()): FolderTrust {
  const answer = folderAnswer(cwd, store, home)
  if (!answer) return "new"
  return answer.trusted ? "trusted" : "refused"
}

export const folderTrusted = (cwd: string, store = folderFile()): boolean => folderTrust(cwd, store) === "trusted"

export function recordFolder(root: string, trusted: boolean, store = folderFile()): boolean {
  const answers = { ...readAnswers(store), [root]: { trusted, at: new Date().toISOString() } }
  try {
    saveFile(store, `${JSON.stringify(answers, null, 2)}\n`)
    return true
  } catch (error) {
    log.warn("cannot save the answer about this folder", error)
    return false
  }
}
