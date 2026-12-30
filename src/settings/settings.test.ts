import { afterEach, expect, test } from "bun:test"
import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { dirname } from "node:path"
import { createEffect, createRoot, on } from "solid-js"
import { unwrap } from "solid-js/store"
import { CLAUDE_MODES } from "../agents/claude/lists.ts"
import { homePath } from "../paths.ts"
import {
  addProvider,
  firstReplaced,
  initSettings,
  pickedMode,
  refreshSettings,
  removeProvider,
  resetDefaultMode,
  savedModeOf,
  setDefaultMode,
  setDisabledMods,
  setSetting,
  settings,
  toggleFavorite,
} from "./settings.ts"
import { nextMode } from "../agent/modes.ts"
import { modelChoices } from "../models/choices.ts"
import { DEFAULT_SETTINGS, loadSettings, type StoredSettings } from "./settings-file.ts"

const next = (mode: string | null) => nextMode(CLAUDE_MODES, mode)

test("Shift+Tab goes auto, accept edits, plan and back; other modes go to auto", () => {
  expect([next("auto"), next("acceptEdits"), next("plan")]).toEqual(["acceptEdits", "plan", "auto"])
  expect([next("default"), next("bypassPermissions"), next(null)]).toEqual(["auto", "auto", "acceptEdits"])
})

const row = (id: string, resolves: string) => ({
  ref: { provider: null, id },
  label: id,
  note: "",
  resolves,
  efforts: [],
  images: true,
  window: null,
})

test("claude's models after its family rows are the older ones, a new one without a family name is not", () => {
  const listed = [
    row("default", "claude-opus-5-5"),
    row("opus", "claude-opus-5-5"),
    row("claude-fable-5-2", "claude-fable-5-2"),
    row("fable", "claude-fable-5-1"),
    row("haiku", "claude-haiku-5-5"),
    row("claude-opus-4-8", "claude-opus-4-8"),
  ]
  expect(modelChoices(listed).map(({ id, older }) => [id, older === true])).toEqual([
    ["claude-opus-5-5", false],
    ["claude-fable-5-2", false],
    ["claude-fable-5-1", false],
    ["claude-haiku-5-5", false],
    ["claude-opus-4-8", true],
  ])
})

afterEach(() => {
  initSettings(DEFAULT_SETTINGS)
  rmSync(homePath("settings.json"), { force: true })
})

const START: StoredSettings = {
  ...DEFAULT_SETTINGS,
  providers: ["claude", "codex"],
  models: { favorites: ["claude:haiku"], hidden: [] },
  disabledMods: ["clock"],
}

// This window starts from START; another one has saved `other` since.
function anotherSaved(other: Partial<StoredSettings>): void {
  initSettings(START)
  mkdirSync(dirname(homePath("settings.json")), { recursive: true })
  writeFileSync(homePath("settings.json"), JSON.stringify({ version: 1, ...START, ...other }))
}

test("a window's saves keep what another one put in the same lists, and take it over", () => {
  anotherSaved({
    providers: ["claude", "codex", "pi"],
    models: { favorites: ["claude:opus", "claude:haiku"], hidden: ["pi:a"] },
    disabledMods: ["clock", "notes"],
    agents: { codex: { defaultMode: "full" } },
  })
  toggleFavorite("claude", { provider: null, id: "haiku" })
  setDisabledMods([])
  expect(removeProvider("codex", "claude")).toBeNull()
  addProvider("opencode")
  firstReplaced("codex", "gh")
  const expected = {
    providers: ["claude", "pi", "opencode"],
    models: { favorites: ["claude:opus"], hidden: ["pi:a"] },
    disabledMods: ["notes"],
    agents: { codex: { defaultMode: "full", replacedTold: ["gh"] } },
  }
  expect(loadSettings().settings).toMatchObject(expected)
  expect(unwrap(settings)).toMatchObject(expected)
})

test("the last provider another window left stays", () => {
  anotherSaved({ providers: ["codex"] })
  expect(removeProvider("codex", "claude")).toBe("can't remove the last provider")
  expect(loadSettings().settings.providers).toEqual(["codex"])
})

test("a start mode from another window is for new sessions, only one picked here switches the running session", () => {
  anotherSaved({ agents: { claude: { defaultMode: "bypassPermissions" } } })
  const switched: (string | null | undefined)[] = []
  const dispose = createRoot((done) => {
    createEffect(on(pickedMode, (picked) => switched.push(picked?.mode), { defer: true }))
    return done
  })
  expect(savedModeOf("claude")).toBeNull()
  refreshSettings()
  expect(savedModeOf("claude")).toBe("bypassPermissions")
  firstReplaced("claude", "gh")
  expect(switched).toEqual([])

  setDefaultMode("claude", "plan")
  setDefaultMode("claude", "plan")
  resetDefaultMode("claude")
  expect(switched).toEqual(["plan"])
  expect(loadSettings().settings.agents).toEqual({ claude: { replacedTold: ["gh"] } })
  dispose()
})

test("reading the file again takes over what another window saved, but not over what could not be saved here", () => {
  const folder = dirname(homePath("settings.json"))
  anotherSaved({ sidebar: "hidden", disabledMods: [] })
  chmodSync(folder, 0o500)
  setSetting("editor", "zed")
  chmodSync(folder, 0o700)
  refreshSettings()
  expect(unwrap(settings)).toMatchObject({ sidebar: "hidden", disabledMods: [], editor: "zed" })

  // A file that is gone or broken says nothing.
  writeFileSync(homePath("settings.json"), "{")
  refreshSettings()
  expect(settings.sidebar).toBe("hidden")
  setSetting("editor", "default")
})

test("a theme another window added and picked shows here too", () => {
  mkdirSync(homePath("themes"), { recursive: true })
  writeFileSync(homePath("themes", "added.json"), readFileSync("official/themes/nord.json"))
  anotherSaved({ theme: "added" })
  refreshSettings()
  expect(settings.theme).toBe("added")
})
