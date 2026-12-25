import type { Command } from "../../input/commands.ts"
import { findCommand } from "../../input/commands.ts"
import { type KeyAction, keyHint } from "../../keys/keymap.ts"
import { theme } from "../../theme/theme.ts"
import { Dialog } from "../dialog/dialog.tsx"
import type { DialogItem, DialogText } from "../dialog/list.ts"

const WIDTH = 72

const DOCS = "https://github.com/ardasarico/YellowCode/blob/main/docs/usage.md"
const KEY_COLUMN = 12

const COMMANDS: [name: string, what: string][] = [
  ["model", "Another model, of any provider you added"],
  ["resume", "Go on with an earlier session"],
  ["diff", "What a turn, the session or git changed"],
  ["usage", "What is left of your limits"],
  ["settings", "Settings, and keys of your own"],
]

// An action without a key has no line.
const keyLine = (key: string | null, what: string): DialogText[] =>
  key === null
    ? []
    : [
        {
          id: `key:${what}`,
          spans: [
            { text: key.padEnd(KEY_COLUMN), fg: theme.text, bold: true },
            { text: what, fg: theme.panelMuted },
          ],
        },
      ]
const actionLine = (id: KeyAction, what: string) => keyLine(keyHint(id), what)

// The keys no other screen names, and the way to the rest.
export function HelpDialog(props: {
  commands: Command[]
  // Whether the session can go back to an earlier prompt.
  rewinds: boolean
  onRun: (command: string) => void
  onOpen: (url: string) => void
  onClose: () => void
}) {
  const keys = (): DialogItem[] => [
    ...actionLine("palette", "Search everything you can do and open"),
    ...actionLine("focus", "To the chat and back, to open or fold what is there"),
    ...actionLine("search", "Search in the chat"),
    ...(props.rewinds ? keyLine("esc esc", "Go back to an earlier prompt, with the files") : []),
    ...keyLine("↑", "Edit a waiting message, else your earlier ones"),
    ...keyLine("/  @  !", "A command, a file or model, a shell command"),
  ]
  const commands = (): DialogItem[] =>
    COMMANDS.filter(([name]) => findCommand(props.commands, name) !== null).map(([name, what]) => ({
      id: name,
      label: `/${name}`,
      detail: what,
      valueColor: theme.panelMuted,
    }))
  return (
    <Dialog
      title="Help"
      width={WIDTH}
      sections={[
        { title: "Keys", rows: keys() },
        { title: "Commands", rows: commands() },
        { title: "", rows: [{ id: DOCS, label: "Read more", detail: "All keys and commands, on GitHub" }] },
      ]}
      search={false}
      footer={[
        { key: "enter", action: "open" },
        { key: "esc", action: "close" },
      ]}
      view="help"
      onEnter={(row) => (row.id === DOCS ? props.onOpen(DOCS) : props.onRun(row.id))}
      onKey={() => false}
      onEscape={props.onClose}
    />
  )
}
