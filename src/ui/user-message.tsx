import { overridable } from "../mods/overridable.tsx"
import type { BorderCharacters, TextRenderable } from "@opentui/core"
import { useRenderer } from "@opentui/solid"
import { createEffect, createMemo, createSignal, For, Index, mergeProps, onCleanup, onMount, Show } from "solid-js"
import type { SettingChange } from "../agent/settings.ts"
import type { Command } from "../input/commands.ts"
import { highlightRanges } from "../input/token.ts"
import type { UserMessage } from "../session/types.ts"
import { theme } from "../theme/theme.ts"
import { agentColor } from "./agent-color.ts"
import { openUrl } from "./dialog/open-file.ts"
import { FoldHint } from "./fold-hint.tsx"
import { printable } from "../text.ts"
import { labelId, videosOf } from "./image-label.tsx"
import { linkAt, webLinks } from "./links.ts"
import { withoutVideoPaths } from "../input/video.ts"
import { ImageTile, TILE_ROWS } from "./image-tile.tsx"
import { InlineImages } from "./inline-images.tsx"

const COLLAPSED_ROWS = 8
// A first guess, until the row knows its own.
const VIDEO_WIDTH = 40
const BAR = "▌"
export const barChars: BorderCharacters = {
  topLeft: BAR,
  topRight: " ",
  bottomLeft: BAR,
  bottomRight: " ",
  horizontal: " ",
  vertical: BAR,
  topT: " ",
  bottomT: " ",
  leftT: BAR,
  rightT: " ",
  cross: " ",
}

type Part = { text: string; kind: "plain" | "image" | "token" | "link" }

function messageParts(text: string, commands: Command[]): Part[] {
  const images = [...text.matchAll(/\[(?:Image|Video) \d+\]/g)].map((match) => ({
    start: match.index,
    end: match.index + match[0].length,
    kind: "image" as const,
  }))
  const links = webLinks(text).map(({ start, end }) => ({ start, end, kind: "link" as const }))
  const tokens = highlightRanges(text, commands)
    .filter((token) => ![...images, ...links].some((mark) => token.start < mark.end && mark.start < token.end))
    .map(({ start, end }) => ({ start, end, kind: "token" as const }))
  const parts: Part[] = []
  let at = 0
  for (const mark of [...images, ...links, ...tokens].toSorted((a, b) => a.start - b.start)) {
    if (mark.start > at) parts.push({ text: text.slice(at, mark.start), kind: "plain" })
    parts.push({ text: text.slice(mark.start, mark.end), kind: mark.kind })
    at = mark.end
  }
  if (at < text.length) parts.push({ text: text.slice(at), kind: "plain" })
  return parts
}

function partColor(kind: Part["kind"]) {
  return kind === "plain" ? theme.text : theme.accent
}

function MessageText(props: { text: string; commands: Command[] }) {
  return (
    <For each={messageParts(props.text, props.commands)}>
      {(part) =>
        part.kind === "link" ? (
          <a href={part.text} style={{ fg: theme.accent, underline: true }}>
            {part.text}
          </a>
        ) : (
          <span style={{ fg: partColor(part.kind) }}>{part.text}</span>
        )
      }
    </For>
  )
}

export type UserMessageRowProps = {
  item: UserMessage
  commands: Command[]
  // A message that only changes a setting shows as a ⚙ row.
  settingChange?: (text: string) => SettingChange | null
  // Shown after "queued".
  hint?: string | null
  selected: boolean
  expanded: boolean
  selection?: string | null
  onOverflow: (id: string, overflowing: boolean) => void
  onToggle: (id: string) => void
  onOpenImage?: (id: string) => void
}

function UserMessageRowBase(props: UserMessageRowProps) {
  const renderer = useRenderer()
  let text: TextRenderable | undefined
  let pressed: { x: number; y: number } | null = null
  const [rows, setRows] = createSignal(0)
  const update = () => setRows(text?.virtualLineCount ?? 0)
  const overflowing = () => rows() > COLLAPSED_ROWS
  const collapsed = () => overflowing() && !props.expanded

  onMount(() => {
    text?.on("line-info-change", update)
    update()
  })
  onCleanup(() => text?.off("line-info-change", update))
  createEffect(() => props.onOverflow(props.item.id, overflowing()))

  const videos = createMemo(() => {
    const sent = videosOf(props.item.text)
    return sent.length > 0 ? [sent] : []
  })
  const queued = () => (props.item.queue ? `  ${[props.item.queue, props.hint].filter(Boolean).join(" · ")}` : "")
  const change = () => (props.item.images.length === 0 ? (props.settingChange?.(props.item.text.trim()) ?? null) : null)

  return (
    <Show
      when={!change()}
      fallback={
        <box
          id={props.item.id}
          backgroundColor={(props.selected ? theme.selection : null) ?? undefined}
          paddingLeft={2}
        >
          <text fg={theme.muted} wrapMode="none">
            {`⚙ ${change()?.label} → ${change()?.value}${queued()}`}
          </text>
        </box>
      }
    >
      <box
        id={props.item.id}
        flexDirection="column"
        backgroundColor={(props.selected ? theme.selection : theme.band) ?? undefined}
        border={["left"]}
        borderColor={props.item.from ? agentColor(props.item.from.agent) : theme.accent}
        customBorderChars={barChars}
        paddingLeft={1}
      >
        <Show when={props.item.from}>
          {(from) => (
            <text fg={agentColor(from().agent)} wrapMode="none">
              {`← ${[from().title || from().id, from().agent, from().broadcast ? "broadcast" : ""].filter(Boolean).join(" · ")}`}
            </text>
          )}
        </Show>
        <Show when={props.item.images.length > 0}>
          <box flexDirection="row" flexWrap="wrap" gap={1}>
            <Index each={props.item.images}>
              {(image, index) => {
                const id = labelId(props.item.id, index)
                return (
                  <Show when={image().data}>
                    {(data) => (
                      <ImageTile
                        id={id}
                        image={{ data: data() }}
                        caption={`Image ${index + 1}`}
                        selected={props.selection === id}
                        onOpen={props.onOpenImage && (() => props.onOpenImage?.(id))}
                      />
                    )}
                  </Show>
                )
              }}
            </Index>
          </box>
        </Show>
        <InlineImages
          itemId={props.item.id}
          lines={videos()}
          offset={props.item.images.length}
          width={VIDEO_WIDTH}
          rows={TILE_ROWS}
          selection={props.selection}
          onOpen={props.onOpenImage}
        />
        <text
          ref={(element) => (text = element)}
          fg={theme.text}
          wrapMode="word"
          height={collapsed() ? COLLAPSED_ROWS : "auto"}
          onMouseDown={(event) => {
            pressed = { x: event.x, y: event.y }
          }}
          // A link opens on release where it was pressed, as one in a reply does.
          onMouseUp={function (event) {
            const start = pressed
            pressed = null
            if (start?.x !== event.x || start.y !== event.y) return
            const url = linkAt(this, event.x, event.y, renderer.widthMethod)
            if (url === null) return
            event.preventDefault()
            void openUrl(url)
          }}
        >
          <Show when={props.item.to}>{(to) => <span style={{ fg: theme.accent }}>{`@${to().name} `}</span>}</Show>
          <Show
            when={/^\/goal\s+(\S[\s\S]*)$/.exec(props.item.text)?.[1]}
            fallback={<MessageText text={printable(withoutVideoPaths(props.item.text))} commands={props.commands} />}
          >
            {(condition) => (
              <>
                <span style={{ fg: theme.accent }}>{"◎ Goal: "}</span>
                <MessageText text={printable(condition())} commands={[]} />
              </>
            )}
          </Show>
          <span style={{ fg: theme.muted }}>{queued()}</span>
        </text>
        <Show when={props.item.delivery}>
          {(delivery) => (
            <text fg={theme.muted} wrapMode="none">
              {delivery() === "resumed" ? `→ ${props.item.to?.name} resumed` : `→ sent to ${props.item.to?.name}`}
            </text>
          )}
        </Show>
        <Show when={overflowing()}>
          <text
            fg={theme.muted}
            onMouseDown={(event) => {
              event.preventDefault()
              props.onToggle(props.item.id)
            }}
          >
            <FoldHint open={!collapsed()} selected={props.selected} hidden={rows() - COLLAPSED_ROWS} />
          </text>
        </Show>
      </box>
    </Show>
  )
}

export const UserMessageRow = overridable("user-message", UserMessageRowBase, {
  read: (props) => ({
    get text() {
      return props.item.text
    },
    get to() {
      return props.item.to?.name ?? null
    },
    get selected() {
      return props.selected
    },
    get expanded() {
      return props.expanded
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
