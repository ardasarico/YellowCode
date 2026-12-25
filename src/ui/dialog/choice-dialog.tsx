import { Dialog } from "./dialog.tsx"

export type Choice = { id: string; label: string; note?: string }

// One value out of a short list, the current one marked: /effort.
export function ChoiceDialog(props: {
  title: string
  choices: Choice[]
  current: string | null
  onChoose: (id: string) => void
  onClose: () => void
}) {
  return (
    <Dialog
      title={props.title}
      sections={[
        {
          title: "",
          rows: props.choices.map((choice) => ({
            ...choice,
            value: choice.id === props.current ? "current" : undefined,
          })),
        },
      ]}
      footer={[
        { key: "↑↓", action: "select" },
        { key: "enter", action: "choose" },
        { key: "esc", action: "cancel" },
      ]}
      search={false}
      view={`choice-${props.title}`}
      initialSelected={props.current ?? undefined}
      onEnter={(row) => {
        props.onChoose(row.id)
        props.onClose()
      }}
      onKey={() => false}
      onEscape={props.onClose}
    />
  )
}
