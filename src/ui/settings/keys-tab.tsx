import { createMemo, createSignal, untrack } from "solid-js"
import { keyText, matches, showKey } from "../../keys/keys.ts"
import {
  changed,
  clashes,
  KEY_ACTIONS,
  type KeyAction,
  type KeyActionRow,
  bindingsOf,
  keysOf,
  setKeys,
} from "../../keys/keymap.ts"
import { unusable } from "../../keys/keys.ts"
import { modKeys } from "../../mods/registry.ts"
import { theme } from "../../theme/theme.ts"
import { type DialogRow, type DialogSection, dialogLines, jumpStep, moveSelection } from "../dialog/list.ts"
import { type FooterAction, ListView } from "../dialog/list-view.tsx"
import type { TabApi } from "../dialog/tabbed-dialog.tsx"
import type { SettingsTab } from "./settings-dialog.tsx"

const COLUMN = Math.max(...KEY_ACTIONS.map((action) => action.label.length)) + 3
const FOOTER: FooterAction[] = [
  { key: "↑↓", action: "select" },
  { key: "enter", action: "set" },
  { key: "del", action: "no key" },
  { key: "ctrl+r", action: "reset" },
  { key: "esc", action: "close" },
]
const CAPTURE_FOOTER: FooterAction[] = [
  { key: "a key", action: "set" },
  { key: "esc", action: "cancel" },
]

// What else the action's keys do: other actions, and the mods' shortcuts, which run first.
function taken(id: KeyAction): string[] {
  const own = bindingsOf(id)
  const mods = modKeys().filter((key) => own.some((binding) => matches(binding, key.binding)))
  return [...clashes(id).map((action) => action.label), ...mods.map((key) => `the mod ${key.mod}`)]
}

function row(action: KeyActionRow, capturing: boolean): DialogRow {
  const keys = keysOf(action.id)
  const also = taken(action.id)
  return {
    id: action.id,
    label: action.label,
    detail: capturing ? "press a key…" : keys.length > 0 ? keys.map(showKey).join("  ") : "–",
    valueColor: capturing ? theme.accent : also.length > 0 ? theme.warning : theme.text,
    value: changed(action.id) ? "changed" : undefined,
    note: also.length > 0 ? `Also: ${also.join(", ")}` : undefined,
  }
}

export function KeysTab(props: { api: TabApi<SettingsTab> }) {
  const [chosen, setChosen] = createSignal<string>()
  const [capturing, setCapturing] = createSignal(false)
  const sections = createMemo((): DialogSection[] =>
    ["Anywhere", "Prompt"].map((title) => ({
      title,
      rows: KEY_ACTIONS.filter((action) => action.section === title).map((action) =>
        row(action, capturing() && action.id === selected()?.id),
      ),
    })),
  )
  const ids: string[] = KEY_ACTIONS.map((action) => action.id)
  const selected = () => KEY_ACTIONS.find((action) => action.id === chosen()) ?? KEY_ACTIONS[0]
  const shownId = () => (props.api.focused() ? selected()?.id : undefined)

  untrack(() => props.api).bind({
    footer: () => (capturing() ? CAPTURE_FOOTER : FOOTER),
    keys: (key) => {
      const action = selected()
      if (!action) return false
      if (capturing()) {
        setCapturing(false)
        if (key.name === "escape") return true
        const text = keyText(key)
        const problem = unusable(text)
        if (problem === null) setKeys(action.id, [text])
        const also = problem === null ? taken(action.id) : []
        if (problem !== null) props.api.notify(problem)
        else if (also.length > 0) props.api.notify(`${showKey(text)} is also: ${also.join(", ")}`)
        return true
      }
      const jump = jumpStep(key, props.api.rows() - 2)
      if (jump !== null) setChosen(moveSelection(ids, action.id, jump))
      else if (key.name === "up") {
        if (ids.indexOf(action.id) <= 0) props.api.toStrip()
        else setChosen(moveSelection(ids, action.id, -1))
      } else if (key.name === "down") setChosen(moveSelection(ids, action.id, 1))
      else if (key.name === "return") setCapturing(true)
      else if (key.name === "delete" || key.name === "backspace") setKeys(action.id, [])
      else if (key.ctrl && key.name === "r") setKeys(action.id, null)
      else return key.name !== "escape"
      return true
    },
  })

  return (
    <box flexDirection="column">
      <ListView
        sections={sections()}
        lines={dialogLines(sections(), shownId())}
        selected={shownId()}
        view="keys"
        rows={props.api.rows()}
        width={props.api.width()}
        detailColumn={COLUMN}
        onPick={(id) => {
          props.api.toBody()
          setChosen(id)
        }}
        inset
      />
    </box>
  )
}
