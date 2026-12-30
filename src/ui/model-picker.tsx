import type { KeyEvent } from "@opentui/core"
import { createSignal, untrack } from "solid-js"
import type { AgentKindId } from "../agent/ids.ts"
import type { ModelRow } from "../agent/lists.ts"
import type { ModelChoice } from "../models/choices.ts"
import {
  isModelOf,
  type PickerGroup,
  type PickerLine,
  type PickerModel,
  type PickerSection,
  pickerSections,
} from "../models/picker.ts"
import { modelKey } from "../settings/settings-file.ts"
import { isFavorite, isHidden, toggleFavorite, toggleHidden } from "../settings/settings.ts"
import { theme } from "../theme/theme.ts"
import { Dialog } from "./dialog/dialog.tsx"
import { type DialogItem, type DialogSection, jumpStep } from "./dialog/list.ts"
import { typedChar } from "./dialog/typing.ts"
import { modelName } from "./format.ts"

export const pickerModel = (provider: AgentKindId, { id, ref, older }: ModelChoice, rows: ModelRow[]): PickerModel => {
  const row = rows.find((one) => one.ref.provider === ref.provider && one.ref.id === ref.id)
  return {
    provider,
    id,
    ref,
    // opencode's and pi's own providers go before the model's id.
    label: ref.provider === null ? modelName(id) : `${ref.provider}/${ref.id}`,
    note: row?.note,
    resolves: row?.resolves ?? null,
    ...(older && { older }),
  }
}

const keyOf = (model: PickerModel) => modelKey(model.provider, model.ref)
const favorite = (model: PickerModel) => isFavorite(model.provider, model.ref)
const hidden = (model: PickerModel) => isHidden(model.provider, model.ref)

// A row's id; the same model also listed under Favorites has an id of its own there.
function lineId(line: PickerLine, section: PickerSection): string {
  if (line.kind === "more") return `more ${line.provider}`
  if (line.kind === "loading") return `loading ${line.provider}`
  return section.favorites ? `favorite ${keyOf(line.model)}` : keyOf(line.model)
}

const letter = (key: KeyEvent, name: string) => !key.ctrl && !key.meta && !key.shift && key.name === name

// /model: every added provider's models. Enter hands the model to `onPick`, which decides what picking it does.
export function ModelPicker(props: {
  groups: PickerGroup[]
  current: { provider: AgentKindId; id: string } | null
  initialQuery?: string
  onPick: (model: PickerModel) => void
  onClose: () => void
}) {
  const [showHidden, setShowHidden] = createSignal(false)
  // f and h act on the row only once ↑↓ moved through the list; before that, letters go to the filter.
  const [browsing, setBrowsing] = createSignal(false)
  const [expanded, setExpanded] = createSignal<ReadonlySet<AgentKindId>>(new Set())
  const isCurrent = (model: PickerModel) => {
    const now = props.current
    return now !== null && isModelOf(model, now)
  }
  const currentModel = () => props.groups.flatMap((group) => group.models ?? []).find(isCurrent)
  // Where the selection goes when its row leaves the list: the row after a hidden one, the first of an expanded rest.
  const first = untrack(currentModel)
  const [fallback, setFallback] = createSignal(first ? keyOf(first) : undefined)
  const names = () => new Map(props.groups.map((group) => [group.provider, group.name]))

  const sections = (query: string) =>
    pickerSections(props.groups, {
      query,
      showHidden: showHidden(),
      expanded: expanded(),
      favorite,
      hidden,
      current: isCurrent,
    })

  const item = (line: PickerLine, section: PickerSection): DialogItem => {
    const id = lineId(line, section)
    if (line.kind === "loading") return { id, spans: [{ text: "Loading…", fg: theme.panelFaint }] }
    if (line.kind === "more") return { id, label: `… ${line.count} more`, labelColor: theme.panelMuted }
    const { model } = line
    return {
      id,
      label: model.label,
      note: model.note,
      tag: section.favorites ? names().get(model.provider) : undefined,
      value: isCurrent(model) ? "current" : undefined,
      marker: line.favorite ? { text: "★", fg: theme.accent } : undefined,
      labelColor: line.hidden ? theme.panelFaint : undefined,
    }
  }
  const dialogSections = (query: string): DialogSection[] =>
    sections(query).map((section) => ({
      title: section.title,
      rows: section.lines.map((line) => item(line, section)),
    }))
  const lineOf = (id: string, query: string) => {
    for (const section of sections(query))
      for (const line of section.lines) if (lineId(line, section) === id) return line
    return undefined
  }
  // The id of the row after `id`, for when `id` leaves the list.
  const after = (id: string, query: string) => {
    const ids = sections(query).flatMap((section) => section.lines.map((line) => lineId(line, section)))
    return ids[ids.indexOf(id) + 1] ?? ids[ids.indexOf(id) - 1]
  }

  return (
    <Dialog
      title="Model"
      sections={dialogSections("")}
      filter={(_, query) => dialogSections(query)}
      searchPlaceholder="type to filter"
      initialQuery={props.initialQuery}
      footer={(row, query) => {
        const line = row ? lineOf(row.id, query) : undefined
        const keys = [{ action: line?.kind === "more" ? "show all" : "pick", key: "enter", needsRow: true }]
        if (query)
          return line?.kind === "model"
            ? [...keys, { action: line.favorite ? "unfavorite" : "favorite", key: "ctrl+f", needsRow: true }]
            : keys
        if (line?.kind === "model" && browsing())
          keys.push(
            { action: line.favorite ? "unfavorite" : "favorite", key: "f", needsRow: true },
            { action: line.hidden ? "unhide" : "hide", key: "h", needsRow: true },
          )
        return [...keys, { action: showHidden() ? "leave out hidden" : "show hidden", key: "." }]
      }}
      view="model-picker"
      width={72}
      initialSelected={fallback()}
      onEnter={() => {}}
      onKey={(key, row, query) => {
        const line = row ? lineOf(row.id, query) : undefined
        if (key.name === "return") {
          if (line?.kind === "model") {
            props.onClose()
            props.onPick(line.model)
          } else if (line?.kind === "more") {
            setFallback(keyOf(line.next))
            setExpanded((now) => new Set([...now, line.provider]))
          }
          return true
        }
        if (key.name === "up" || key.name === "down" || jumpStep(key, 1) !== null) {
          setBrowsing(true)
          return false
        }
        // Works while letters go to the search, and keeps the row it is on.
        if (key.ctrl && key.name === "f") {
          if (line?.kind !== "model") return true
          setFallback(keyOf(line.model))
          toggleFavorite(line.model.provider, line.model.ref)
          return true
        }
        // With a search typed, these letters go to the search.
        if (query) return false
        if (key.sequence === "." && typedChar(key)) {
          setShowHidden((shown) => !shown)
          return true
        }
        const toggle = letter(key, "f") ? toggleFavorite : letter(key, "h") ? toggleHidden : null
        if (!toggle || !browsing() || line?.kind !== "model" || !row) {
          setBrowsing(false)
          return false
        }
        setFallback(after(row.id, query))
        toggle(line.model.provider, line.model.ref)
        return true
      }}
      onEscape={props.onClose}
      empty={(query) => (query ? `No models match "${query}".` : undefined)}
    />
  )
}
