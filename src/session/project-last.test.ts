import { afterEach, beforeEach, expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { CLAUDE_MODES } from "../agents/claude/lists.ts"
import { keepMode, keepUsed, lastOpened, lastUsed, startEffortOf, startModeOf } from "./project-last.ts"
import { DEFAULT_SETTINGS, type StoredSettings } from "./settings-file.ts"

let folder: string
let path: string
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "yc-last-"))
  path = join(folder, "projects", "app.json")
})
afterEach(() => rmSync(folder, { recursive: true, force: true }))

const opus = { provider: null, id: "opus" }
const saved: StoredSettings = {
  ...DEFAULT_SETTINGS,
  providers: ["claude", "codex"],
  lastModel: { provider: "claude", ref: { provider: null, id: "haiku" } },
}

test("a project opens what it was last used with, each provider with its own model, effort and mode", () => {
  expect(lastOpened("/", saved, path)).toEqual(saved.lastModel)
  keepUsed("/", "claude", { model: opus }, path)
  keepUsed("/", "claude", { effort: "high" }, path)
  keepUsed("/", "codex", { effort: "low" }, path)
  expect(lastOpened("/", saved, path)).toEqual({ provider: "codex", ref: null })
  expect(lastUsed("/", "claude", path)).toEqual({ model: opus, effort: "high" })
  // A provider that was removed since opens nothing.
  expect(lastOpened("/", { ...saved, providers: ["claude"] }, path)).toEqual(saved.lastModel)
  // A model without the level starts with its own.
  expect(startEffortOf({ effort: "high" }, [{ id: "low", label: "low" }])).toBeNull()
})

test("bypass is never kept, and a start mode of the settings wins over the project's last one", () => {
  const start = (settings = saved) => startModeOf(settings, "claude", lastUsed("/", "claude", path))
  expect(start()).toBe("auto")
  keepMode("/", "claude", "acceptEdits", CLAUDE_MODES, path)
  keepMode("/", "claude", "bypassPermissions", CLAUDE_MODES, path)
  keepMode("/", "claude", "unknown", CLAUDE_MODES, path)
  expect(start()).toBe("acceptEdits")
  expect(start({ ...saved, agents: { claude: { defaultMode: "plan" } } })).toBe("plan")
})
