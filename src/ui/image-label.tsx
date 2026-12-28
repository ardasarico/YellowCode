import { basename } from "node:path"
import { NativeImage, RGBA } from "@opentui/core"
import { Resvg } from "@resvg/resvg-js"
import {
  type Accessor,
  createEffect,
  createMemo,
  createSignal,
  Index,
  on,
  onCleanup,
  type Setter,
  Show,
} from "solid-js"
import { statOf } from "../files.ts"
import { shrunkCopy } from "../input/image-file.ts"
import { isVideoPath, videoMentions } from "../input/video.ts"
import { isMeshPath } from "../three-d/load.ts"
import { log } from "../log/log.ts"
import type { ChatImage, Item } from "../session/types.ts"
import { theme } from "../theme/theme.ts"
import { decodeGif, isGif } from "./gif.ts"
import { remember } from "./markdown/cache.ts"
import { animated } from "./ticker.ts"
import { localImageProblem, markdownImages, readLocalImage } from "./markdown/images.ts"

const CLEAR = RGBA.fromValues(0, 0, 0, 0)

const MAX_CACHED = 64 * 1024 * 1024
const MAX_FILES = 1000
// The long side of the copy shown for a picture too large to decode.
const SHOWN_SIDE = 4096

type Size = { width: number; height: number }
// null when the file is not there; `size` is null when the bytes do not decode (`broken`), or not yet.
export type ImageFile = { bytes: Uint8Array; size: Size | null; broken: boolean } | null

// `size` is undefined until the bytes are first decoded.
type Entry = {
  key: string
  bytes: Uint8Array
  size?: Size | null
  shrinking: Accessor<boolean>
  setShrinking: Setter<boolean>
}

// A decoded photo takes tens of MB, so only the bytes are kept here, and pixels only while shown (`createDecoded`).
const files = new Map<string, Entry>()
let cached = 0
const found = new Map<string, boolean>()
// When a file was last not there; it is read again after RETRY_MS, as the agent may write it later.
const missing = new Map<string, number>()
export const RETRY_MS = 5000

function read(image: ChatImage): Uint8Array | null {
  try {
    const file = !image.data && image.path ? readLocalImage(image.path) : null
    if (image.data) return Uint8Array.fromBase64(image.data)
    if (!file) return null
    if (!image.path?.toLowerCase().endsWith(".svg")) return file
    // Loading the system fonts takes most of a second, so only an SVG with text pays for it.
    const svg = file.toString("utf8")
    const font = { loadSystemFonts: /<text[\s>]/.test(svg) }
    const drawing = new Resvg(svg, { font })
    const { width, height } = drawing
    if (Math.max(width, height) <= SHOWN_SIDE) return drawing.render().asPng()
    // Its size is whatever the file says, and all of its pixels would be held in memory.
    const mode = width >= height ? "width" : "height"
    return new Resvg(svg, { font, fitTo: { mode, value: SHOWN_SIDE } }).render().asPng()
  } catch {
    return null
  }
}

const keyOf = (image: ChatImage) => image.data ?? image.path ?? ""

// Agents write new pictures under a name they used before, so a path alone does not say which picture it is.
function versionOf(image: ChatImage): string {
  if (image.data || !image.path) return keyOf(image)
  if (image.version && files.has(image.version)) return image.version
  return videoFile(image.path)?.key ?? image.path
}

// Past the limits the least recently used files go.
function entryOf(image: ChatImage): Entry | null {
  const key = versionOf(image)
  let entry = files.get(key)
  if (entry === undefined) {
    if (Date.now() - (missing.get(key) ?? -Infinity) < RETRY_MS) return null
    const bytes = read(image)
    if (!bytes) {
      // Only a file can turn up later; bytes that do not decode stay that way.
      missing.set(key, image.data ? Infinity : Date.now())
      return null
    }
    missing.delete(key)
    const [shrinking, setShrinking] = createSignal(false)
    entry = { key, bytes, shrinking, setShrinking }
    cached += bytes.length
  }
  files.delete(key)
  files.set(key, entry)
  for (const [oldest, old] of files) {
    if (oldest === key || (cached <= MAX_CACHED && files.size <= MAX_FILES)) break
    files.delete(oldest)
    cached -= old.bytes.length
  }
  return entry
}

// A valid header can hide broken pixels, which would only fail when a frame draws them. Reading the last pixel
// decodes them all without copying them out.
export function decodeImage(bytes: Uint8Array): NativeImage | null {
  let image: NativeImage | undefined
  try {
    image = NativeImage.decode(bytes)
    image.extract({ left: image.width - 1, top: image.height - 1, width: 1, height: 1 }).dispose()
    return image
  } catch {
    image?.dispose()
    return null
  }
}

// Notes what decoding gave. A local picture the decoder refuses (over ~25 MP) is shrunk in the background and then
// shows like any other, with its own size.
function settle(image: ChatImage, entry: Entry, decoded: NativeImage | null): void {
  entry.size = decoded && { width: decoded.width, height: decoded.height }
  const path = image.data ? null : image.path
  if (decoded || !path || path.toLowerCase().endsWith(".svg")) return
  entry.size = undefined
  entry.setShrinking(true)
  const shrunk = shrunkCopy(path, SHOWN_SIDE).catch((error: unknown) => {
    log.warn("image could not be shrunk", String(error))
    return null
  })
  void shrunk.then((copy) => {
    const pixels = copy && decodeImage(copy.bytes)
    if (copy && pixels) {
      if (files.get(entry.key) === entry) cached += copy.bytes.length - entry.bytes.length
      entry.bytes = copy.bytes
      entry.size = { width: copy.width, height: copy.height }
    } else entry.size = null
    pixels?.dispose()
    entry.setShrinking(false)
  })
}

// The image as its file is now, which it goes on showing after the file is written again.
export const atVersion = (image: ChatImage): ChatImage =>
  image.data ? image : { ...image, version: entryOf(image)?.key }

// The versions the chat shows, by label id, so the large view opens the same picture.
const shownVersions = new Map<string, string>()
export const shownVersion = (id: string): string | undefined => shownVersions.get(id)
export function keepVersion(id: string, version: string): void {
  shownVersions.set(id, version)
  onCleanup(() => shownVersions.delete(id))
}

export function loadImage(image: ChatImage): ImageFile {
  const entry = entryOf(image)
  if (!entry) return null
  if (entry.size === undefined && !entry.shrinking()) {
    const decoded = decodeImage(entry.bytes)
    settle(image, entry, decoded)
    decoded?.dispose()
  }
  const shrinking = entry.shrinking()
  return {
    bytes: entry.bytes,
    size: shrinking ? null : (entry.size ?? null),
    broken: !shrinking && entry.size === null,
  }
}

// The chat shows a video's first frame, and it plays from its file in the large view.
export const isVideo = (image: ChatImage): image is ChatImage & { path: string } =>
  !image.data && image.path !== null && isVideoPath(image.path)

// The chat shows a picture of a 3D model, which turns in the large view.
export const isMesh = (image: ChatImage): image is ChatImage & { path: string } =>
  !image.data && image.path !== null && isMeshPath(image.path)

// Null when the file is not there. `key` changes when the file is written again.
export function videoFile(path: string): { bytes: number; key: string } | null {
  const stat = statOf(path)
  return stat?.isFile() ? { bytes: stat.size, key: `${path}:${stat.mtimeMs}:${stat.size}` } : null
}

export const videoSize = (path: string): number | null => videoFile(path)?.bytes ?? null

export const sizeText = (bytes: number) =>
  bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`

export const videosOf = (text: string): ChatImage[] =>
  videoMentions(text).map(({ path }) => ({ name: basename(path), mediaType: "", data: null, path }))

// Whether the image is there to select or open; remembered, as the keyboard selection asks on every key.
export function hasImage(image: ChatImage): boolean {
  if (isVideo(image) || isMesh(image)) return videoSize(image.path) !== null
  const key = keyOf(image)
  if (found.get(key) === false) found.delete(key)
  return remember(found, 5000, key, () => entryOf(image) !== null)
}

// The image's pixels while the caller is mounted, freed with it. Given `playing`, an animated GIF plays while it says
// so, and stays on its frame otherwise.
export function createDecoded(
  image: () => ChatImage | null | undefined,
  playing?: () => boolean,
): () => NativeImage | undefined {
  const still = createMemo(() => {
    const shown = image()
    const entry = shown ? entryOf(shown) : null
    if (!shown || !entry || entry.shrinking() || entry.size === null) return undefined
    const decoded = decodeImage(entry.bytes)
    if (entry.size === undefined || !decoded) settle(shown, entry, decoded)
    if (!decoded) return undefined
    onCleanup(() => decoded.dispose())
    return { decoded, bytes: entry.bytes }
  })
  const frames = createMemo(() => {
    const shown = still()
    const gif = playing && animated() && shown && isGif(shown.bytes) ? decodeGif(shown.bytes) : null
    if (!gif) return null
    const images = gif.frames.map((frame) => ({
      image: NativeImage.fromRgba(frame.pixels, gif.width, gif.height),
      delay: frame.delay,
    }))
    onCleanup(() => {
      for (const frame of images) frame.image.dispose()
    })
    return images
  })
  const [index, setIndex] = createSignal(0)
  createEffect(
    on(frames, (list) => {
      setIndex(0)
      if (!list) return
      let timer: Timer
      const step = () => {
        if (playing?.()) setIndex((at) => (at + 1) % list.length)
        timer = setTimeout(step, list[index()]?.delay ?? 100)
      }
      timer = setTimeout(step, list[0]?.delay ?? 100)
      onCleanup(() => clearTimeout(timer))
    }),
  )
  return () => frames()?.[index()]?.image ?? still()?.decoded
}

export const labelId = (itemId: string, index: number) => `${itemId}/image/${index}`

export function labelTarget(id: string): { itemId: string; index: number } | null {
  const match = /^(.+)\/image\/(\d+)$/.exec(id)
  return match ? { itemId: match[1] ?? "", index: Number(match[2]) } : null
}

export function itemImages(item: Item | undefined, cwd: string): ChatImage[] {
  if (item?.kind === "user") return [...item.images, ...videosOf(item.text)]
  if (item?.kind === "tool") return item.images
  if (item?.kind === "text") return markdownImages(item.markdown, cwd)
  return []
}

export function ImageLabel(props: {
  id?: string
  image: ChatImage
  prefix: string
  selected: boolean
  onOpen?: () => void
  // Why it does not show, where the caller knows.
  unplayable?: boolean
}) {
  const [tries, setTries] = createSignal(0)
  const file = createMemo(
    () => {
      tries()
      if (!isVideo(props.image) && !isMesh(props.image)) return loadImage(props.image)
      const bytes = videoSize(props.image.path)
      return bytes === null ? null : { size: null, video: sizeText(bytes) }
    },
    undefined,
    { equals: false },
  )
  createEffect(() => {
    if (file() || props.image.data || !props.image.path) return
    const timer = setTimeout(() => setTries((count) => count + 1), RETRY_MS)
    onCleanup(() => clearTimeout(timer))
  })
  const problem = () =>
    (props.image.path && !props.image.data ? localImageProblem(props.image.path) : null) ?? "unreadable"
  const mark = () => (isVideo(props.image) && !props.unplayable ? "▶" : isMesh(props.image) ? "◆" : "▣")
  const size = () => {
    const shown = file()
    if (shown && "video" in shown) return ` · ${shown.video}${props.unplayable ? " · can't be played here" : ""}`
    if (shown?.broken) return " · unreadable"
    const known = shown?.size
    return known ? ` · ${known.width}×${known.height}` : ""
  }
  return (
    <box
      id={props.id}
      backgroundColor={(props.selected ? theme.selection : null) ?? CLEAR}
      onMouseDown={(event) => {
        if (!props.onOpen || !file()) return
        event.preventDefault()
        props.onOpen()
      }}
    >
      <Show
        when={file()}
        fallback={
          <text wrapMode="none" fg={theme.muted}>
            <span style={{ fg: theme.frame }}>{props.prefix}</span>
            {`${mark()} ${props.image.name} · ${problem()}`}
          </text>
        }
      >
        <text wrapMode="none">
          <span style={{ fg: theme.frame }}>{props.prefix}</span>
          <span style={{ fg: theme.accent }}>{mark()}</span>
          <span style={{ fg: theme.text }}>{` ${props.image.name}`}</span>
          <span style={{ fg: theme.muted }}>{size()}</span>
          <Show when={props.selected && props.onOpen}>
            <span style={{ fg: theme.accent }}>{isVideo(props.image) ? "   ↵ play" : "   ↵ open"}</span>
          </Show>
        </text>
      </Show>
    </box>
  )
}

// One label line per image. `offset` numbers them after the message's earlier images.
export function ImageLabels(props: {
  itemId?: string
  images: ChatImage[]
  offset?: number
  prefix?: (index: number) => string
  selection?: string | null
  onOpen?: (id: string) => void
}) {
  return (
    <Index each={props.images}>
      {(image, index) => {
        const id = () => (props.itemId === undefined ? undefined : labelId(props.itemId, (props.offset ?? 0) + index))
        const open = () => {
          const value = id()
          if (value) props.onOpen?.(value)
        }
        return (
          <ImageLabel
            id={id()}
            image={image()}
            prefix={props.prefix?.(index) ?? ""}
            selected={id() !== undefined && props.selection === id()}
            onOpen={props.onOpen && id() ? open : undefined}
          />
        )
      }}
    </Index>
  )
}
