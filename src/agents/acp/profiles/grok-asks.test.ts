import { expect, test } from "bun:test"
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { parseJson } from "../../../json.ts"
import { listAt, stringAt } from "../wire.ts"
import { askPlugin, claudeSettings, claudeMode } from "./grok-asks.ts"

const settings = (folder: string, name: string, value: unknown) => {
  mkdirSync(join(folder, ".claude"), { recursive: true })
  writeFileSync(join(folder, ".claude", name), typeof value === "string" ? value : JSON.stringify(value))
}

function setup() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "it's grok-")))
  const home = join(root, "home")
  const cwd = join(root, "project", "deep")
  for (const folder of [join(home, ".claude"), join(cwd, ".claude"), join(root, "project", ".git")])
    mkdirSync(folder, { recursive: true })
  const plugin = askPlugin(cwd, join(root, "plugins"), home)
  const hooks = parseJson(readFileSync(join(plugin, "hooks", "hooks.json"), "utf8"))
  // What each group of tools answers now, as Grok runs its hook: true for an ask.
  const asks = () =>
    listAt(hooks, "value", "hooks", "PreToolUse").map((group) => {
      const command = stringAt(listAt(group, "hooks")[0], "command") ?? "exit 9"
      const run = Bun.spawnSync(["sh", "-c", command], { cwd })
      expect(run.exitCode).toBe(0)
      return run.stdout.toString().includes('"permissionDecision":"ask"')
    })
  return { root, home, cwd, asks }
}
const mode = (defaultMode: string) => ({ permissions: { defaultMode } })

// The groups: edits, commands and subagents, MCP tools. `auto` is the environment variable's part.
test.each([
  ["default", [false, false, false]],
  ["auto", [false, false, false]],
  ["acceptEdits", [true, false, false]],
  ["bypassPermissions", [true, true, true]],
])("with %s in the user's Claude settings the hook brings back the asks that went", (name, expected) => {
  const { home, asks } = setup()
  settings(home, "settings.json", mode(name))
  expect(asks()).toEqual(expected)
})

test("the settings are read at each call, the project's and the local ones too", () => {
  const { root, home, asks } = setup()
  expect(asks()).toEqual([false, false, false])
  settings(join(root, "project"), "settings.local.json", mode("bypassPermissions"))
  expect(asks()).toEqual([true, true, true])
  settings(join(root, "project"), "settings.local.json", {})
  settings(home, "settings.local.json", '{"permissions":{"defaultMode":"accept\\u0045dits"}}')
  expect(asks()).toEqual([true, true, true])
})

test("a settings file that cannot be read asks about everything", () => {
  const { home, asks } = setup()
  settings(home, "settings.json", mode("default"))
  chmodSync(join(home, ".claude", "settings.json"), 0o000)
  expect(asks()).toEqual([true, true, true])
})

test("allow rules are the user's own word and stay as they are", () => {
  const { home, asks } = setup()
  settings(home, "settings.json", { permissions: { allow: ["Bash(cp *)", "Edit"] } })
  expect(asks()).toEqual([false, false, false])
})

test("the mode of the file that wins counts, a project's only once it is trusted", () => {
  const { root, home, cwd } = setup()
  expect(claudeSettings(cwd, home)[0]).toBe(join(home, ".claude", "settings.json"))
  expect(claudeMode(cwd, true, home)).toBeNull()
  settings(home, "settings.json", mode("dontAsk"))
  settings(join(root, "project"), "settings.json", mode("default"))
  expect([claudeMode(cwd, true, home), claudeMode(cwd, false, home)]).toEqual(["default", "dontAsk"])
})
