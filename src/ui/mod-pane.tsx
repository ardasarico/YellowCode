import { createComponent, createSignal, untrack } from "solid-js"
import { ModView } from "../mods/mod-view.tsx"
import type { ModPanePosition, ModPaneViewProps } from "../mods/api.ts"
import {
  focusedPane,
  modPanes,
  type RegisteredPane,
  setFocusedPane,
  setPaneKeys,
  setPanePaste,
} from "../mods/registry.ts"
import { theme } from "../theme/theme.ts"

export const shownPane = (position: ModPanePosition) =>
  modPanes().find((pane) => pane.visible() && pane.position() === position)

// Panes that are shown but get no room in this window; /mods says so.
const [crowded, setCrowded] = createSignal<ReadonlySet<string>>(new Set())
export { crowded, setCrowded }

// A mod's pane with its edge: a rule above a bottom pane, a bar left of a right one. Pressing the edge starts a resize.
export function ModPaneView(props: {
  pane: RegisteredPane
  // The whole pane, its edge included.
  width: number
  height: number
  onResizeStart: () => void
}) {
  const bottom = () => props.pane.position() === "bottom"
  const focused = () => focusedPane() === props.pane.key
  const edge = () => (focused() ? theme.accent : theme.frame)
  const viewProps: ModPaneViewProps = {
    get width() {
      return bottom() ? props.width : props.width - 1
    },
    get height() {
      return bottom() ? props.height - 1 : props.height
    },
    get focused() {
      return focused()
    },
    onKey: (handler) => setPaneKeys(props.pane.key, handler),
    onPaste: (handler) => setPanePaste(props.pane.key, handler),
  }
  const content = () => (
    <box
      width={viewProps.width}
      height={viewProps.height}
      overflow="hidden"
      onMouseDown={(event) => {
        event.stopPropagation()
        setFocusedPane(props.pane.key)
      }}
    >
      <ModView
        mod={props.pane.mod}
        view={() =>
          createComponent(
            untrack(() => props.pane.view),
            viewProps,
          )
        }
      />
    </box>
  )
  return (
    <box flexDirection={bottom() ? "column" : "row"} width={props.width} height={props.height} flexShrink={0}>
      <box
        width={bottom() ? props.width : 1}
        height={bottom() ? 1 : props.height}
        onMouseDown={(event) => {
          event.stopPropagation()
          props.onResizeStart()
        }}
      >
        <text fg={edge()} wrapMode="none">
          {bottom() ? "─".repeat(props.width) : "│\n".repeat(props.height).trimEnd()}
        </text>
      </box>
      {content()}
    </box>
  )
}
