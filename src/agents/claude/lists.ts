import type { ModeId } from "../../agent/ids.ts"
import type { CommandRow, EffortRow, Knob, ModelRow, ModeRow } from "../../agent/lists.ts"
import { rowsOf } from "../../json.ts"
import { modelInfo, type ModelInfo, slashCommand, type SlashCommand } from "./wire/messages.ts"

export type EffortLevel = "low" | "medium" | "high" | "xhigh" | "max"

export const EFFORT_LEVELS: EffortLevel[] = ["low", "medium", "high", "xhigh", "max"]

// claude's /effort auto hands the level back to claude; its control requests take only the levels.
const effortRows = (levels: EffortLevel[]): EffortRow[] => [
  ...levels.map((id) => ({ id, label: id })),
  { id: "auto", label: "auto", note: "Claude Code picks the level", message: "/effort auto" },
]

export const CLAUDE_EFFORTS = effortRows(EFFORT_LEVELS)

function effortsOf({ supportsEffort, supportedEffortLevels: own }: ModelInfo): EffortRow[] {
  if (!supportsEffort) return []
  return own ? effortRows(EFFORT_LEVELS.filter((level) => own.includes(level))) : CLAUDE_EFFORTS
}

// In the order Shift+Tab walks the cycling ones: auto, accept edits, plan. "default" is "manual" to the user.
export const CLAUDE_MODES: ModeRow[] = [
  { id: "auto", label: "auto", description: "", kind: "auto", cycle: true, available: true, group: null },
  { id: "default", label: "manual", description: "", kind: "default", cycle: false, available: true, group: null },
  {
    id: "acceptEdits",
    label: "accept edits",
    description: "",
    kind: "edits",
    cycle: true,
    available: true,
    group: null,
  },
  { id: "plan", label: "plan", description: "", kind: "plan", cycle: true, available: true, group: null },
  {
    id: "bypassPermissions",
    label: "bypass permissions",
    description: "Every tool runs without asking.",
    kind: "bypass",
    cycle: false,
    available: true,
    group: null,
  },
  {
    id: "dontAsk",
    label: "don't ask",
    description: "Tools not pre-approved are denied without asking.",
    kind: "other",
    refuses: true,
    cycle: false,
    available: true,
    group: null,
  },
]

// One of claude's modes, which YellowCode can start it in.
export const isClaudeMode = (id: ModeId | null): boolean => CLAUDE_MODES.some((mode) => mode.id === id)

// Claude Code's commands YellowCode does not offer: broken over stream-json, internal, or covered by its own views.
// Its /agents gives way to YellowCode's own (withOwnCommands).
export const BLOCKED_COMMANDS = [
  "debug",
  "doctor",
  "heapdump",
  "fast",
  "workflow-launch-exec",
  "auto-mode-setup",
  "recap",
  "list-agents",
]

// Bare, these open their row in /settings; with a value they go to claude as typed.
const SETTING_COMMANDS: Record<string, string> = {
  config: "outputStyle",
  "output-style": "outputStyle",
  autocompact: "autoCompactWindow",
}

export const settingOf = (name: string): string | null => SETTING_COMMANDS[name] ?? null

const KNOB_COMMANDS: Record<string, Knob> = { model: "model", effort: "effort" }

export const knobOf = (name: string): Knob | null => KNOB_COMMANDS[name] ?? null

// The / list leaves out help, internal commands (__x) and the ones YellowCode does not offer.
export const toCommandRows = (commands: SlashCommand[]): CommandRow[] =>
  commands
    .filter(({ name }) => !BLOCKED_COMMANDS.includes(name) && name !== "help" && !name.startsWith("__"))
    .map(({ name, description, argumentHint, aliases, builtin }) => ({
      name,
      description,
      argumentHint,
      aliases: aliases ?? [],
      builtin: builtin ?? false,
      setting: settingOf(name),
      knob: knobOf(name),
    }))

export const commandsOf = (rows: unknown[]): CommandRow[] => toCommandRows(rowsOf(slashCommand, rows).rows)

export const toModelRows = (models: ModelInfo[]): ModelRow[] =>
  models.map((model) => ({
    ref: { provider: null, id: model.value },
    label: model.value,
    note: model.description ?? "",
    resolves: model.resolvedModel ?? null,
    efforts: effortsOf(model),
    images: true,
    window: null,
  }))

export const modelsOf = (rows: unknown[]): ModelRow[] => toModelRows(rowsOf(modelInfo, rows).rows)
