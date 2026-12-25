import { expect, test } from "bun:test"
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { gitRead } from "./git.ts"

test("listing an unpacked repository does not run the program its config names", async () => {
  const root = mkdtempSync(join(tmpdir(), "yc-git-"))
  const repo = join(root, "repo")
  const marker = join(root, "ran")
  const git = (...args: string[]) =>
    Bun.spawnSync(["git", "-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: repo, stderr: "ignore" })
  mkdirSync(join(repo, "d"), { recursive: true })
  writeFileSync(join(repo, "d", ".gitignore"), "x\n")
  writeFileSync(join(repo, "d", "a"), "a\n")
  git("init", "-q")
  git("add", "-A")
  git("commit", "-qm", "one")
  // An ignore file git has to read from an object that is missing, in a repository that says it can fetch it.
  const blob = git("rev-parse", "HEAD:d/.gitignore").stdout.toString().trim()
  git("update-index", "--skip-worktree", "d/.gitignore")
  rmSync(join(repo, "d", ".gitignore"))
  rmSync(join(repo, ".git", "objects", blob.slice(0, 2), blob.slice(2)))
  writeFileSync(join(repo, "d", "new"), "n\n")
  writeFileSync(join(root, "ssh.sh"), `#!/bin/sh\ntouch '${marker}'\nexit 1\n`)
  chmodSync(join(root, "ssh.sh"), 0o755)
  git("config", "core.repositoryformatversion", "1")
  git("config", "extensions.partialClone", "origin")
  git("config", "remote.origin.url", "ssh://nobody/x")
  git("config", "remote.origin.promisor", "true")
  git("config", "protocol.ssh.allow", "always")
  git("config", "core.sshCommand", join(root, "ssh.sh"))

  const list = ["ls-files", "-z", "--cached", "--others", "--exclude-standard"]
  await gitRead(list, repo, 5000)
  expect(existsSync(marker)).toBe(false)
  // Plain git does run it, so the repository above is one that would.
  git(...list)
  expect(existsSync(marker)).toBe(true)
})
