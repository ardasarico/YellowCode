import { expect, test } from "bun:test"
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { agentTrusts, copilotHooks, folderGate } from "./agents.ts"
import { recordFolder, trustRoot } from "./folder.ts"

const git = (cwd: string, ...args: string[]) =>
  Bun.spawnSync(["git", "-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", ...args], { cwd })

function setup() {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "agents-")))
  const put = (path: string, text: string) => {
    mkdirSync(dirname(join(home, path)), { recursive: true })
    writeFileSync(join(home, path), text)
  }
  const repo = join(home, "code/app")
  put("code/app/src/deep/a.txt", "")
  git(repo, "init", "-q")
  git(repo, "add", ".")
  git(repo, "commit", "-q", "-m", "x")
  return { home, put, repo, hooks: (cwd: string) => copilotHooks(cwd, home) }
}

test("Copilot's hooks are found from a subfolder, a worktree and outside of git", () => {
  const { home, put, repo, hooks } = setup()
  const tree = join(home, "tree")
  git(repo, "worktree", "add", "-q", tree, "-b", "side")
  put("code/app/.github/hooks/readme.md", "")
  put("plain/in/.keep", "")
  put("plain/.github/hooks/above.json", "{}")
  const folders = [join(repo, "src/deep"), tree, join(home, "plain/in")]
  expect(folders.map(hooks)).toEqual([false, false, false])
  put("tree/.github/hooks/a.json", "{}")
  expect(hooks(tree)).toBe(true)
  put("code/app/.github/hooks/a.json", "{}")
  put("plain/in/.github/hooks/a.json", "{}")
  expect(folders.map(hooks)).toEqual([true, true, true])
})

test("an agent's own list trusts the folder: Copilot's with the subfolders, Grok's that folder alone", () => {
  const { home, put, repo } = setup()
  const deep = join(repo, "src/deep")
  const trusts = (agent: "copilot" | "grok", cwd = deep) => agentTrusts(agent, cwd, {}, home)
  expect([trusts("copilot"), trusts("grok")]).toEqual([false, false])
  const copilot = (folders: string[]) =>
    put(".copilot/config.json", `// Managed\n${JSON.stringify({ trustedFolders: folders })}`)
  copilot([join(home, "code/ap"), join(home, "other")])
  expect(trusts("copilot")).toBe(false)
  copilot([join(home, "code")])
  expect(trusts("copilot")).toBe(true)
  const grok = (folder: string) => put(".grok/trusted_folders.toml", `[folders."${folder}"]\ntrusted = true\n`)
  grok(join(home, "code"))
  expect(trusts("grok")).toBe(false)
  grok(repo)
  expect(trusts("grok")).toBe(true)
  const fx = () => agentTrusts("fx", deep, {}, home)
  const workspace = (entry: object) => put(".fx/settings.json", JSON.stringify({ workspaces: { [repo]: entry } }))
  workspace({ enabledMcpjsonServers: [], permission: {} })
  expect(fx()).toBe(false)
  workspace({ enabledMcpjsonServers: ["x"] })
  expect(fx()).toBe(true)
  workspace({})
  put(".fx/hooks-trust.json", JSON.stringify({ version: 1, folders: [repo] }))
  expect(fx()).toBe(true)
})

test("a list that cannot be read for sure counts as a yes", () => {
  const { home, put, repo } = setup()
  put(".copilot/config.json", "{ trusted")
  put(".grok/trusted_folders.toml", "[folders")
  expect([agentTrusts("copilot", repo, {}, home), agentTrusts("grok", repo, {}, home)]).toEqual([true, true])
  put("moved/config.json", "{}")
  expect(agentTrusts("copilot", repo, { COPILOT_HOME: join(home, "moved") }, home)).toBe(false)
  chmodSync(join(home, "moved/config.json"), 0o000)
  expect(agentTrusts("copilot", repo, { COPILOT_HOME: join(home, "moved") }, home)).toBe(true)
})

test("the gate holds Copilot's messages for its hooks, and nothing after a yes", () => {
  const { put, repo } = setup()
  expect([folderGate("copilot", repo), folderGate("grok", repo)]).toEqual([null, null])
  put("code/app/.github/hooks/a.json", "{}")
  expect(folderGate("copilot", repo)).toEqual({ holds: "messages", trust: "new" })
  expect(folderGate("grok", repo)).toBeNull()
  recordFolder(trustRoot(repo), false)
  expect(folderGate("copilot", repo)).toEqual({ holds: "messages", trust: "refused" })
  recordFolder(trustRoot(repo), true)
  expect(folderGate("copilot", repo)).toBeNull()
})
