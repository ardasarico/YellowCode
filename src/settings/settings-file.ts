import {
  chmodSync,
  closeSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs"
import { dirname, resolve } from "node:path"
import { createSignal } from "solid-js"
import { z } from "zod"
import type { AgentKindId, ModelRef, ModeId } from "../agent/ids.ts"
import { homePath } from "../paths.ts"
import { ACTIONS } from "../keys/actions.ts"
import { unusable } from "../keys/keys.ts"
import { log } from "../log/log.ts"
import { parseJson } from "../json.ts"
import { reloadThemes, themes } from "../theme/theme.ts"
import { type Channel, CHANNELS } from "../update/channels.ts"

export type SidebarSetting = "auto" | "shown" | "hidden"
export type ThinkingSetting = "summarized" | "hidden"
export type TitleSource = "yellowcode" | "agent"
export type MemorySetting = "on" | "off" | "provider"
// "default": the editor of $VISUAL or $EDITOR when it runs in the terminal, else the system's default app ("system").
export const EDITORS = ["default", "system", "zed", "vscode", "cursor"] as const
export type Editor = (typeof EDITORS)[number]
export const NOTIFICATIONS = ["all", "waiting", "off"] as const
export type NotificationSetting = (typeof NOTIFICATIONS)[number]

// What YellowCode keeps for one agent, under the agent's id. `warned`: the agent's one-time warning was shown;
// `replacedTold`: the names whose notice about a shared server over the agent's own was shown.
export type AgentPrefs = { defaultMode?: ModeId; warned?: boolean; replacedTold?: string[] }

// Models by modelKey: `favorites` are the ones Shift+←→ walks, `hidden` the ones /model leaves out.
export type ModelMarks = { favorites: string[]; hidden: string[] }

// A model as favorites and hidden marks keep it: the provider and the listed row it is picked by, which stays when the
// model behind an alias changes.
export const modelKey = (provider: AgentKindId, ref: ModelRef): string =>
  joinKey(provider, ref.provider === null ? ref.id : `${ref.provider}/${ref.id}`)

const joinKey = (provider: AgentKindId, model: string) => `${provider}:${model}`

// A provider and its model, null for the provider's own.
export type LastModel = { provider: AgentKindId; ref: ModelRef | null }

export type StoredSettings = {
  theme: string
  sidebar: SidebarSetting
  thinking: ThinkingSetting
  // "fold": the tool rows of a turn that ended shrink to one line per run.
  finishedTurns: "fold" | "show"
  // "reduced": nothing moves on its own.
  motion: "full" | "reduced"
  // Whether a limit's number says what is left of it or what is used; its bar fills with use either way.
  usageText: "left" | "used"
  sessionTitle: TitleSource
  editor: Editor
  notifications: NotificationSetting
  disabledMods: string[]
  // Unset until the user picks one; updates then follow how YellowCode was installed (defaultChannel).
  updates?: Channel
  // Unset until the user picks them.
  providers?: AgentKindId[]
  models: ModelMarks
  // The model the last session used, which a start opens in a project not used before (src/session/project-last.ts).
  lastModel?: { provider: AgentKindId; ref: ModelRef }
  agents: Record<AgentKindId, AgentPrefs>
  // "on": a turn a limit cut off goes on by itself once the limit is free (src/live/limit-wait.ts).
  limitWait: "on" | "off"
  // How many subagents run at once; the others wait.
  maxSubagents: number
  // How many days rewind keeps its copies of files, in every project.
  rewindDays: number
  // "off": the providers' own configured MCP servers stay out of YellowCode's sessions.
  ownMcpServers: "on" | "off"
  // "off": a provider starts without the plugins installed in it, where it can (caps.pluginsOff).
  providerPlugins: "on" | "off"
  // "on": YellowCode's memory, with the providers' own off. "provider": theirs, without YellowCode's. "off": neither.
  memory: MemorySetting
  // The keys the user gave an action, by its id (src/keys/keymap.ts); an action that is not here has its defaults.
  keys: Record<string, string[]>
}

export const DEFAULT_SETTINGS: StoredSettings = {
  theme: "default-dark",
  sidebar: "auto",
  thinking: "summarized",
  finishedTurns: "fold",
  motion: "full",
  usageText: "left",
  sessionTitle: "yellowcode",
  editor: "default",
  notifications: "all",
  disabledMods: [],
  // Present, so a file cut short is searched for them too.
  updates: undefined,
  providers: undefined,
  models: { favorites: [], hidden: [] },
  lastModel: undefined,
  agents: {},
  limitWait: "off",
  maxSubagents: 6,
  rewindDays: 7,
  ownMcpServers: "on",
  providerPlugins: "off",
  memory: "on",
  keys: {},
}

// The format of the file, in its `version`. The file holds only what the user changed. A newer version is read and saved
// like this one, so never give a key a new shape or meaning: use a new key instead.
const VERSION = "version"
const FORMAT = 1

// Claude's mode when none is saved for it.
export const DEFAULT_MODE: ModeId = "auto"

// The order a start tries the agents in: the saved one first.
const agentOrder = (saved: AgentKindId | undefined, agents: AgentKindId[]): AgentKindId[] =>
  saved !== undefined && agents.includes(saved) ? [saved, ...agents.filter((agent) => agent !== saved)] : agents

// The agents a start tries when `failed` did not start: those after it in the order `pickAgent` uses.
export function fallbackAgents(saved: AgentKindId | undefined, agents: AgentKindId[], failed: AgentKindId) {
  const order = agentOrder(saved, agents)
  return order.slice(order.indexOf(failed) + 1)
}

// The agent a start opens: the saved one when it runs here, else the first of `agents` that does. The last one left is
// not asked, since nothing else could open; with nothing saved and one agent, nothing is asked.
export async function pickAgent(
  saved: AgentKindId | undefined,
  agents: AgentKindId[],
  runs: (agent: AgentKindId) => Promise<boolean>,
): Promise<AgentKindId | undefined> {
  const order = agentOrder(saved, agents)
  // One at a time: the first that runs wins, and the ones after it are never asked.
  // oxlint-disable-next-line no-await-in-loop
  for (const agent of order.slice(0, -1)) if (await runs(agent)) return agent
  return order.at(-1)
}

// The mode the user saved for the agent's new sessions; null leaves it to the agent.
export function defaultModeIn(settings: StoredSettings, agent: AgentKindId): ModeId | null {
  return settings.agents[agent]?.defaultMode ?? null
}

// What the agent's new sessions start in: the saved mode, else Claude's own for Claude, else the agent's default (null).
export const startModeIn = (settings: StoredSettings, agent: AgentKindId): ModeId | null =>
  defaultModeIn(settings, agent) ?? (agent === CLAUDE_ENTRY ? DEFAULT_MODE : null)

// Until each agent says its own modes, only Claude's entry is checked against mode names.
const CLAUDE_ENTRY = "claude"

const Stored = z.record(z.string(), z.unknown())

const isTheme = (id: string) => themes().some((theme) => theme.id === id)
const Theme = z.string().refine((id) => {
  if (isTheme(id)) return true
  // Another window may have added it since the files were read.
  reloadThemes()
  return isTheme(id)
})
const Sidebar = z.enum(["auto", "shown", "hidden"])
const Thinking = z.enum(["summarized", "hidden"])
const FinishedTurns = z.enum(["fold", "show"])
const Motion = z.enum(["full", "reduced"])
const UsageText = z.enum(["left", "used"])
const SessionTitle = z.enum(["yellowcode", "agent"])
const ClaudeMode = z.enum(["auto", "default", "acceptEdits", "plan", "bypassPermissions", "dontAsk"])
const EditorSchema = z.enum(EDITORS)
const Notifications = z.enum(NOTIFICATIONS)
const DisabledMods = z.array(z.string())
const Updates = z.enum(CHANNELS)
export const MAX_SUBAGENTS = 10
const MaxSubagents = z.number().int().min(1).max(MAX_SUBAGENTS)
const RewindDays = z.number().int().min(1).max(3650)
const OnOff = z.enum(["on", "off"])
const Memory = z.enum(["on", "off", "provider"])
const Providers = z.array(z.string()).min(1)
const Keys = z.array(z.string()).default([])
const Shortcuts = z.record(z.string(), z.array(z.string()))
const Models = z.object({ favorites: Keys, hidden: Keys })
const LastModel = z.object({
  provider: z.string(),
  ref: z.object({ provider: z.string().nullable(), id: z.string() }),
})
const AgentEntry = z.object({
  defaultMode: z.string().optional(),
  warned: z.boolean().optional(),
  replacedTold: z.array(z.string()).optional(),
})
const ClaudeEntry = AgentEntry.extend({ defaultMode: ClaudeMode.optional() })

export type LoadedSettings = {
  settings: StoredSettings
  problem: string | null
  backup: string | null
}

export const SAVE_PROBLEM = "Couldn't save settings.json. Your changes last until you quit."
export const READ_ONLY_PROBLEM = "settings.json is read-only. Your changes last until you quit."
export const UNREADABLE_PROBLEM = "Couldn't read settings.json. Your changes last until you quit."
// Counts failed saves, so every failure can show the notice again after it was cleared.
const [failedSaves, setFailedSaves] = createSignal(0)
export { failedSaves }
let readOnly = false
// What the last failed save says.
export const saveProblem = () => (readOnly ? READ_ONLY_PROBLEM : SAVE_PROBLEM)
export const saveFailed = () => setFailedSaves((count) => count + 1)

function asStored(value: unknown): Record<string, unknown> | null {
  const parsed = Stored.safeParse(value)
  return parsed.success ? parsed.data : null
}

function parseJsonc(text: string): unknown {
  try {
    return Bun.JSONC.parse(text)
  } catch {
    return null
  }
}

// The array or object right after `"key":`, when the file still has all of it.
function valueAt(text: string, key: string): unknown {
  const found = new RegExp(`"${key}"\\s*:\\s*(?=[[{])`).exec(text)
  if (!found) return undefined
  const start = found.index + found[0].length
  let depth = 0
  let quoted = false
  for (let at = start; at < text.length; at++) {
    const char = text[at]
    if (quoted) {
      if (char === "\\") at++
      else if (char === '"') quoted = false
    } else if (char === '"') quoted = true
    else if (char === "[" || char === "{") depth++
    else if ((char === "]" || char === "}") && --depth === 0) return parseJsonc(text.slice(start, at + 1)) ?? undefined
  }
  return undefined
}

function salvage(text: string): Record<string, unknown> {
  const stored: Record<string, unknown> = {}
  for (const key of [VERSION, ...Object.keys(DEFAULT_SETTINGS)]) {
    const match = new RegExp(`"${key}"\\s*:\\s*(?:"([^"\\\\]*)"|(\\d+)\\s*[,}])`).exec(text)
    const value = match ? (match[1] ?? Number(match[2])) : valueAt(text, key)
    if (value !== undefined) stored[key] = value
  }
  if ("agents" in stored) return stored
  // An agent's entry as a save writes it.
  const agents: Record<string, unknown> = {}
  for (const [, agent = "", mode] of text.matchAll(/"([^"\\]+)"\s*:\s*\{\s*"defaultMode"\s*:\s*"([^"\\]*)"/g))
    agents[agent] = { defaultMode: mode }
  if (Object.keys(agents).length > 0) stored["agents"] = agents
  return stored
}

// The fields of an agent's entry that hold what they should; null when none does and one does not.
function readEntry(agent: string, entry: unknown): { fields: z.output<typeof AgentEntry> | null; bad: boolean } {
  const schema = agent === CLAUDE_ENTRY ? ClaudeEntry : AgentEntry
  const whole = schema.safeParse(entry)
  if (whole.success) return { fields: whole.data, bad: false }
  const shape = new Map<string, z.ZodType>(Object.entries(schema.shape))
  const good = Object.entries(asStored(entry) ?? {}).filter(([key, value]) => shape.get(key)?.safeParse(value).success)
  return { fields: good.length > 0 ? schema.parse(Object.fromEntries(good)) : null, bad: true }
}

// Each agent's entry stands alone, so a bad one leaves the others.
function readAgents(stored: Record<string, unknown>, invalid: string[]): StoredSettings["agents"] | undefined {
  if (!("agents" in stored)) return undefined
  const entries = asStored(stored["agents"])
  if (!entries) {
    invalid.push("agents")
    return undefined
  }
  const agents: StoredSettings["agents"] = {}
  for (const [agent, entry] of Object.entries(entries)) {
    const { fields, bad } = readEntry(agent, entry)
    if (bad) invalid.push(`agents.${agent}`)
    if (fields) agents[agent] = fields
  }
  return agents
}

// An action YellowCode does not have and a key it cannot take are left out, and the action keeps its default keys.
function readKeys(stored: Record<string, unknown>, invalid: string[]): StoredSettings["keys"] | undefined {
  if (!("keys" in stored)) return undefined
  const saved = Shortcuts.safeParse(stored["keys"])
  if (!saved.success) {
    invalid.push("keys")
    return undefined
  }
  const keys: StoredSettings["keys"] = {}
  for (const [action, list] of Object.entries(saved.data)) {
    if (!ACTIONS.some(({ id }) => id === action)) {
      invalid.push(`keys.${action}`)
      continue
    }
    const good = list.filter((key) => unusable(key) === null)
    const bad = list.filter((key) => unusable(key) !== null)
    if (bad.length > 0) invalid.push(`keys.${action} ${bad.map((key) => `"${key}"`).join(" ")}`)
    if (good.length > 0 || list.length === 0) keys[action] = good
  }
  return keys
}

function readStored(stored: Record<string, unknown>) {
  const found: Partial<StoredSettings> = {}
  const invalid: string[] = []
  function read<K extends keyof StoredSettings>(key: K, schema: z.ZodType<StoredSettings[K]>) {
    if (!(key in stored)) return
    const field = schema.safeParse(stored[key])
    if (field.success) found[key] = field.data
    else invalid.push(key)
  }
  read("theme", Theme)
  read("sidebar", Sidebar)
  read("thinking", Thinking)
  read("finishedTurns", FinishedTurns)
  read("motion", Motion)
  read("usageText", UsageText)
  read("sessionTitle", SessionTitle)
  read("providers", Providers)
  read("models", Models)
  read("lastModel", LastModel)
  const agents = readAgents(stored, invalid)
  if (agents) found.agents = agents
  read("editor", EditorSchema)
  read("notifications", Notifications)
  read("disabledMods", DisabledMods)
  read("updates", Updates)
  read("limitWait", OnOff)
  read("maxSubagents", MaxSubagents)
  read("rewindDays", RewindDays)
  read("ownMcpServers", OnOff)
  read("providerPlugins", OnOff)
  read("memory", Memory)
  const keys = readKeys(stored, invalid)
  if (keys) found.keys = keys
  return { settings: { ...DEFAULT_SETTINGS, ...found }, found, invalid }
}

// Files that exist but could not be read: saving would replace what the user still has there.
const unreadable = new Set<string>()

// `repair` false leaves a broken file as it is.
export function loadSettings(path = homePath("settings.json"), repair = true): LoadedSettings {
  let text: string
  try {
    text = readFileSync(path, "utf8")
  } catch (error) {
    if (isMissing(error)) return { settings: { ...DEFAULT_SETTINGS }, problem: null, backup: null }
    log.warn("cannot read the settings", error)
    unreadable.add(path)
    return { settings: { ...DEFAULT_SETTINGS }, problem: UNREADABLE_PROBLEM, backup: null }
  }
  const json = objectIn(text)
  if (json) {
    const { settings, invalid } = readStored(json)
    const problem = invalid.length > 0 ? `settings.json: invalid ${invalid.join(", ")}, using the default` : null
    return { settings, problem, backup: null }
  }
  const { settings } = readStored(objectInBroken(text))
  if (!repair) return { settings, problem: "settings.json is broken", backup: null }
  const { saved, backup } = rewrite(path, (raw) => raw ?? {})
  if (!saved)
    return { settings, problem: "settings.json is broken and couldn't be repaired. Fix it in an editor.", backup: null }
  // Another window repaired it first.
  if (backup === null) return loadSettings(path)
  return { settings, problem: "settings.json repaired", backup }
}

// What the file says now; null when it is gone, broken or could not be read.
export function settingsNow(path = homePath("settings.json")): StoredSettings | null {
  if (unreadable.has(path)) return null
  try {
    const json = objectIn(readText(path) ?? "")
    return json && readStored(json).settings
  } catch {
    return null
  }
}

const withoutMark = (text: string) => text.replace(/^\uFEFF/, "")

function objectIn(text: string): Record<string, unknown> | null {
  const parsed = parseJson(withoutMark(text))
  return parsed.ok ? asStored(parsed.value) : null
}

const objectInBroken = (text: string) => asStored(parseJsonc(withoutMark(text))) ?? salvage(text)

// settings.json.bak, or the next number when that holds an earlier broken file.
function freeBackup(path: string): string {
  const now = readFileSync(path)
  for (let count = 1; ; count++) {
    const backup = count === 1 ? `${path}.bak` : `${path}.bak.${count}`
    if (!existsSync(backup) || readFileSync(backup).equals(now)) return backup
  }
}

const isMissing = (error: unknown) => error instanceof Error && "code" in error && error.code === "ENOENT"

// Null when there is no file.
function readText(path: string): string | null {
  try {
    return readFileSync(path, "utf8")
  } catch (error) {
    if (isMissing(error)) return null
    throw error
  }
}

// The file a symlinked settings.json stands for, also one that is not there yet, so the link stays.
function linkedFile(path: string): string {
  try {
    return realpathSync(path)
  } catch {
    try {
      return resolve(realpathSync(dirname(path)), readlinkSync(path))
    } catch {
      return path
    }
  }
}

// A save takes well under a millisecond, so another window's is over within a few tries. The interface waits for this:
// past them (a crash left the lock) the save goes on without it.
const LOCK_TRIES = 10
const LOCK_STALE_MS = 1000

const noLock = () => {}

// Gives back how to let go of the lock.
function lock(target: string): () => void {
  const path = `${target}.lock`
  for (let tries = 0; tries < LOCK_TRIES; tries++) {
    try {
      closeSync(openSync(path, "wx"))
      return () => rmSync(path, { force: true })
    } catch (error) {
      // A folder that cannot be written to fails at the write itself, with its own problem.
      if (!(error instanceof Error && "code" in error && error.code === "EEXIST")) break
      const taken = statSync(path, { throwIfNoEntry: false })
      if (taken && Date.now() - taken.mtimeMs > LOCK_STALE_MS) rmSync(path, { force: true })
      else Bun.sleepSync(1)
    }
  }
  return noLock
}

// How often a save starts again because the file changed under it (an editor, a YellowCode that takes no lock).
const REWRITES = 5

// Puts what `change` makes of the file's object in its place; `change` gets null when there is no file, and runs again
// when the file changed meanwhile. A broken file is backed up first. Written beside the file and renamed over it, so a
// failed write leaves the old one whole.
function rewrite(
  path: string,
  change: (raw: Record<string, unknown> | null) => Record<string, unknown>,
): { saved: boolean; backup: string | null } {
  const target = linkedFile(path)
  const temp = `${target}.${process.pid}.tmp`
  let backup: string | null = null
  let unlock = noLock
  try {
    mkdirSync(dirname(target), { recursive: true, mode: 0o700 })
    unlock = lock(target)
    for (let tries = 1; ; tries++) {
      const before = readText(target)
      const mode = statSync(target, { throwIfNoEntry: false })?.mode
      // A rename would go around the lock the user put on the file.
      readOnly = mode !== undefined && (mode & 0o200) === 0
      if (readOnly) return { saved: false, backup }
      // An empty file holds nothing to keep or back up, so it is as good as gone.
      const empty = before === null || before.trim() === ""
      let raw = empty ? null : objectIn(before)
      if (!empty && raw === null) {
        backup = freeBackup(path)
        copyFileSync(target, backup)
        raw = objectInBroken(before)
      }
      writeFileSync(temp, `${JSON.stringify({ [VERSION]: FORMAT, ...change(raw) }, null, 2)}\n`, { mode: 0o600 })
      if (mode !== undefined) chmodSync(temp, mode)
      if (tries < REWRITES && readText(target) !== before) continue
      renameSync(temp, target)
      return { saved: true, backup }
    }
  } catch (error) {
    rmSync(temp, { force: true })
    log.warn("cannot save the settings", error)
    return { saved: false, backup }
  } finally {
    unlock()
  }
}

// The setting as it goes into the file: what the file holds inside `agents` and `models` that this version does not
// know or could not read stays.
function merged(
  key: keyof StoredSettings,
  raw: Record<string, unknown>,
  settings: Partial<StoredSettings>,
  read: Partial<StoredSettings>,
): unknown {
  if (key === "keys") {
    // An entry this window did not change stays as written, with what was left out of it; so does one it could not use.
    const written = asStored(raw["keys"]) ?? {}
    const keys = { ...written }
    for (const action of Object.keys(read.keys ?? {})) delete keys[action]
    for (const [action, list] of Object.entries(settings.keys ?? {}))
      keys[action] = JSON.stringify(list) === JSON.stringify(read.keys?.[action]) ? written[action] : list
    return keys
  }
  if (key === "models") return { ...asStored(raw["models"]), ...settings.models }
  if (key !== "agents") return settings[key]
  const agents = { ...asStored(raw["agents"]) }
  for (const [agent, prefs] of Object.entries(settings.agents ?? {})) {
    const entry = { ...asStored(agents[agent]) }
    // One that was read from the file and is gone now was reset.
    for (const name of Object.keys(read.agents?.[agent] ?? {})) delete entry[name]
    for (const [name, value] of Object.entries(prefs)) if (value !== undefined) entry[name] = value
    agents[agent] = entry
  }
  return agents
}

// The settings that differ from their defaults, for a new file; more than the one saved when the file was deleted while
// YellowCode runs.
function changedSettings(settings: StoredSettings): Record<string, unknown> {
  const defaults = new Map<string, unknown>(Object.entries(DEFAULT_SETTINGS))
  return Object.fromEntries(
    Object.entries(settings).filter(
      ([key, value]) => defaults.has(key) && JSON.stringify(value) !== JSON.stringify(defaults.get(key)),
    ),
  )
}

// Saves `key` as what `update` makes of its value in the file now, so what another window saved since this one read the
// file stays; undefined takes it out of the file, back to the default. What this version cannot read in the file stays
// too, a key it does not know or a value that fails its check, unless it is `key`. `settings` are this window's, for a
// file that is gone or cannot be written. Gives the value to go on with; when it was not saved, call saveFailed.
export function saveChange<K extends keyof StoredSettings>(
  key: K,
  update: (saved: StoredSettings[K]) => StoredSettings[K] | undefined,
  settings: StoredSettings,
  path = homePath("settings.json"),
): { value: StoredSettings[K]; saved: boolean } {
  let next: StoredSettings[K] | undefined
  const { saved } = unreadable.has(path)
    ? { saved: false }
    : rewrite(path, (raw) => {
        const object = raw ?? changedSettings(settings)
        const read = readStored(object)
        next = update(read.settings[key])
        if (next === undefined) delete object[key]
        else object[key] = merged(key, object, { ...settings, [key]: next }, read.found)
        return object
      })
  if (!saved) next = update(settings[key])
  return { value: next ?? DEFAULT_SETTINGS[key], saved }
}

// `now`, a list another window may have changed since, with what went from `before` to `after` done to it.
export const changedList = (now: string[], before: string[], after: string[]): string[] => [
  ...now.filter((item) => after.includes(item) || !before.includes(item)),
  ...after.filter((item) => !before.includes(item) && !now.includes(item)),
]
