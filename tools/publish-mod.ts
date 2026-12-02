// Publishes an official mod: copies official/mods/<id> and the licence over the checkout of its own repo,
// ardasarico/yellowcode-<id>, pushes one commit and prints the entry for mods.json. The mod list installs from that
// repo, so a user downloads one mod and not this whole repo.
import { cpSync, mkdtempSync, readdirSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { readManifest } from "../src/mods/manifest.ts"
import { dirEntries, hashEntries } from "../src/mods/install/tree-hash.ts"

const OWNER = "ardasarico"
const repo = join(import.meta.dir, "..")

function git(cwd: string, ...args: string[]): string {
  const run = Bun.spawnSync(["git", ...args], { cwd, stderr: "pipe" })
  if (run.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${run.stderr.toString().trim()}`)
  return run.stdout.toString().trim()
}

const id = process.argv[2]
if (!id) throw new Error("usage: bun tools/publish-mod.ts <id>")
const source = join(repo, "official/mods", id)
const manifest = readManifest(source)
if (!manifest.ok) throw new Error(manifest.problem)
const { name, description, version, api, agents } = manifest.manifest

const target = `${OWNER}/yellowcode-${id}`
const temp = mkdtempSync(join(tmpdir(), "yellowcode-publish-"))
try {
  const checkout = join(temp, id)
  git(temp, "clone", "--quiet", `https://github.com/${target}.git`, id)
  for (const entry of readdirSync(checkout)) if (entry !== ".git") rmSync(join(checkout, entry), { recursive: true })
  cpSync(source, checkout, { recursive: true })
  cpSync(join(repo, "LICENSE"), join(checkout, "LICENSE"))
  git(checkout, "add", "--all")
  if (git(checkout, "status", "--porcelain") === "") console.log(`${target} already has these files`)
  else {
    git(checkout, "commit", "--quiet", "--message", `${name} ${version}`)
    git(checkout, "push", "--quiet", "origin", "HEAD:main")
  }
  const sha = git(checkout, "rev-parse", "HEAD")
  const treeHash = hashEntries(dirEntries(checkout).files)
  console.log(JSON.stringify({ id, name, description, repo: target, version, sha, treeHash, api, agents }, null, 2))
} finally {
  rmSync(temp, { recursive: true, force: true })
}
