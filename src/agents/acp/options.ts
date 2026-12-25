// What an ACP session offers to choose: its models, and the permission mode that holds.
import type { ModeRow, ModelGroup, ModelRow } from "../../agent/lists.ts"
import type { ConfigOption, Models, Modes, Opened } from "./wire.ts"
import { numberAt } from "./wire.ts"

export type Options = { config: ConfigOption[]; models: Models | null; modes: Modes | null; approvesAll: boolean }

export const optionsOf = (opened: Opened): Options => ({
  config: opened.configOptions ?? [],
  models: opened.models ?? null,
  modes: opened.modes ?? null,
  approvesAll: false,
})

const optionAt = ({ config }: Options, id: string, category: string) =>
  config.find((option) => option.id === id) ?? config.find((option) => option.category === category)

const valueOf = (option: ConfigOption | undefined) =>
  typeof option?.currentValue === "string" ? option.currentValue : null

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
      efforts: [],
      images: true,
      window: numberAt(more, "_meta", "totalContextTokens"),
    })
  }
  return [{ provider: null, applies: "now", models: [...models.values()] }]
}

type Mode = Omit<ModeRow, "cycle" | "available" | "group">

const ALL: Mode = { id: "allow-all", label: "allow all", description: "Runs every tool without asking", kind: "bypass" }
const ASSISTED: Mode = {
  id: "assisted",
  label: "assisted",
  description: "A model lets through what it finds safe and asks about the rest",
  kind: "other",
}
const AUTOPILOT: Mode = { ...ALL, id: "autopilot", label: "autopilot", description: "Works on without asking" }
// The one YellowCode starts them in.
const ASKS: Mode = {
  id: "agent",
  label: "Agent",
  description: "Asks before it edits files or runs commands",
  kind: "auto",
}

// The one mode of the session, which is not switched here yet. What lets calls through without an ask wins, so the
// prompt never shows less than what holds.
export function modeOf(options: Options, held: Mode | undefined): ModeRow {
  const fixed = { cycle: false, available: true, group: null }
  if (held) return { ...held, ...fixed }
  const approval = valueOf(optionAt(options, "allow_all", "permissions"))
  const id = valueOf(optionAt(options, "mode", "mode")) ?? options.modes?.currentModeId ?? ""
  // Copilot's ids are addresses that end in the name.
  const name = id.slice(Math.max(id.lastIndexOf("#"), id.lastIndexOf("/")) + 1)
  if (options.approvesAll || approval === "on") return { ...ALL, ...fixed }
  if (name === "autopilot") return { ...AUTOPILOT, ...fixed }
  if (approval !== null && approval !== "off") return { ...(approval === "auto" ? ASSISTED : ALL), ...fixed }
  if (name === "plan")
    return { id: name, label: "Plan", description: "Plans and changes nothing", kind: "plan", ...fixed }
  if (name === "ask")
    return { id: name, label: "Ask", description: "Answers and changes nothing", kind: "readonly", ...fixed }
  if (["", "agent", "default"].includes(name)) return { ...ASKS, ...fixed }
  return { id: name, label: name, description: "", kind: "other", ...fixed }
}
