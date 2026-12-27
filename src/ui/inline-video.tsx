import type { Renderable } from "@opentui/core"
import { createEffect, createSignal, onCleanup, Show, untrack } from "solid-js"
import type { ChatImage } from "../session/types.ts"
import { theme } from "../theme/theme.ts"
import { formatPosition } from "./format.ts"
import { ImageLabel, RETRY_MS, sizeText, videoFile } from "./image-label.tsx"
import { area, type Cell, cellOf, covered, sameCell, shownRect } from "./images.ts"

type Shape = { width: number; height: number; duration: number }

// By the file as it was when it was opened, so one written again is read again. null when it does not play here.
const shapes = new Map<string, Shape | null>()
// Until a video is first opened it takes the room of the most common shape.
const GUESS = { width: 16, height: 9 }

// A video's first frame. An open video holds tens of MB, so it is open only while it is on screen.
export function InlineVideo(props: {
  id?: string
  image: ChatImage & { path: string }
  width: number
  rows: number
  selected: boolean
  onOpen?: () => void
}) {
  const read = () => videoFile(props.image.path)
  const [file, setFile] = createSignal(untrack(read), { equals: (a, b) => a?.key === b?.key })
  const [opened, setOpened] = createSignal(0)
  const shape = () => {
    opened()
    return shapes.get(file()?.key ?? "")
  }
  const learn = (key: string, found: Shape | null) => {
    shapes.set(key, found)
    setOpened((count) => count + 1)
  }
  const plays = () => (shape() === null ? null : file())
  const [onScreen, setOnScreen] = createSignal(false)
  const [cell, setCell] = createSignal<Cell | null>(null, { equals: sameCell })
  let element: Renderable | undefined

  const look = () => setFile(read())
  createEffect(look)
  createEffect(() => {
    if (plays()) return
    const timer = setInterval(look, RETRY_MS)
    onCleanup(() => clearInterval(timer))
  })
  createEffect(() => {
    if (!onScreen()) return
    look()
    const timer = setInterval(() => {
      const rect = element && !element.isDestroyed ? shownRect(element) : null
      if (!rect || area(rect) === 0) setOnScreen(false)
    }, 1000)
    onCleanup(() => clearInterval(timer))
  })

  const size = () => {
    const { width, height } = shape() ?? GUESS
    const known = cell()
    const aspect = (width / height) * (known ? known.height / known.width : 2)
    const rows = Math.min(props.width / aspect, props.rows)
    return { width: Math.max(1, Math.round(aspect * rows)), height: Math.max(1, Math.round(rows)) }
  }
  const details = () => {
    const known = shape()
    return ` · ${known ? `${formatPosition(known.duration)} · ` : ""}${sizeText(file()?.bytes ?? 0)}`
  }

  return (
    <Show
      when={plays()?.key}
      keyed
      fallback={
        <ImageLabel
          id={props.id}
          image={props.image}
          prefix=""
          selected={props.selected}
          onOpen={props.onOpen}
          unplayable={shape() === null}
        />
      }
    >
      {(key) => (
        <box
          id={props.id}
          flexDirection="column"
          flexShrink={0}
          maxWidth={props.width}
          onMouseDown={(event) => {
            if (!props.onOpen) return
            event.preventDefault()
            props.onOpen()
          }}
        >
          <box
            ref={(box) => (element = box)}
            width={size().width}
            height={size().height}
            backgroundColor={theme.tile ?? undefined}
            justifyContent="center"
            alignItems="center"
            // This also runs for a box scrolled out of the chat. Opening waits until the frame being drawn is done.
            renderBefore={function () {
              setCell(cellOf(this))
              if (onScreen() || area(shownRect(this)) === 0) return
              queueMicrotask(() => {
                if (!this.isDestroyed) setOnScreen(true)
              })
            }}
          >
            <Show when={onScreen() && !covered()} fallback={<text fg={theme.muted}>▶</text>}>
              <video
                audio={false}
                source={props.image.path}
                fit="fit"
                width={size().width}
                height={size().height}
                onReady={(found) => learn(key, found)}
                onError={() => learn(key, null)}
              />
            </Show>
          </box>
          <text wrapMode="none" fg={theme.muted} bg={props.selected ? (theme.selection ?? undefined) : undefined}>
            <span style={{ fg: theme.accent }}>▶</span>
            {` ${props.image.name}${details()}`}
            <Show when={props.selected && props.onOpen}>
              <span style={{ fg: theme.accent }}>{"   ↵ play"}</span>
            </Show>
          </text>
        </box>
      )}
    </Show>
  )
}
