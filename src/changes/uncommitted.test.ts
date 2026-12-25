import { afterAll, expect, test } from "bun:test"
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { readUncommitted, uncommittedDiff } from "./uncommitted.ts"

const temp = mkdtempSync(join(tmpdir(), "yellowcode-uncommitted-"))
afterAll(() => rmSync(temp, { recursive: true, force: true }))

function git(cwd: string, ...args: string[]) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")))
  const run = Bun.spawnSync(["git", "-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd, env })
  return run.exitCode
}

function repo(name: string, files: Record<string, string>) {
  const dir = join(temp, name)
  mkdirSync(dir)
  for (const [path, text] of Object.entries(files)) writeFileSync(join(dir, path), text)
  git(dir, "init", "-q", "-b", "main")
  return dir
}

async function read(dir: string) {
  const state = await readUncommitted(dir)
  if (state.kind !== "read") throw new Error(state.kind)
  return state
}

const rows = (state: Awaited<ReturnType<typeof read>>) =>
  state.files.map(({ path, from, status, plus, minus, what }) => [path, from, status, plus, minus, what])

test("staged, unstaged and new files are one list against the last commit", async () => {
  const lines = "1\n2\n3\n4\n5\n6\n"
  const dir = repo("kinds", { "a.txt": "a\n", "gone.txt": "g\n", "old name.txt": lines, "-- x": "-- one\n" })
  git(dir, "add", "-A")
  git(dir, "commit", "-qm", "one")
  writeFileSync(join(dir, "a.txt"), "b\nc")
  rmSync(join(dir, "gone.txt"))
  renameSync(join(dir, "old name.txt"), join(dir, "new.txt"))
  git(dir, "add", "-A")
  writeFileSync(join(dir, "new.txt"), `${lines}7\n`)
  writeFileSync(join(dir, "-- x"), "++ two\n")
  writeFileSync(join(dir, "pic.bin"), "a\0b")
  writeFileSync(join(dir, "fresh.txt"), "x\ny")
  symlinkSync("/etc/hosts", join(dir, "link"))
  mkdirSync(join(dir, "inner"))
  git(join(dir, "inner"), "init", "-q")

  const state = await read(dir)
  expect(rows(state)).toEqual([
    ["-- x", null, "changed", 1, 1, "text"],
    ["a.txt", null, "changed", 2, 1, "text"],
    ["fresh.txt", null, "added", 2, 0, "text"],
    ["gone.txt", null, "deleted", 0, 1, "text"],
    ["inner/", null, "added", null, null, "folder"],
    ["link", null, "added", 1, 0, "text"],
    ["new.txt", "old name.txt", "changed", 1, 0, "text"],
    ["pic.bin", null, "added", null, null, "binary"],
  ])
  const lined = async (path: string) => {
    const file = state.files.find((one) => one.path === path)
    return file && (await uncommittedDiff(state, file))?.hunks.map((hunk) => hunk.lines)
  }
  expect(await lined("-- x")).toEqual([["--- one", "+++ two"]])
  expect(await lined("a.txt")).toEqual([["-a", "+b", "+c"]])
  expect(await lined("new.txt")).toEqual([[" 4", " 5", " 6", "+7"]])
  expect(await lined("fresh.txt")).toEqual([["+x", "+y"]])
  expect(await lined("link")).toEqual([["+/etc/hosts"]])
})

test("a repository without commits, and a folder that is none", async () => {
  const dir = repo("fresh", { "staged.txt": "s\n", "new.txt": "n\n" })
  git(dir, "add", "staged.txt")
  const state = await read(dir)
  expect(rows(state).map(([path, , status]) => [path, status])).toEqual([
    ["new.txt", "added"],
    ["staged.txt", "added"],
  ])
  const staged = state.files.find((file) => file.path === "staged.txt")
  expect(staged && (await uncommittedDiff(state, staged))?.hunks[0]?.lines).toEqual(["+s"])
  mkdirSync(join(temp, "plain"))
  expect((await readUncommitted(join(temp, "plain"))).kind).toBe("no repository")
})

test("no program the repository's config names runs, and git's index is left alone", async () => {
  const dir = repo("evil", {
    "a.txt": "a\n",
    "b.dat": "b\n",
    "c.txt": "c\n",
    ".gitattributes": "a.txt diff=x\nb.dat filter=x=y\n",
  })
  git(dir, "add", "-A")
  git(dir, "commit", "-qm", "one")
  const marker = join(temp, "ran")
  const script = join(temp, "run.sh")
  writeFileSync(script, `#!/bin/sh\ntouch '${marker}'\ncat\n`)
  chmodSync(script, 0o755)
  const keys = ["diff.external", "diff.x.command", "diff.x.textconv", "filter.x=y.clean", "filter.x=y.process"]
  for (const key of [...keys, "core.fsmonitor", "core.pager"]) git(dir, "config", key, script)
  mkdirSync(join(temp, "hooks"))
  for (const hook of ["post-index-change", "fsmonitor-watchman"]) symlinkSync(script, join(temp, "hooks", hook))
  git(dir, "config", "core.hooksPath", join(temp, "hooks"))
  rmSync(marker, { force: true })
  for (const path of ["a.txt", "b.dat"]) writeFileSync(join(dir, path), "changed\n")
  // Only its time differs.
  utimesSync(join(dir, "c.txt"), 1e9, 1e9)
  const index = await Bun.file(join(dir, ".git", "index")).bytes()

  const state = await read(dir)
  expect(rows(state)).toEqual([
    ["a.txt", null, "changed", 1, 1, "text"],
    ["b.dat", null, "changed", null, null, "filtered"],
  ])
  await Promise.all(state.files.map((file) => uncommittedDiff(state, file)))
  expect(existsSync(marker)).toBe(false)
  expect(await Bun.file(join(dir, ".git", "index")).bytes()).toEqual(index)
  // Plain git does run them.
  git(dir, "diff")
  expect(existsSync(marker)).toBe(true)
})
