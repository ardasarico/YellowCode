// What an ACP session offers to choose: its models, their effort levels, and its modes.
import type { EffortId, ModeId } from "../../agent/ids.ts"
import type { EffortRow, ModeRow, ModelGroup, ModelRow } from "../../agent/lists.ts"
import type { Launch, Profile } from "./profile.ts"
import type { ConfigOption, Models, Modes, Opened } from "./wire.ts"
import { numberAt } from "./wire.ts"

export type Options = { config: ConfigOption[]; models: Models | null; modes: Modes | null; approvesAll: boolean }

type ModeNames = NonNullable<Profile["modeNames"]>

// The mode option with our names in place of the agent's own ids.
export const withModeNames = (config: ConfigOption[], names: ModeNames = {}): ConfigOption[] =>
  config.map((option) => {
    const now = option.currentValue
    return option.id === MODE
      ? {
          ...option,
          currentValue: typeof now === "string" ? (names[now] ?? now) : now,
          options: option.options?.map((one) => ({ ...one, value: names[one.value] ?? one.value })),
        }
      : option
  })

export const optionsOf = (opened: Opened, names: ModeNames = {}): Options => ({
  config: withModeNames(opened.configOptions ?? [], names),
  models: opened.models ?? null,
  modes: opened.modes
    ? {
        ...opened.modes,
        currentModeId: names[opened.modes.currentModeId ?? ""] ?? opened.modes.currentModeId,
        availableModes: opened.modes.availableModes?.map((one) => ({ ...one, id: names[one.id] ?? one.id })),
      }
    : null,
  approvesAll: false,
})

const optionAt = ({ config }: Options, id: string, category: string) =>
  config.find((option) => option.id === id) ?? config.find((option) => option.category === category)

const valueOf = (option: ConfigOption | undefined) =>
  typeof option?.currentValue === "string" ? option.currentValue : null

const MODE = "mode"
export const MODEL = "model"
export const modelOf = (options: Options): string | null =>
  valueOf(optionAt(options, MODEL, "model")) ?? options.models?.currentModelId ?? null

// Copilot lists one model twice.
export function modelGroups(options: Options): ModelGroup[] {
  const known = options.models?.availableModels ?? []
  const listed = (optionAt(options, MODEL, "model")?.options ?? []).map(({ value, name, description }) => ({
    id: value,
    name: name ?? value,
    note: description ?? "",
  }))
  const rows = listed.length > 0 ? listed : known.map((row) => ({ id: row.modelId, name: row.name, note: "" }))
  const models = new Map<string, ModelRow>()
  for (const { id, name, note } of rows) {
    if (models.has(id)) continue
    const more = known.find((row) => row.modelId === id)
    models.set(id, {
      ref: { provider: null, id },
      label: name ?? id,
      note: note || (more?.description ?? ""),
      resolves: null,
      efforts: id === modelOf(options) ? efforts(options) : [],
      images: true,
      window: numberAt(more, "_meta", "totalContextTokens"),
    })
  }
  return [{ provider: null, applies: "now", models: [...models.values()] }]
}

type Mode = Omit<ModeRow, "available" | "group">

const row = (mode: Mode): ModeRow => ({ ...mode, available: true, group: null })

export const AGENT = "agent"
export const ASSISTED = "assisted"
export const ALL = "allow-all"

// The mode they start in. It asks, so it counts as one that does; it is the usual one, so the prompt has no word for it.
const ASKS: Mode = {
  id: AGENT,
  label: "Agent",
  description: "Asks before it edits files or runs commands",
  kind: "default",
  cycle: true,
  quiet: true,
}
// How much is let through without an ask is an option of its own in Copilot, beside its modes, and a mode in fx.
const APPROVALS: Record<string, Mode> = {
  auto: {
    id: ASSISTED,
    label: "assisted",
    description: "A model lets through what it finds safe and asks about the rest",
    kind: "other",
    cycle: false,
  },
  on: { id: ALL, label: "allow all", description: "Runs every tool without asking", kind: "bypass", cycle: false },
}
const KNOWN: Record<string, Mode> = {
  // As a mode of its own the first is one to step to; the other is only picked by name.
  ...Object.fromEntries(Object.values(APPROVALS).map((mode) => [mode.id, { ...mode, cycle: mode.id === ASSISTED }])),
  agent: ASKS,
  default: ASKS,
  plan: { id: "plan", label: "Plan", description: "Plans and changes nothing", kind: "plan", cycle: true },
  ask: { id: "ask", label: "Ask", description: "Answers and changes nothing", kind: "readonly", cycle: true },
  autopilot: {
    id: "autopilot",
    label: "autopilot",
    description: "Works on by itself and asks nothing",
    kind: "bypass",
    cycle: false,
  },
}
const APPROVAL = "allow_all"
const modeOption = (options: Options) => optionAt(options, MODE, "mode")
const approvalOption = (options: Options) => optionAt(options, APPROVAL, "permissions")

// Copilot's ids are addresses that end in the name.
const nameOf = (id: string) => id.slice(Math.max(id.lastIndexOf("#"), id.lastIndexOf("/")) + 1)

const listedModes = (options: Options): { id: string; name: string }[] => {
  const listed =
    modeOption(options)?.options?.map(({ value, name }) => ({ id: value, name })) ??
    options.modes?.availableModes?.map(({ id, name }) => ({ id, name })) ??
    []
  return listed.map(({ id, name }) => ({ id, name: name ?? nameOf(id) }))
}

const modeNamed = (id: string, label: string): Mode =>
  KNOWN[nameOf(id)] ?? { id: nameOf(id), label, description: "", kind: "other", cycle: false }

// What a session can start in, before one says it.
export const startModes = ({ modes }: Pick<Profile, "modes">): ModeRow[] =>
  modes.flatMap((name) => (KNOWN[name] ? [row(KNOWN[name])] : []))

// `held`: a setting of the user's that takes the place of asking.
export function modeRows(options: Options, held: Launch["mode"]): ModeRow[] {
  const asks = held ? { ...held, cycle: true } : ASKS
  const listed = listedModes(options).map(({ id, name }) => modeNamed(id, name))
  const modes = (listed.length > 0 ? listed : [ASKS]).map((mode) => (mode === ASKS ? asks : mode))
  const approvals = (approvalOption(options)?.options ?? []).flatMap(({ value }) => APPROVALS[value] ?? [])
  const now = [...modes, ...approvals]
  const all = APPROVALS["on"]
  // Grok can be told by a command of its own to ask no more, which is no mode it lists.
  if (options.approvesAll && all && !now.includes(all)) now.push(all)
  return now.map(row)
}

// The mode that holds. What lets calls through without an ask wins, so the prompt never shows less than that.
export function modeOf(options: Options, held: Launch["mode"]): ModeId {
  const approval = valueOf(approvalOption(options))
  const id = valueOf(modeOption(options)) ?? options.modes?.currentModeId ?? ""
  const mode = id === "" ? ASKS : modeNamed(id, id)
  if (mode.kind === "bypass") return mode.id
  if (options.approvesAll) return ALL
  if (approval !== null && approval !== "off") return APPROVALS[approval]?.id ?? ALL
  return mode === ASKS ? (held?.id ?? AGENT) : mode.id
}

export type Step = { method: string; params: Record<string, unknown>; leaves: Partial<Options> }

const changed = (options: Options, id: string, value: string): Pick<Options, "config"> => ({
  config: options.config.map((one) => (one.id === id ? { ...one, currentValue: value } : one)),
})

// The requests that switch to the mode, one after the other; null for one the session does not have.
export function modeSteps(options: Options, held: Launch["mode"], mode: ModeId): Step[] | null {
  if (!modeRows(options, held).some(({ id }) => id === mode)) return null
  const approval = approvalOption(options)
  const wanted = Object.entries(APPROVALS).find(([, one]) => one.id === mode)?.[0]
  if (wanted !== undefined && !approval) return modeOf(options, held) === mode ? [] : null
  const steps: Step[] = []
  let now = options
  const value = wanted ?? "off"
  if (approval && valueOf(approval) !== value) {
    const leaves = changed(now, approval.id, value)
    steps.push({ method: "session/set_config_option", params: { configId: approval.id, value }, leaves })
    now = { ...now, ...leaves }
  }
  // Letting calls through is about building, so it leaves a mode that only plans.
  const name = wanted !== undefined || mode === held?.id ? AGENT : mode
  const target = listedModes(now).find(({ id }) => modeNamed(id, "").id === name)?.id
  const current = valueOf(modeOption(now)) ?? now.modes?.currentModeId
  if (target !== undefined && target !== current)
    steps.push({
      method: "session/set_mode",
      params: { modeId: target },
      leaves: { ...changed(now, MODE, target), modes: { ...now.modes, currentModeId: target } },
    })
  return steps
}

const EFFORT = "reasoning_effort"
const effortOption = (options: Options) => optionAt(options, EFFORT, "thought_level")
export const effortId = (options: Options): string => effortOption(options)?.id ?? EFFORT
export const effortOf = (options: Options): EffortId | null => valueOf(effortOption(options))

const ORDER = ["none", "minimal", "low", "medium", "high", "xhigh", "max"]
// The levels of the model in use, lowest first; the others' are told only once they are in use.
export const efforts = (options: Options): EffortRow[] =>
  (effortOption(options)?.options ?? [])
    .map(({ value, name }) => ({ id: value, label: name ?? value }))
    .toSorted((a, b) => ORDER.indexOf(a.id) - ORDER.indexOf(b.id))
