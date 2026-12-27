import { createResource, createSignal, onCleanup } from "solid-js"
import { settings } from "../../settings/settings.ts"
import { addTheme, fetchThemeList, type ListedTheme } from "../../theme/list.ts"
import { reloadThemes, theme, themeEntries } from "../../theme/theme.ts"
import { Dialog } from "../dialog/dialog.tsx"
import type { DialogSection } from "../dialog/list.ts"
import { seeThrough } from "../images.ts"
import { optionSections, preview, THEME } from "./options.ts"

const ADD = "add-"

export function ThemeDialog(props: { onClose: () => void }) {
  // A theme file added since the last look shows up.
  reloadThemes()
  // The themes on the list the user does not have yet; none while the list loads or cannot be read.
  const [listed] = createResource(async () => {
    const list = await fetchThemeList()
    return list.ok ? list.value : []
  })
  const [problem, setProblem] = createSignal<{ id: string; text: string }>()
  const available = (): ListedTheme[] => {
    const have = new Set(themeEntries().map((entry) => entry.id))
    return (listed() ?? []).filter((entry) => !have.has(entry.id))
  }
  const sections = (): DialogSection[] => {
    const rows = available().map((entry) => ({
      id: ADD + entry.id,
      label: entry.name,
      note: problem()?.id === entry.id ? problem()?.text : `by ${entry.author} · Enter adds it`,
      labelColor: problem()?.id === entry.id ? theme.warning : undefined,
    }))
    return [...optionSections(THEME), ...(rows.length > 0 ? [{ title: "Available", rows }] : [])]
  }
  onCleanup(seeThrough())
  let closed = false
  let adding = false
  onCleanup(() => {
    closed = true
    preview(settings.theme)
  })
  const add = async (id: string) => {
    const entry = available().find((candidate) => candidate.id === id)
    if (!entry || adding) return
    adding = true
    const added = await addTheme(entry)
    adding = false
    if (closed) return
    if (!added.ok) {
      setProblem({ id, text: added.problem })
      return
    }
    reloadThemes()
    THEME.set(id)
    props.onClose()
  }
  return (
    <Dialog
      title="Theme"
      sections={sections()}
      footer={[
        { key: "↑↓", action: "select", needsRow: true },
        { key: "enter", action: "choose", needsRow: true },
        { key: "esc", action: "cancel" },
      ]}
      view="theme"
      initialSelected={settings.theme}
      onSelect={(row) => preview(row.id.startsWith(ADD) ? settings.theme : row.id)}
      onEnter={(row) => {
        if (row.id.startsWith(ADD)) {
          void add(row.id.slice(ADD.length))
          return
        }
        THEME.set(row.id)
        props.onClose()
      }}
      onKey={() => false}
      onEscape={props.onClose}
      empty={(query) => `No themes match "${query}".`}
    />
  )
}
