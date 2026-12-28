import type { ImageRenderable, NativeImage } from "@opentui/core"
import { createEffect, createMemo, createSignal, Index, Match, Show, Switch } from "solid-js"
import type { ChatImage } from "../session/types.ts"
import { theme } from "../theme/theme.ts"
import {
  atVersion,
  createDecoded,
  ImageLabel,
  isMesh,
  isVideo,
  keepVersion,
  labelId,
  loadImage,
} from "./image-label.tsx"
import { blank, type Cell, cellOf, covered, createShown, sameCell, trackImage } from "./images.ts"
import { InlineMesh } from "./inline-mesh.tsx"
import { InlineVideo } from "./inline-video.tsx"

const MAX_ROWS = 16
const GAP = 2
const MIN_SLOT = 20

function InlineImage(props: { id?: string; image: ChatImage; width: number; selected: boolean; onOpen?: () => void }) {
  // A GIF plays while it is drawn: rows scrolled out of the chat are not.
  let drawnAt = 0
  const versioned = createMemo(() => atVersion(props.image))
  createEffect(() => {
    const { version } = versioned()
    if (props.id !== undefined && version !== undefined) keepVersion(props.id, version)
  })
  const pixels = createDecoded(versioned, () => !covered() && Date.now() - drawnAt < 1000)
  const [element, setElement] = createSignal<ImageRenderable>()
  const [cell, setCell] = createSignal<Cell | null>(null, { equals: sameCell })
  const size = () => {
    const decoded = pixels()
    const shape = cell()
    const ratio = shape ? shape.height / shape.width : 2
    const fitted = decoded && element()?.getFittedSize(props.width, MAX_ROWS, ratio, decoded.width, decoded.height)
    return fitted ?? { width: props.width, height: MAX_ROWS }
  }
  const shown = createShown(
    pixels,
    cell,
    () => size().width,
    () => size().height,
  )
  // A picture too large to decode shows a smaller copy, captioned with its own size.
  const caption = (decoded: NativeImage) => {
    const { width, height } = loadImage(versioned())?.size ?? decoded
    return `${props.image.name} · ${width}×${height}`
  }
  return (
    <Show
      when={pixels()}
      fallback={
        <ImageLabel id={props.id} image={props.image} prefix="" selected={props.selected} onOpen={props.onOpen} />
      }
    >
      {(decoded) => (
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
          <Show when={!blank()} fallback={<box width={size().width} height={size().height} />}>
            <image
              ref={(image) => {
                setElement(image)
                trackImage(image)
              }}
              renderBefore={function () {
                drawnAt = Date.now()
                setCell(cellOf(this))
              }}
              source={shown()}
              fit="fit"
              width={size().width}
              height={size().height}
            />
          </Show>
          <text wrapMode="none" fg={theme.muted} bg={props.selected ? (theme.selection ?? undefined) : undefined}>
            {caption(decoded())}
            <Show when={props.selected && props.onOpen}>
              <span style={{ fg: theme.accent }}>{"   ↵ enlarge"}</span>
            </Show>
          </text>
        </box>
      )}
    </Show>
  )
}

// Images written on one line share it (wrapping when the slots get too narrow); separate lines stack.
export function InlineImages(props: {
  itemId?: string
  lines: ChatImage[][]
  offset: number
  width: number
  // The most rows a video or a 3D model takes.
  rows?: number
  selection?: string | null
  onOpen?: (id: string) => void
}) {
  return (
    <Index each={props.lines}>
      {(line, index) => {
        const start = () => props.offset + props.lines.slice(0, index).reduce((sum, earlier) => sum + earlier.length, 0)
        // The given width is a first guess; the chat's scrollbar can take a column from it.
        const [room, setRoom] = createSignal(0)
        const width = () => room() || props.width
        const perRow = () => Math.max(1, Math.min(line().length, Math.floor((width() + GAP) / (MIN_SLOT + GAP))))
        const slot = () => Math.floor((width() - GAP * (perRow() - 1)) / perRow())
        return (
          <box
            flexDirection="row"
            flexWrap="wrap"
            columnGap={GAP}
            rowGap={1}
            onSizeChange={function () {
              setRoom(this.width)
            }}
          >
            <Index each={line()}>
              {(image, n) => {
                const id = () => (props.itemId === undefined ? undefined : labelId(props.itemId, start() + n))
                const open = () => {
                  const value = id()
                  if (value) props.onOpen?.(value)
                }
                const shared = () => ({
                  id: id(),
                  width: slot(),
                  selected: id() !== undefined && props.selection === id(),
                  onOpen: props.onOpen && id() ? open : undefined,
                })
                const video = () => {
                  const shown = image()
                  return isVideo(shown) ? shown : null
                }
                const mesh = () => {
                  const shown = image()
                  return isMesh(shown) ? shown : null
                }
                return (
                  <Switch fallback={<InlineImage image={image()} {...shared()} />}>
                    <Match when={video()}>
                      {(shown) => <InlineVideo image={shown()} rows={props.rows ?? MAX_ROWS} {...shared()} />}
                    </Match>
                    <Match when={mesh()}>
                      {(shown) => <InlineMesh image={shown()} rows={props.rows ?? MAX_ROWS} {...shared()} />}
                    </Match>
                  </Switch>
                )
              }}
            </Index>
          </box>
        )
      }}
    </Index>
  )
}
