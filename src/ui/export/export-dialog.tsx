import { createSignal, untrack } from "solid-js"
import { theme } from "../../theme/theme.ts"
import { Dialog } from "../dialog/dialog.tsx"
import { editText, usePastedLine } from "../dialog/typing.ts"

const ACTIONS = [
  { id: "copy", label: "Copy to clipboard", value: "as Markdown" },
  { id: "file", label: "Save to file", value: "in this project" },
]

// Copy the conversation, or name the file it goes to.
export function ExportDialog(props: {
  fileName: string
  exists: (name: string) => boolean
  onCopy: () => void
  onSave: (name: string) => void
  onClose: () => void
}) {
  const [naming, setNaming] = createSignal(false)
  // Back from the file name, Save stays selected.
  const [cameBack, setCameBack] = createSignal(false)
  const [name, setName] = createSignal(untrack(() => props.fileName))
  // The existing file a second Enter replaces.
  const [warned, setWarned] = createSignal<string | null>(null)
  const rename = (next: string) => {
    setWarned(null)
    setName(next)
  }
  usePastedLine((line) => {
    if (naming()) rename(name() + line)
  })
  return (
    <Dialog
      title={naming() ? "Export conversation › Save to file" : "Export conversation"}
      sections={
        naming()
          ? [{ title: "File name", rows: [{ id: "save", label: `${name()}▏`, typing: true }] }]
          : [{ title: "", rows: ACTIONS }]
      }
      pinned={
        warned()
          ? [{ id: "exists", spans: [{ text: `${warned()} exists · enter replaces it`, fg: theme.warning }] }]
          : []
      }
      search={false}
      footer={
        naming()
          ? [
              { key: "enter", action: warned() ? "replace" : "save" },
              { key: "esc", action: "back" },
            ]
          : [
              { key: "↑↓", action: "select" },
              { key: "enter", action: "choose", needsRow: true },
              { key: "esc", action: "close" },
            ]
      }
      view={naming() ? "file" : "actions"}
      initialSelected={naming() ? "save" : cameBack() ? "file" : "copy"}
      onEnter={(row) => {
        if (naming()) {
          const chosen = name().trim()
          if (!chosen) return
          if (warned() !== chosen && props.exists(chosen)) setWarned(chosen)
          else props.onSave(chosen)
        } else if (row.id === "copy") props.onCopy()
        else setNaming(true)
      }}
      onKey={(key) => {
        if (!naming()) return false
        const text = editText(name(), key)
        if (text !== null) rename(text)
        return text !== null
      }}
      onEscape={() => {
        if (!naming()) return props.onClose()
        setCameBack(true)
        setWarned(null)
        setNaming(false)
      }}
    />
  )
}
