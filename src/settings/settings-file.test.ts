import { expect, test } from "bun:test"
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { parseJson } from "../json.ts"
import {
  DEFAULT_SETTINGS,
  fallbackAgents,
  loadSettings,
  pickAgent,
  saveChange,
  type StoredSettings,
  UNREADABLE_PROBLEM,
  saveProblem,
  READ_ONLY_PROBLEM,
} from "./settings-file.ts"

function fileWith(content: string | null): string {
  const path = join(mkdtempSync(join(tmpdir(), "yellowcode-settings-")), "settings.json")
  if (content !== null) writeFileSync(path, content)
  return path
}

function inFile(path: string): unknown {
  const parsed = parseJson(readFileSync(path, "utf8"))
  return parsed.ok ? parsed.value : null
}

function save<K extends keyof StoredSettings>(path: string, key: K, value: StoredSettings[K] | undefined): boolean {
  return saveChange(key, () => value, DEFAULT_SETTINGS, path).saved
}

test("a missing file gives the defaults and no problem", () => {
  expect(loadSettings(fileWith(null))).toEqual({ settings: DEFAULT_SETTINGS, problem: null, backup: null })
})

const TRUNCATED = '{"theme": "dusk", "sidebar": "auto",'

test("a truncated file keeps the keys it can read, archives the old bytes and writes a valid file", () => {
  const path = fileWith(TRUNCATED)
  const loaded = loadSettings(path)
  expect(loaded.settings).toEqual({ ...DEFAULT_SETTINGS, theme: "dusk" })
  expect(loaded.problem).toBe("settings.json repaired")
  expect(loaded.backup).toBe(`${path}.bak`)
  expect(readFileSync(`${path}.bak`, "utf8")).toBe(TRUNCATED)
  expect(parseJson(readFileSync(path, "utf8"))).toEqual({
    ok: true,
    value: { version: 1, theme: "dusk", sidebar: "auto" },
  })
})

test("a truncated file keeps its version and its numbers", () => {
  const path = fileWith('{"version": 1, "maxSubagents": 3, "rewindDays": 1')
  expect(loadSettings(path).settings.maxSubagents).toBe(3)
  expect(inFile(path)).toEqual({ version: 1, maxSubagents: 3 })
})

test("a truncated file keeps the lists and objects written before the cut", () => {
  const loaded = loadSettings(
    fileWith(
      '{"providers": ["claude", "pi"], "models": {"favorites": ["pi:a/b"], "hidden": []}, ' +
        '"lastModel": {"provider": "pi", "ref": {"provider": "a", "id": "b"}}, "agents": {"claude": {"defau',
    ),
  )
  expect(loaded.settings.providers).toEqual(["claude", "pi"])
  expect(loaded.settings.models).toEqual({ favorites: ["pi:a/b"], hidden: [] })
  expect(loaded.settings.lastModel).toEqual({ provider: "pi", ref: { provider: "a", id: "b" } })
  expect(loaded.problem).toBe("settings.json repaired")
})

test("a file with comments and trailing commas is read and replaced", () => {
  const loaded = loadSettings(fileWith('{\n  // mine\n  "sidebar": "hidden",\n  "editor": "zed",\n}'))
  expect(loaded.settings).toEqual({ ...DEFAULT_SETTINGS, sidebar: "hidden", editor: "zed" })
  expect(loaded.problem).toBe("settings.json repaired")
})

test("a byte order mark is ignored", () => {
  const loaded = loadSettings(fileWith('﻿{"agents":{"claude":{"defaultMode":"default"}}}'))
  expect(loaded.settings).toEqual({ ...DEFAULT_SETTINGS, agents: { claude: { defaultMode: "default" } } })
  expect(loaded.problem).toBeNull()
})

test("a bad agent entry is reset alone, and another agent's own mode names are kept", () => {
  const loaded = loadSettings(
    fileWith('{"agents":{"claude":{"defaultMode":"plan"},"other":{"defaultMode":"build"},"broken":{"defaultMode":1}}}'),
  )
  expect(loaded.settings.agents).toEqual({ claude: { defaultMode: "plan" }, other: { defaultMode: "build" } })
  expect(loaded.problem).toBe("settings.json: invalid agents.broken, using the default")
})

test("a bad field is reset, the other fields are kept and the file is not archived", () => {
  const path = fileWith('{"theme":"no-such-theme","sidebar":"hidden","notifications":"waiting","extra":1}')
  const loaded = loadSettings(path)
  expect(loaded.settings).toEqual({ ...DEFAULT_SETTINGS, sidebar: "hidden", notifications: "waiting" })
  expect(loaded.problem).toBe("settings.json: invalid theme, using the default")
  expect(loaded.backup).toBeNull()
  expect(existsSync(`${path}.bak`)).toBe(false)
})

test("what the file has that this version cannot read stays through other saves, until that setting is saved", () => {
  const path = fileWith('{"theme":"no-such-theme","extra":1}')
  save(path, "sidebar", "hidden")
  expect(parseJson(readFileSync(path, "utf8"))).toMatchObject({
    value: { theme: "no-such-theme", extra: 1, sidebar: "hidden" },
  })
  save(path, "theme", "default-dark")
  expect(parseJson(readFileSync(path, "utf8"))).toMatchObject({ value: { theme: "default-dark", extra: 1 } })
})

test("saves keep what an agent's entry and the models hold that this version cannot read, and so does a repair", () => {
  const file = {
    version: 1,
    agents: {
      claude: { defaultMode: "someNewMode", replacedTold: ["gh"], extra: 1 },
      codex: { defaultMode: "x", newKey: 5 },
    },
    models: { favorites: ["claude:a"], hidden: [], order: ["z"] },
    future: { a: 1 },
    theme: "mod-theme",
  }
  const path = fileWith(JSON.stringify(file))
  const { settings } = loadSettings(path)
  expect(settings.agents["claude"]).toEqual({ replacedTold: ["gh"] })
  save(path, "sidebar", "hidden")
  expect(parseJson(readFileSync(path, "utf8"))).toEqual({ ok: true, value: { ...file, sidebar: "hidden" } })

  // Codex's mode is reset, and a model is hidden.
  save(path, "agents", { ...settings.agents, codex: { warned: true } })
  save(path, "models", { favorites: [], hidden: ["claude:a"] })
  const saved = {
    ...file,
    sidebar: "hidden",
    agents: { claude: file.agents.claude, codex: { newKey: 5, warned: true } },
    models: { favorites: [], hidden: ["claude:a"], order: ["z"] },
  }
  expect(parseJson(readFileSync(path, "utf8"))).toEqual({ ok: true, value: saved })

  const broken = fileWith(`${JSON.stringify(file).slice(0, -1)}, // mine\n}`)
  expect(loadSettings(broken).problem).toBe("settings.json repaired")
  expect(parseJson(readFileSync(broken, "utf8"))).toEqual({ ok: true, value: file })
})

test("a first save writes the version and that setting alone, and a reset takes it out again", () => {
  const path = fileWith(null)
  save(path, "providers", ["claude"])
  expect(inFile(path)).toEqual({ version: 1, providers: ["claude"] })
  // Picked, so it stays when the default changes.
  save(path, "theme", DEFAULT_SETTINGS.theme)
  expect(inFile(path)).toEqual({ version: 1, providers: ["claude"], theme: DEFAULT_SETTINGS.theme })
  save(path, "theme", undefined)
  expect(inFile(path)).toEqual({ version: 1, providers: ["claude"] })
})

test("a file deleted while the app runs comes back with what the window has changed", () => {
  const path = fileWith(null)
  const settings: StoredSettings = { ...DEFAULT_SETTINGS, editor: "zed", agents: { claude: { defaultMode: "plan" } } }
  saveChange("sidebar", () => "hidden", settings, path)
  expect(inFile(path)).toEqual({
    version: 1,
    editor: "zed",
    agents: { claude: { defaultMode: "plan" } },
    sidebar: "hidden",
  })
})

// Written by 0.8.1's saveSettings.
const FROM_0_8_1: Omit<StoredSettings, "rewindDays" | "usageText"> = {
  theme: "dusk",
  sidebar: "auto",
  thinking: "summarized",
  finishedTurns: "fold",
  motion: "full",
  sessionTitle: "yellowcode",
  editor: "default",
  notifications: "all",
  disabledMods: ["clock"],
  providers: ["claude", "codex"],
  models: { favorites: ["claude:opus"], hidden: [] },
  lastModel: { provider: "claude", ref: { provider: null, id: "opus" } },
  agents: { claude: { defaultMode: "plan", replacedTold: ["gh"] }, pi: { warned: true } },
  limitWait: "off",
  maxSubagents: 6,
  ownMcpServers: "on",
  providerPlugins: "off",
  memory: "on",
  keys: { sidebar: ["f3"] },
}

test("a file of 0.8.1 opens with all it says, and a save changes that setting alone", () => {
  const path = fileWith(JSON.stringify(FROM_0_8_1, null, 2))
  expect(loadSettings(path)).toEqual({
    settings: { ...DEFAULT_SETTINGS, ...FROM_0_8_1 },
    problem: null,
    backup: null,
  })
  save(path, "sidebar", "hidden")
  expect(inFile(path)).toEqual({ version: 1, ...FROM_0_8_1, sidebar: "hidden" })
})

test("a file of a newer version opens, and a save keeps its version and all this one does not know", () => {
  const newer = {
    version: 2,
    theme: { light: "a", dark: "b" },
    agents: { claude: { defaultMode: "plan", effort: "high" } },
    models: { favorites: ["claude:opus"], hidden: [], order: ["x"] },
    projects: { "/a": { memory: "off" } },
  }
  const path = fileWith(JSON.stringify(newer))
  expect(loadSettings(path).settings.models.favorites).toEqual(["claude:opus"])
  save(path, "sidebar", "hidden")
  saveChange("agents", (saved) => ({ ...saved, pi: { warned: true } }), DEFAULT_SETTINGS, path)
  expect(inFile(path)).toEqual({ ...newer, sidebar: "hidden", agents: { ...newer.agents, pi: { warned: true } } })
})

test("saves of two processes at the same moment all stay", async () => {
  const path = fileWith(null)
  const module = JSON.stringify(join(import.meta.dir, "settings-file.ts"))
  const saves = (name: string) => `
    import { DEFAULT_SETTINGS, saveChange } from ${module}
    for (let at = 0; at < 100; at++) {
      const add = (saved) => ({ ...saved, favorites: [...saved.favorites, "${name}:" + at] })
      if (!saveChange("models", add, DEFAULT_SETTINGS, ${JSON.stringify(path)}).saved) process.exit(1)
      // Two people's windows leave the lock free between saves; a loop without a pause does not.
      Bun.sleepSync(3)
    }`
  const names = ["a", "b"]
  const exits = names.map((name) => Bun.spawn([process.execPath, "-e", saves(name)], { stderr: "inherit" }).exited)
  expect(await Promise.all(exits)).toEqual([0, 0])
  const { favorites } = loadSettings(path).settings.models
  expect(favorites.toSorted()).toEqual(
    names.flatMap((name) => Array.from({ length: 100 }, (_, at) => `${name}:${at}`)).toSorted(),
  )
  expect(readdirSync(join(path, ".."))).toEqual(["settings.json"])
})

test("a lock another window holds or left behind stops no save", () => {
  const path = fileWith("{}")
  writeFileSync(`${path}.lock`, "")
  expect(save(path, "sidebar", "hidden")).toBe(true)
  expect(existsSync(`${path}.lock`)).toBe(true)
  utimesSync(`${path}.lock`, 1, 1)
  expect(save(path, "editor", "zed")).toBe(true)
  expect(existsSync(`${path}.lock`)).toBe(false)
  expect(inFile(path)).toEqual({ version: 1, sidebar: "hidden", editor: "zed" })
})

test("a save keeps the file's mode and its link, also a link to a file that is not there yet", () => {
  const path = fileWith("{}")
  chmodSync(path, 0o600)
  save(path, "sidebar", "hidden")
  expect(statSync(path).mode & 0o777).toBe(0o600)
  const folder = mkdtempSync(join(tmpdir(), "yellowcode-link-"))
  const link = join(folder, "settings.json")
  symlinkSync("dotfiles.json", link)
  save(link, "sidebar", "hidden")
  save(link, "editor", "zed")
  expect(lstatSync(link).isSymbolicLink()).toBe(true)
  expect(inFile(join(folder, "dotfiles.json"))).toEqual({ version: 1, sidebar: "hidden", editor: "zed" })
})

test("a file that cannot be read is reported and never saved over", () => {
  const path = fileWith(null)
  mkdirSync(path)
  expect(loadSettings(path)).toEqual({ settings: DEFAULT_SETTINGS, problem: UNREADABLE_PROBLEM, backup: null })
  expect(save(path, "theme", "dusk")).toBe(false)
  expect(statSync(path).isDirectory()).toBe(true)
})

test("each repair backs up the broken file it found, over no earlier backup", () => {
  const path = fileWith(TRUNCATED)
  loadSettings(path)
  writeFileSync(path, '{"sidebar": "hidden",')
  expect(loadSettings(path).backup).toBe(`${path}.bak.2`)
  expect(readFileSync(`${path}.bak`, "utf8")).toBe(TRUNCATED)
  expect(readFileSync(`${path}.bak.2`, "utf8")).toBe('{"sidebar": "hidden",')
})

test("a save over a file broken by hand while the app runs keeps what it says and backs it up", () => {
  const path = fileWith('{"theme":"dusk"}')
  loadSettings(path)
  const typo = '{\n  // fewer at once\n  "theme": "dusk",\n  "maxSubagents": 3,\n  "keys": {"sidebar": ["ctrl+q"]},\n}'
  writeFileSync(path, typo)
  expect(save(path, "sidebar", "hidden")).toBe(true)
  expect(loadSettings(path).settings).toMatchObject({
    sidebar: "hidden",
    maxSubagents: 3,
    keys: { sidebar: ["ctrl+q"] },
  })
  expect(readFileSync(`${path}.bak`, "utf8")).toBe(typo)
})

test("a key that would stop typing, a misspelt one and an unknown action keep the default and are named", () => {
  const keys = { palette: ["ctrl+p", "x"], search: ["ctlr+f"], paste: ["ctrl+pgae"], nonsense: ["ctrl+q"], mode: [] }
  const path = fileWith(JSON.stringify({ keys }))
  const loaded = loadSettings(path)
  expect(loaded.settings.keys).toEqual({ palette: ["ctrl+p"], mode: [] })
  expect(loaded.problem).toBe(
    'settings.json: invalid keys.palette "x", keys.search "ctlr+f", keys.paste "ctrl+pgae", keys.nonsense, using the default',
  )
  // A save of another action leaves what was left out as written.
  saveChange("keys", (saved) => ({ ...saved, sidebar: ["f3"] }), DEFAULT_SETTINGS, path)
  expect(inFile(path)).toEqual({ version: 1, keys: { ...keys, sidebar: ["f3"] } })
})

test("a save over a settings file emptied while the app runs keeps the window's other settings", () => {
  const path = fileWith("")
  saveChange("thinking", () => "hidden", { ...DEFAULT_SETTINGS, sidebar: "shown", providers: ["claude"] }, path)
  expect(inFile(path)).toEqual({ version: 1, sidebar: "shown", providers: ["claude"], thinking: "hidden" })
  expect(existsSync(`${path}.bak`)).toBe(false)
})

test("a read-only settings file is not replaced, and the save says why", () => {
  const path = fileWith('{"theme":"dusk"}')
  chmodSync(path, 0o444)
  expect(save(path, "sidebar", "hidden")).toBe(false)
  expect(readFileSync(path, "utf8")).toBe('{"theme":"dusk"}')
  expect(saveProblem()).toBe(READ_ONLY_PROBLEM)
})

test("a start opens the saved agent when it runs here, else the first installed one", async () => {
  const asked: string[] = []
  const runs = (installed: string[]) => (agent: string) => {
    asked.push(agent)
    return Promise.resolve(installed.includes(agent))
  }
  const agents = ["claude", "opencode", "codex"]
  // Nothing saved: the first installed one, and the last left is not asked.
  expect(await pickAgent(undefined, agents, runs(["opencode"]))).toBe("opencode")
  expect(asked).toEqual(["claude", "opencode"])
  // An agent YellowCode does not know counts as nothing saved.
  expect(await pickAgent("gone", agents, runs(["claude"]))).toBe("claude")
  // A saved agent that is not installed (or cannot run) gives the first installed one.
  asked.length = 0
  expect(await pickAgent("codex", agents, runs(["opencode"]))).toBe("opencode")
  expect(asked).toEqual(["codex", "claude"])
  expect(await pickAgent("opencode", agents, runs(["opencode", "claude"]))).toBe("opencode")
  // With one agent nothing is asked.
  asked.length = 0
  expect(await pickAgent(undefined, ["claude"], runs([]))).toBe("claude")
  expect(asked).toEqual([])
})

test("a start that fails goes on with the agents after it, in the order the start tried them", () => {
  const agents = ["claude", "opencode", "codex"]
  expect(fallbackAgents("codex", agents, "codex")).toEqual(["claude", "opencode"])
  expect(fallbackAgents("codex", agents, "claude")).toEqual(["opencode"])
  expect(fallbackAgents(undefined, agents, "opencode")).toEqual(["codex"])
  expect(fallbackAgents(undefined, agents, "codex")).toEqual([])
})
