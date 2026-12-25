import { expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { folderTrust, recordFolder, trustFolders, trustRoot } from "./folder.ts"

const git = (cwd: string, ...args: string[]) =>
  Bun.spawnSync(["git", "-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { cwd })

function setup() {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "folder-")))
  const make = (path: string) => {
    mkdirSync(join(home, path), { recursive: true })
    return join(home, path)
  }
  const repo = (path: string) => {
    const folder = make(path)
    git(folder, "init", "-q")
    git(folder, "commit", "-q", "--allow-empty", "-m", "x")
    return folder
  }
  const store = join(home, "trust.json")
  return { home, make, repo, store, trust: (cwd: string) => folderTrust(cwd, store, home) }
}

test("a yes covers the repository's subfolders and links to it, and nothing else in or beside it", () => {
  const { home, make, repo, store, trust } = setup()
  const app = repo("code/app")
  const sub = make("code/app/src/deep")
  symlinkSync(app, join(home, "link"))
  expect(trust(sub)).toBe("new")
  recordFolder(trustRoot(sub, home), true, store)
  expect([app, sub, join(home, "link")].map(trust)).toEqual(["trusted", "trusted", "trusted"])
  expect([repo("code/app/vendor"), repo("code/other"), make("code")].map(trust)).toEqual(["new", "new", "new"])
  recordFolder(app, false, store)
  expect(trust(sub)).toBe("refused")
})

test("a yes for a plain folder, or one in a repository that holds the home folder, stays with that folder", () => {
  const { home, make, store, trust } = setup()
  recordFolder(trustRoot(make("code"), home), true, store)
  expect(trust(make("code/new"))).toBe("new")
  git(home, "init", "-q")
  const notes = make("notes")
  expect(trustRoot(notes, home)).toBe(notes)
  // Codex may trust the repository in the home folder, and with it every folder on the way.
  expect(trustFolders(make("notes/deep"), home)).toEqual([
    { folder: join(notes, "deep"), covered: true },
    { folder: notes, covered: false },
    { folder: home, covered: false },
  ])
  recordFolder(trustRoot(home, home), true, store)
  expect(trust(notes)).toBe("new")
})

test("a worktree goes with its main checkout only when that repository knows it", () => {
  const { home, make, repo, store, trust } = setup()
  const app = repo("app")
  const tree = join(home, "tree")
  git(app, "worktree", "add", "-q", tree, "-b", "side")
  recordFolder(app, true, store)
  expect(trust(tree)).toBe("trusted")
  expect(trustFolders(join(tree), home)).toEqual([tree, app].map((folder) => ({ folder, covered: true })))

  // A folder unpacked from an archive can hold any .git.
  const planted = make("planted")
  for (const target of [join(app, ".git/worktrees/tree"), join(app, ".git")]) {
    writeFileSync(join(planted, ".git"), `gitdir: ${target}\n`)
    expect(trust(planted)).toBe("new")
  }
  const own = make("planted/own")
  writeFileSync(join(own, "commondir"), `${app}/.git\n`)
  writeFileSync(join(own, "gitdir"), `${planted}/.git\n`)
  writeFileSync(join(planted, ".git"), "gitdir: ./own\n")
  expect(trust(planted)).toBe("new")
  const config = repo("config")
  git(config, "config", "core.worktree", app)
  expect(trust(config)).toBe("new")
})

test("an answer that cannot be read is no answer", () => {
  const { repo, store, trust } = setup()
  const app = repo("app")
  for (const text of [
    "{",
    "[]",
    JSON.stringify({ [app]: true }),
    JSON.stringify({ [app]: { trusted: "yes", at: "" } }),
  ]) {
    writeFileSync(store, text)
    expect(trust(app)).toBe("new")
  }
})
