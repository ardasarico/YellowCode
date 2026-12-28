import type { Capabilities } from "../../agent/capabilities.ts"
import type { AgentKindId } from "../../agent/ids.ts"
import type { ModeRow } from "../../agent/lists.ts"
import {
  DEFAULT_SESSION_SETTINGS,
  resetDefaultMode,
  resetSetting,
  savedModeOf,
  type SessionSettings,
  setDefaultMode,
  setSessionSettings,
  setSetting,
  settings,
} from "../../settings/settings.ts"
import { MAX_SUBAGENTS, type StoredSettings } from "../../settings/settings-file.ts"
import { setTheme, theme, themeEntries, themeId } from "../../theme/theme.ts"
import type { DialogItem, DialogSection } from "../dialog/list.ts"
import { editorChoices, editorName } from "../dialog/open-file.ts"
import { defaultChannel, installMethod } from "../../update/method.ts"
import { channelChanged } from "../../update/updater.ts"

type SettingOption<V extends string = string> = { value: V; label: string; note?: string; tag?: string }

// The settings picked from a list; disabledMods is changed in /mods.
type ChoiceKey = { [K in keyof StoredSettings]-?: StoredSettings[K] extends string ? K : never }[keyof StoredSettings]

type Stored<K extends ChoiceKey> = {
  key: K
  section: string
  label: string
  options: SettingOption<StoredSettings[K]>[]
}

export type SettingDefinition = {
  key: string
  section: string
  label: string
  readonly options: SettingOption[]
  value(): string
  set(value: string): void
  reset(): void
}

// The definition is read on every use, so options given by a getter stay current.
function stored<K extends ChoiceKey>(definition: Stored<K>): SettingDefinition {
  return {
    key: definition.key,
    section: definition.section,
    label: definition.label,
    get options() {
      return definition.options
    },
    value: () => settings[definition.key],
    set(value) {
      const option = definition.options.find((candidate) => candidate.value === value)
      if (option) setSetting(definition.key, option.value)
    },
    reset: () => resetSetting(definition.key),
  }
}

// "auto" as "Auto", "acceptEdits" as "Accept edits".
const capital = (text: string) =>
  text === "dontAsk"
    ? "Don't ask"
    : text.charAt(0).toUpperCase() + text.slice(1).replace(/[A-Z]/g, (letter) => ` ${letter.toLowerCase()}`)

const same = <V extends string>(values: readonly V[]): SettingOption<V>[] =>
  values.map((value) => ({ value, label: capital(value) }))

export const THEME = stored({
  key: "theme",
  section: "Appearance",
  label: "Theme",
  get options() {
    return themeEntries()
      .filter((entry) => entry.problem === null)
      .map(({ id, name, source }) => ({ value: id, label: name, tag: source === "user" ? "user" : undefined }))
  },
})

// No mode's id is empty.
const LAST_MODE = ""

// The mode the agent's new sessions start in, kept for that agent.
const defaultMode = (agent: AgentKindId, modes: ModeRow[]): SettingDefinition => ({
  key: "permissionMode",
  section: "Session",
  label: "Permission mode",
  options: [
    { value: LAST_MODE, label: "Last used here", note: "Starts in this project's last mode, but never in bypass." },
    ...modes.map(({ id, label, description }) => ({
      value: id,
      label: /^[a-z]+([A-Z][a-z]+)*$/.test(label) ? capital(label) : label,
      note: description || undefined,
    })),
  ],
  value: () => savedModeOf(agent) ?? LAST_MODE,
  set(value) {
    if (value === LAST_MODE) return resetDefaultMode(agent)
    if (modes.some((mode) => mode.id === value)) setDefaultMode(agent, value)
  },
  reset: () => resetDefaultMode(agent),
})

// An agent YellowCode can open, by its name.
export type AgentOption = { id: AgentKindId; name: string }

// The provider in use, with what decides which rows do something for it. `makesTitles`: it answers YellowCode's
// request for a session title.
export type SettingsAgent = AgentOption & { caps: Capabilities; makesTitles: boolean }

const SIDEBAR = stored<"sidebar">({
  key: "sidebar",
  section: "Appearance",
  label: "Sidebar",
  options: same(["auto", "shown", "hidden"]),
})

const THINKING = stored<"thinking">({
  key: "thinking",
  section: "Appearance",
  label: "Thinking",
  options: same(["summarized", "hidden"]),
})

const FINISHED_TURNS = stored<"finishedTurns">({
  key: "finishedTurns",
  section: "Appearance",
  label: "Finished turns",
  options: [
    { value: "fold", label: "Fold tools" },
    { value: "show", label: "Show tools" },
  ],
})

const MOTION = stored<"motion">({
  key: "motion",
  section: "Appearance",
  label: "Motion",
  options: [
    { value: "full", label: "Full" },
    { value: "reduced", label: "Reduced", note: "Stops animations and GIFs, the cat included." },
  ],
})

const USAGE_TEXT = stored<"usageText">({
  key: "usageText",
  section: "Appearance",
  label: "Usage limits",
  options: [
    { value: "left", label: "% left" },
    { value: "used", label: "% used" },
  ],
})

const sessionTitle = (agentName: string) =>
  stored({
    key: "sessionTitle",
    section: "Session",
    label: "Session title",
    options: [
      { value: "yellowcode", label: "YellowCode" },
      { value: "agent", label: agentName },
    ],
  })

const EDITOR = stored({
  key: "editor",
  section: "Session",
  label: "Open files in",
  get options() {
    const own =
      editorName("default") === editorName("system") ? undefined : "Your $VISUAL or $EDITOR, in this terminal."
    return editorChoices(settings.editor).map((value) => ({
      value,
      label: editorName(value),
      note: value === "default" ? own : undefined,
    }))
  },
})

const NOTIFICATIONS = stored({
  key: "notifications",
  section: "Session",
  label: "Notifications",
  options: [
    { value: "all", label: "All" },
    { value: "waiting", label: "Only when waiting" },
    { value: "off", label: "Off" },
  ],
})

function sessionSetting<K extends keyof SessionSettings>(
  key: K,
  label: string,
  options: SettingOption<SessionSettings[K]>[],
): SettingDefinition {
  return {
    key,
    section: "Other sessions",
    label,
    options,
    value: () => settings[key],
    set(value) {
      const option = options.find((candidate) => candidate.value === value)
      if (option) setSessionSettings({ [key]: option.value })
    },
    reset: () => setSessionSettings({ [key]: DEFAULT_SESSION_SETTINGS[key] }),
  }
}

const PEER_MESSAGES = sessionSetting("peerMessages", "Incoming messages", [
  { value: "run", label: "Run right away" },
  { value: "ask", label: "Ask first" },
])

const PEER_VISIBLE = sessionSetting("peerVisible", "Show them this session", [
  { value: "yes", label: "Yes" },
  { value: "no", label: "No" },
])

const SUBAGENTS: SettingDefinition = {
  key: "maxSubagents",
  section: "Session",
  label: "Subagents at once",
  options: Array.from({ length: MAX_SUBAGENTS }, (_, index) => ({
    value: String(index + 1),
    label: String(index + 1),
  })),
  value: () => String(settings.maxSubagents),
  set(value) {
    const count = Number(value)
    if (Number.isInteger(count) && count >= 1 && count <= MAX_SUBAGENTS) setSetting("maxSubagents", count)
  },
  reset: () => resetSetting("maxSubagents"),
}

const REWIND_DAYS = [1, 3, 7, 14, 30, 90]

const REWIND: SettingDefinition = {
  key: "rewindDays",
  section: "Session",
  label: "Keep rewind backups",
  // One set in the file by hand is among them.
  get options() {
    return [...new Set([...REWIND_DAYS, settings.rewindDays])]
      .toSorted((a, b) => a - b)
      .map((days) => ({
        value: String(days),
        label: days === 1 ? "1 day" : `${days} days`,
        note: "Copies of your files for /rewind, in every project.",
      }))
  },
  value: () => String(settings.rewindDays),
  set(value) {
    if (REWIND.options.some((option) => option.value === value)) setSetting("rewindDays", Number(value))
  },
  reset: () => resetSetting("rewindDays"),
}

const LIMIT_WAIT = stored<"limitWait">({
  key: "limitWait",
  section: "Session",
  label: "When a limit runs out",
  options: [
    { value: "off", label: "Stop" },
    {
      value: "on",
      label: "Continue after reset",
      note: "When the limit resets, YellowCode picks up where it stopped.",
    },
  ],
})

const NEXT_SESSION = "Applies from the next session."

const OWN_MCP = stored<"ownMcpServers">({
  key: "ownMcpServers",
  section: "Session",
  label: "Providers' own MCP servers",
  options: [
    { value: "on", label: "On", note: `Also uses the servers in each provider's own config.\n${NEXT_SESSION}` },
    {
      value: "off",
      label: "Off",
      note: `Uses only shared servers, plus tools from YellowCode and your mods.\n${NEXT_SESSION}`,
    },
  ],
})

const PLUGINS = stored<"providerPlugins">({
  key: "providerPlugins",
  section: "Session",
  label: "Providers' plugins",
  options: [
    { value: "on", label: "On", note: `Each provider loads its own plugins.\n${NEXT_SESSION}` },
    { value: "off", label: "Off", note: `Your own skills, hooks and MCP servers still work.\n${NEXT_SESSION}` },
  ],
})

const MEMORY = stored<"memory">({
  key: "memory",
  section: "Session",
  label: "Memory",
  options: [
    {
      value: "on",
      label: "On",
      note: `One memory for this project, shared by every provider;\ntheir own stay off. ${NEXT_SESSION}`,
    },
    { value: "provider", label: "Provider's own", note: `Each provider keeps its own memory.\n${NEXT_SESSION}` },
    { value: "off", label: "Off", note: `No memory, neither YellowCode's nor a provider's.\n${NEXT_SESSION}` },
  ],
})

const UPDATES: SettingDefinition = {
  key: "updates",
  section: "Updates",
  label: "Channel",
  options: [
    { value: "stable", label: "Stable" },
    {
      value: "beta",
      label: "Beta",
      note: installMethod() === "brew" ? "Homebrew has stable only; use install.sh or npm for beta" : undefined,
    },
  ],
  value: () => settings.updates ?? defaultChannel(),
  set(value) {
    if (value !== "stable" && value !== "beta") return
    const before = UPDATES.value()
    setSetting("updates", value)
    if (value !== before) channelChanged()
  },
  reset() {
    const before = UPDATES.value()
    resetSetting("updates")
    if (UPDATES.value() !== before) channelChanged()
  },
}

// YellowCode's own settings, with what it keeps for the agent among them. A row that does nothing for this provider is
// left out; its saved value stays for the others.
export const settingsFor = ({ id, name, caps, makesTitles }: SettingsAgent, modes: ModeRow[]): SettingDefinition[] =>
  [
    THEME,
    SIDEBAR,
    caps.thinking && THINKING,
    FINISHED_TURNS,
    MOTION,
    // For every provider: /usage shows the limits of the others too.
    USAGE_TEXT,
    // An agent that titles its own sessions leaves a choice only where YellowCode can title them too.
    (caps.titles === "none" || makesTitles) && sessionTitle(name),
    modes.length > 1 && defaultMode(id, modes),
    EDITOR,
    NOTIFICATIONS,
    caps.limits && caps.limitWait !== false && LIMIT_WAIT,
    caps.subagents && SUBAGENTS,
    caps.ownMcpOff && OWN_MCP,
    caps.pluginsOff && PLUGINS,
    // The memory reaches an agent through such tools or through an MCP server.
    (caps.clientTools !== "none" || caps.mcpServers !== "none") && MEMORY,
    REWIND,
    PEER_MESSAGES,
    PEER_VISIBLE,
    UPDATES,
  ].filter((row) => row !== false)

export const LONG = 3

export const opensList = (setting: SettingDefinition) => setting.options.length > LONG

export function currentOption(setting: SettingDefinition): SettingOption | undefined {
  const saved = setting.value()
  const found = setting.options.find((option) => option.value === saved)
  if (found || setting.key !== "theme") return found ?? setting.options[0]
  return { value: saved, label: `${saved} (not found)` }
}

export function step(setting: SettingDefinition, by: 1 | -1) {
  const count = setting.options.length
  const index = Math.max(
    0,
    setting.options.findIndex((option) => option.value === setting.value()),
  )
  const next = setting.options[(index + by + count) % count]
  if (next) setting.set(next.value)
}

export const optionSections = (setting: SettingDefinition, title = setting.label): DialogSection[] => [
  {
    title,
    rows: [
      ...setting.options.map((option) => ({
        id: option.value,
        label: option.label,
        value: option.value === setting.value() ? "current" : undefined,
        note: option.note,
        tag: option.tag,
      })),
      ...(setting.key === "theme" ? brokenThemes() : []),
    ],
  },
]

// Theme files that did not load, with why; they cannot be picked.
const brokenThemes = (): DialogItem[] =>
  themeEntries().flatMap((entry) =>
    entry.problem === null
      ? []
      : [
          {
            id: `broken-${entry.id}`,
            spans: [{ text: `  ${entry.name} · ${entry.problem}`, fg: theme.warning }],
            search: entry.name,
          },
        ],
  )

export const preview = (id: string) => {
  if (id !== themeId()) setTheme(id)
}
