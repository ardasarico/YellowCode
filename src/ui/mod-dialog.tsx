import { useKeyboard, useTerminalDimensions } from "@opentui/solid"
import { createComponent, createSignal, Match, Switch, untrack } from "solid-js"
import type {
  ModChooseOptions,
  ModConfirmOptions,
  ModDialogOptions,
  ModInputOptions,
  ModKeyEvent,
} from "../mods/api.ts"
import { modKeyEvent } from "../mods/key-event.ts"
import { ModView } from "../mods/mod-view.tsx"
import { guarded, type ModDialogRequest, must } from "../mods/registry.ts"
import { Dialog } from "./dialog/dialog.tsx"
import { InputRow } from "./dialog/list-view.tsx"
import { CHROME_ROWS, ConfirmPanel, Panel, WIDTH } from "./dialog/panel.tsx"
import { editText, usePastedLine } from "./dialog/typing.ts"

const WIDE_MARGIN = 6
// More items than this get a search row.
const SEARCH_FROM = 8
const NORMAL_HEIGHT = 24

type Close = (answer: unknown) => void

function Choose(props: { options: ModChooseOptions; mod: string; close: Close }) {
  return (
    <Dialog
      title={props.options.title}
      sections={[{ title: "", rows: props.options.items.map((item) => ({ ...item })) }]}
      footer={[
        { key: "↑↓", action: "select" },
        { key: "enter", action: "choose", needsRow: true },
        { key: "esc", action: "cancel" },
      ]}
      search={props.options.search ?? props.options.items.length > SEARCH_FROM}
      view={`mod-${props.mod}`}
      onEnter={(row) => props.close(row.id)}
      onKey={() => false}
      onEscape={() => props.close(null)}
    />
  )
}

function Confirm(props: { options: ModConfirmOptions; close: Close }) {
  useKeyboard((key) => {
    key.stopPropagation()
    key.preventDefault()
    if (key.name === "return") props.close(true)
    else if (key.name === "escape") props.close(null)
  })
  return <ConfirmPanel {...props.options} />
}

function Input(props: { options: ModInputOptions; close: Close }) {
  const [text, setText] = createSignal(untrack(() => props.options.initial ?? ""))
  useKeyboard((key) => {
    key.stopPropagation()
    key.preventDefault()
    if (key.name === "return") props.close(text())
    else if (key.name === "escape") props.close(null)
    else setText((value) => editText(value, key) ?? value)
  })
  usePastedLine((line) => setText((value) => value + line))
  return (
    <Panel
      width={WIDTH}
      height={CHROME_ROWS + 1}
      title={props.options.title}
      footer={[
        { key: "enter", action: "save" },
        { key: "esc", action: "cancel" },
      ]}
    >
      {(inner) => <InputRow text={text()} placeholder={props.options.placeholder ?? ""} width={inner()} />}
    </Panel>
  )
}

function Custom(props: { options: ModDialogOptions; mod: string; close: Close }) {
  const dimensions = useTerminalDimensions()
  const mod = untrack(() => props.mod)
  let handler: ((key: ModKeyEvent) => boolean | void) | null = null
  useKeyboard((key) => {
    key.stopPropagation()
    key.preventDefault()
    let kept = false
    if (handler) {
      const run = handler
      guarded(mod, () => {
        const result = run(modKeyEvent(key))
        kept = result === true
        return result
      })
    }
    if (key.name === "escape" && !kept) props.close(null)
  })
  const wide = () => props.options.wide === true
  return (
    <Panel
      width={wide() ? dimensions().width - WIDE_MARGIN : WIDTH}
      height={wide() ? dimensions().height - 2 : NORMAL_HEIGHT}
      title={props.options.title}
      footer={[...(props.options.hints ?? []), { key: "esc", action: "close" }]}
    >
      {(inner, rows) => (
        <ModView
          mod={mod}
          view={() =>
            createComponent(
              untrack(() => props.options.view),
              {
                get width() {
                  return inner()
                },
                get height() {
                  return rows()
                },
                onKey: (next) => {
                  must({ handler: next }, "handler", "function", "onKey")
                  handler = next
                  return () => {
                    if (handler === next) handler = null
                  }
                },
                close: () => props.close(null),
              },
            )
          }
        />
      )}
    </Panel>
  )
}

// The dialog a mod opened, drawn with the parts of the built-in ones. Options it cannot be drawn from are the mod's fault.
export const ModDialogView = (props: { request: ModDialogRequest }) => (
  <ModView mod={props.request.mod} view={() => <DialogOf request={props.request} />} />
)

function DialogOf(props: { request: ModDialogRequest }) {
  const close: Close = (answer) => props.request.close(answer)
  return (
    <Switch>
      <Match when={props.request.kind === "choose" && props.request}>
        {(request) => <Choose options={request().options} mod={request().mod} close={close} />}
      </Match>
      <Match when={props.request.kind === "confirm" && props.request}>
        {(request) => <Confirm options={request().options} close={close} />}
      </Match>
      <Match when={props.request.kind === "input" && props.request}>
        {(request) => <Input options={request().options} close={close} />}
      </Match>
      <Match when={props.request.kind === "open" && props.request}>
        {(request) => <Custom options={request().options} mod={request().mod} close={close} />}
      </Match>
    </Switch>
  )
}
