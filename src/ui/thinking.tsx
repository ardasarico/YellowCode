import { overridable } from "../mods/overridable.tsx"
import { RGBA } from "@opentui/core"
import { mergeProps, Show } from "solid-js"
import type { Thinking } from "../session/types.ts"
import { theme } from "../theme/theme.ts"
import { useElapsedSeconds } from "./elapsed.ts"
import { PawMark } from "./figures.tsx"
import { FoldHint } from "./fold-hint.tsx"
import { formatDuration } from "./format.ts"

const CLEAR = RGBA.fromValues(0, 0, 0, 0)

const PURRS = [
  "purring",
  "kneading the code",
  "stalking the bug",
  "chasing the cursor",
  "batting at ideas",
  "sharpening claws",
  "chasing its tail",
  "napping on the keyboard",
  "knocking things off the desk",
  "sniffing around",
  "pouncing",
  "hunting for mice",
  "staring at the wall",
  "sitting in a box",
  "unravelling the yarn",
  "eyeing the red dot",
  "loafing",
  "plotting",
  "stretching",
  "making biscuits",
  "chirping at birds",
  "tail twitching",
  "pawing at the bug",
]

function ThinkingLine() {
  const seconds = useElapsedSeconds(() => true)
  const purr = PURRS[Math.floor(Math.random() * PURRS.length)]
  return (
    <box flexDirection="row">
      <PawMark />
      <text fg={theme.muted}>{` ${purr}… ${seconds()}s`}</text>
    </box>
  )
}

export const hasThinkingText = (item: Thinking) => !item.streaming && item.text.trim() !== ""

function ThinkingTrace(props: {
  item: Thinking
  selected: boolean
  expanded: boolean
  onToggle?: (id: string) => void
}) {
  const label = () =>
    props.item.durationMs === null ? "✻ thought" : `✻ thought for ${formatDuration(props.item.durationMs)}`
  return (
    <box flexDirection="column">
      <box
        id={props.item.id}
        alignSelf="flex-start"
        backgroundColor={(props.selected ? theme.selection : null) ?? CLEAR}
        onMouseDown={(event) => {
          if (!hasThinkingText(props.item)) return
          event.preventDefault()
          props.onToggle?.(props.item.id)
        }}
      >
        <text fg={theme.muted} wrapMode="none">
          {label()}
          <FoldHint open={props.expanded} selected={props.selected} verbs={["show", "hide"]} gap=" · " />
        </text>
      </box>
      <Show when={props.expanded && hasThinkingText(props.item)}>
        <box paddingLeft={2} marginTop={1}>
          <text fg={theme.muted} wrapMode="word">
            {props.item.text.trim()}
          </text>
        </box>
      </Show>
    </box>
  )
}

export type ThinkingRowProps = {
  item: Thinking
  selected?: boolean
  expanded?: boolean
  onToggle?: (id: string) => void
}

function ThinkingRowBase(props: ThinkingRowProps) {
  return (
    <Show when={!props.item.streaming} fallback={<ThinkingLine />}>
      <ThinkingTrace
        item={props.item}
        selected={props.selected ?? false}
        expanded={props.expanded ?? false}
        onToggle={props.onToggle}
      />
    </Show>
  )
}

export const ThinkingRow = overridable("thinking", ThinkingRowBase, {
  read: (props) => ({
    get text() {
      return props.item.text
    },
    get streaming() {
      return props.item.streaming
    },
    get durationMs() {
      return props.item.durationMs
    },
    get selected() {
      return props.selected ?? false
    },
    get expanded() {
      return props.expanded ?? false
    },
  }),
  change(props, changes) {
    const item = mergeProps(() => props.item, {
      get text() {
        return changes.text
      },
    })
    return mergeProps(props, { item })
  },
})
