import type { NativeImage, Renderable } from "@opentui/core"
import { createEffect, createSignal, onCleanup, Show, untrack } from "solid-js"
import type { ChatImage } from "../session/types.ts"
import { type Loaded, loadMesh, triangles } from "../three-d/load.ts"
import { theme } from "../theme/theme.ts"
import { ImageLabel, RETRY_MS, videoFile } from "./image-label.tsx"
import { area, blank, type Cell, cellOf, sameCell, shownRect, trackImage } from "./images.ts"
import { decodeTexture, FRONT, meshPaint, meshPicture } from "./mesh-picture.ts"

const ASPECT = 16 / 10
const FALLBACK_CELL: Cell = { width: 8, height: 16 }

// A 3D model as a picture of it. It is read and drawn once it first comes on screen.
export function InlineMesh(props: {
  id?: string
  image: ChatImage & { path: string }
  width: number
  rows: number
  selected: boolean
  onOpen?: () => void
}) {
  const [file, setFile] = createSignal(
    untrack(() => videoFile(props.image.path)),
    { equals: (a, b) => a?.key === b?.key },
  )
  const [seen, setSeen] = createSignal(false)
  const [cell, setCell] = createSignal<Cell | null>(null, { equals: sameCell })
  const [found, setFound] = createSignal<Loaded | null>(null)
  const [picture, setPicture] = createSignal<NativeImage>()

  // The agent may write the file later, or again.
  createEffect(() => {
    const path = props.image.path
    const look = () => setFile(videoFile(path))
    look()
    const timer = setInterval(look, RETRY_MS)
    onCleanup(() => clearInterval(timer))
  })
  createEffect(() => {
    const now = file()
    const path = props.image.path
    if (!now || !seen()) return
    // After the frame that is being drawn, as a large model takes a moment.
    const timer = setTimeout(() => setFound(loadMesh(path, now.key, decodeTexture)), 0)
    onCleanup(() => clearTimeout(timer))
  })

  const size = () => {
    const shape = cell() ?? FALLBACK_CELL
    const aspect = ASPECT * (shape.height / shape.width)
    const rows = Math.min(props.width / aspect, props.rows)
    return { width: Math.max(1, Math.round(aspect * rows)), height: Math.max(1, Math.round(rows)) }
  }
  createEffect(() => {
    const mesh = found()?.mesh
    if (!mesh) return
    const shape = cell() ?? FALLBACK_CELL
    const width = Math.round(size().width * shape.width)
    const height = Math.round(size().height * shape.height)
    const drawn = meshPicture(mesh, FRONT, meshPaint(theme.canvas), width, height)
    setPicture(drawn)
    onCleanup(() => drawn.dispose())
  })
  const label = () => {
    const mesh = found()?.mesh
    return mesh ? ` · ${triangles(mesh).toLocaleString("en-US")} triangles` : ""
  }

  return (
    <Show
      when={file() && !found()?.problem}
      fallback={
        <ImageLabel id={props.id} image={props.image} prefix="" selected={props.selected} onOpen={props.onOpen} />
      }
    >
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
        // This also runs for a box scrolled out of the chat.
        renderBefore={function (this: Renderable) {
          setCell(cellOf(this))
          if (seen() || area(shownRect(this)) === 0) return
          queueMicrotask(() => setSeen(true))
        }}
      >
        <Show when={!blank() && picture()} fallback={<box width={size().width} height={size().height} />}>
          {(drawn) => (
            <image ref={trackImage} source={drawn()} fit="fill" width={size().width} height={size().height} />
          )}
        </Show>
        <text wrapMode="none" fg={theme.muted} bg={props.selected ? (theme.selection ?? undefined) : undefined}>
          <span style={{ fg: theme.accent }}>◆</span>
          {` ${props.image.name}${label()}`}
          <Show when={props.selected && props.onOpen}>
            <span style={{ fg: theme.accent }}>{"   ↵ turn it"}</span>
          </Show>
        </text>
      </box>
    </Show>
  )
}
