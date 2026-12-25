import { Show } from "solid-js"
import { theme } from "../../theme/theme.ts"
import { SearchMark } from "../figures.tsx"
import { cutStart } from "../format.ts"
import { cut } from "../../text.ts"
import { drawsMarks } from "../images.ts"
import { fill, PAD_X } from "./list-view.tsx"

// The mark and the space after it.
const lead = () => (drawsMarks() ? 3 : 2)

// The two rows of a magnifier and the query over an underline, which take the accent while the field has the focus.
// A long query shows its end. A terminal without images gets "/" for the magnifier.
export function SearchField(props: { query: string; placeholder: string; focused: boolean; width: number }) {
  const color = () => (props.focused ? theme.accent : theme.frame)
  const room = () => Math.max(0, props.width - lead() - 1)
  const placeholder = () => cut(props.placeholder, props.width - lead())

  return (
    <box flexDirection="column" paddingLeft={PAD_X}>
      <box height={1} flexDirection="row">
        <Show
          when={drawsMarks()}
          fallback={
            <text fg={color()} wrapMode="none" flexShrink={0}>
              /
            </text>
          }
        >
          <SearchMark color={color()} background={fill()} />
        </Show>
        <text wrapMode="none" marginLeft={1}>
          <Show
            when={props.query}
            fallback={
              <Show when={props.focused} fallback={<span style={{ fg: theme.panelFaint }}>{placeholder()}</span>}>
                <span style={{ fg: fill(), bg: theme.text }}>{placeholder().slice(0, 1)}</span>
                <span style={{ fg: theme.panelFaint }}>{placeholder().slice(1)}</span>
              </Show>
            }
          >
            <span style={{ fg: theme.text }}>{cutStart(props.query, room())}</span>
            <Show when={props.focused}>
              <span style={{ bg: theme.text }}> </span>
            </Show>
          </Show>
        </text>
      </box>
      <box height={1}>
        <text fg={color()} wrapMode="none">
          {"─".repeat(Math.max(0, props.width))}
        </text>
      </box>
    </box>
  )
}
