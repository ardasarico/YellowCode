import { theme } from "../../theme/theme.ts"
import type { Losing } from "../../changes/put-back.ts"
import { Dialog } from "../dialog/dialog.tsx"
import type { DialogText } from "../dialog/list.ts"
import { plural } from "../format.ts"
import { cut } from "../../text.ts"
import { enterGuard } from "../rewind/parts.ts"

const WIDTH = 72
const TEXT = WIDTH - 8

// Asked before a file goes back, or comes back, over work that would be gone then. Cancel is selected.
export function PutBackQuestion(props: {
  name: string
  bringing: boolean
  losing: Losing
  agent: string
  onAnswer: (yes: boolean) => void
}) {
  const early = enterGuard()
  const line = (id: string, text: string): DialogText => ({ id, spans: [{ text: cut(text, TEXT), fg: theme.text }] })
  const rows = () => {
    const { edited, unsure, later } = props.losing
    return [
      ...(edited.length === 0
        ? []
        : props.bringing
          ? [
              line("since", "It changed since it was put back."),
              line("too", "Bringing it back takes those changes too."),
            ]
          : [line("edits", `It also has changes ${props.agent} did not make.`), line("too", "They are undone too.")]),
      ...(unsure.length > 0 && edited.length === 0
        ? [
            line("unsure", `It changed while ${props.agent} ran a command, a hook or an edit,`),
            line("maybe", `so some of it may not be ${props.agent}'s. That is undone too.`),
          ]
        : []),
      ...(later > 0 ? [line("later", `${plural(later, "later message")} changed it as well, which goes too.`)] : []),
      { id: "gap", spans: [] },
    ]
  }
  return (
    <Dialog
      title={cut(`${props.bringing ? "Bring back" : "Put back"} ${props.name}?`, TEXT - 5)}
      width={WIDTH}
      view="question"
      search={false}
      initialSelected="cancel"
      sections={[
        {
          title: "",
          rows: [
            ...rows(),
            { id: "cancel", label: "Cancel" },
            props.bringing
              ? { id: "yes", label: "Bring it back", value: "x puts it back again" }
              : { id: "yes", label: "Put it back", value: "x brings it back" },
          ],
        },
      ]}
      footer={[
        { key: "↑↓", action: "select" },
        { key: "enter", action: "run" },
        { key: "esc", action: "back" },
      ]}
      onEnter={(row) => props.onAnswer(row.id === "yes")}
      onKey={early}
      onEscape={() => props.onAnswer(false)}
    />
  )
}
