import {
  CliRenderEvents,
  type CliRenderer,
  type ImageRenderable,
  NativeImage,
  type Renderable,
  resolveImageRenderProtocol,
  RGBA,
} from "@opentui/core"
import { createMemo, createSignal, onCleanup } from "solid-js"
import { theme } from "../theme/theme.ts"

const protocol = ({ capabilities, resolution }: CliRenderer) =>
  resolveImageRenderProtocol("auto", capabilities, resolution !== null)

// Where the terminal has no way to draw an image, OpenTUI fills its cells with blocks.
export const canDraw = (renderer: CliRenderer) => protocol(renderer) !== "blocks"

// A picture can still be made out in blocks; a mark of a cell or two cannot, so it is drawn as text then. The same goes
// for Sixel, where an image on the last row, such as the context ring, scrolls the screen.
const [drawsMarks, setDrawsMarks] = createSignal(false)
export { drawsMarks }
export function watchImages(renderer: CliRenderer): void {
  const read = () => setDrawsMarks(protocol(renderer) === "kitty")
  read()
  renderer.on(CliRenderEvents.CAPABILITIES, read)
}

// A dialog's layers wipe the images under them, so while one is open it draws the tracked images again, dimmed, above
// its scrim. Without a scrim (no known colors) an image gives way to an empty box of its size instead.
// Counted, since a confirm can open over a dialog that stays open.
const [layers, setLayers] = createSignal(0)
export const covered = () => layers() > 0
export function cover(): () => void {
  setLayers((count) => count + 1)
  return () => setLayers((count) => count - 1)
}
// Changed in place, since copying the list for every image made mounting thousands of them quadratic.
const [tracked, setTracked] = createSignal<ImageRenderable[]>([], { equals: false })
export { tracked }

export const blank = () => covered() && !theme.dim

export function trackImage(element: ImageRenderable): void {
  setTracked((list) => {
    list.push(element)
    return list
  })
  onCleanup(() =>
    setTracked((list) => {
      const index = list.indexOf(element)
      if (index >= 0) list.splice(index, 1)
      return list
    }),
  )
}

export type Cell = { width: number; height: number }

// One cell's size in pixels. The terminal reports it only after startup, and again after every resize.
export function cellOf(element: Renderable): Cell | null {
  const { resolution, terminalWidth, terminalHeight } = element.ctx
  if (!resolution?.width || !resolution.height || !terminalWidth || !terminalHeight) return null
  return { width: resolution.width / terminalWidth, height: resolution.height / terminalHeight }
}

export const sameCell = (a: Cell | null, b: Cell | null) => a?.width === b?.width && a?.height === b?.height

export type Rect = { x: number; y: number; width: number; height: number }

export function intersect(a: Rect, b: Rect): Rect {
  const x = Math.max(a.x, b.x)
  const y = Math.max(a.y, b.y)
  const width = Math.max(0, Math.min(a.x + a.width, b.x + b.width) - x)
  const height = Math.max(0, Math.min(a.y + a.height, b.y + b.height) - y)
  return { x, y, width, height }
}

export const area = (rect: Rect) => rect.width * rect.height

// An element's box as far as it is on screen: every ancestor that clips its children clips it too.
export function shownRect(element: Renderable): Rect {
  let rect: Rect = { x: element.screenX, y: element.screenY, width: element.width, height: element.height }
  for (let parent = element.parent; parent; parent = parent.parent) {
    if (parent.overflow === "visible") continue
    rect = intersect(rect, { x: parent.screenX, y: parent.screenY, width: parent.width, height: parent.height })
  }
  return rect
}

// An image goes to the terminal with the pixels it is shown with; a larger one is megabytes per image.
export function createShown(
  image: () => NativeImage | undefined,
  cell: () => Cell | null,
  columns: () => number,
  rows: () => number,
): () => NativeImage | undefined {
  return createMemo(() => {
    const source = image()
    const size = cell()
    if (!source || !size || !columns() || !rows()) return source
    const width = Math.round(columns() * size.width)
    const height = Math.round(rows() * size.height)
    if (source.width * source.height <= width * height) return source
    const shrunk = source.resize({ width, height, kernel: "area" })
    onCleanup(() => shrunk.dispose())
    return shrunk
  })
}

// The color a dialog lays over the app.
const SCRIM = RGBA.fromValues(6 / 255, 7 / 255, 12 / 255, 0.75)
// So faint that nobody sees it. There has to be one, as it wipes the images under the dialog.
const CLEAR = RGBA.fromValues(6 / 255, 7 / 255, 12 / 255, 1 / 255)
const [seenThrough, setSeenThrough] = createSignal(0)
export { seenThrough }
export const scrim = () => (seenThrough() > 0 ? CLEAR : SCRIM)
// Shows the app behind the dialogs in its real colors, for a list that previews themes there.
export function seeThrough(): () => void {
  setSeenThrough((count) => count + 1)
  return () => setSeenThrough((count) => count - 1)
}

// The image as it looks under the scrim, a new one for the caller to dispose. Transparent pixels stay transparent.
export function underScrim(image: NativeImage): NativeImage {
  const { width, height } = image
  const pixels = new Uint8Array(width * height * 4)
  image.copyTo(pixels)
  const [r, g, b, a] = scrim().toInts()
  const amount = a / 255
  for (let index = 0; index < pixels.length; index += 4) {
    if (pixels[index + 3] === 0) continue
    pixels[index] = (pixels[index] ?? 0) * (1 - amount) + r * amount
    pixels[index + 1] = (pixels[index + 1] ?? 0) * (1 - amount) + g * amount
    pixels[index + 2] = (pixels[index + 2] ?? 0) * (1 - amount) + b * amount
  }
  return NativeImage.fromRgba(pixels, width, height)
}

// The image with its transparent pixels filled, a new one for the caller to dispose.
export function filled(image: NativeImage, background: RGBA): NativeImage {
  const { width, height } = image.info()
  const pixels = new Uint8Array(width * height * 4)
  const [r, g, b] = background.toInts()
  for (let index = 0; index < pixels.length; index += 4) pixels.set([r, g, b, 255], index)
  const base = NativeImage.fromRgba(pixels, width, height)
  const result = base.composite(image)
  base.dispose()
  return result
}

const flattened = new WeakMap<NativeImage, Map<string, NativeImage>>()

// Terminals show an image's transparent pixels over their own default background, so a painted theme bakes its own in.
// The copy is kept for as long as the image, so only for images that are never disposed.
export function onBackground(image: NativeImage, background: RGBA | null): NativeImage {
  if (!background) return image
  const key = background.toInts().join(",")
  const byColor = flattened.get(image) ?? new Map<string, NativeImage>()
  flattened.set(image, byColor)
  const found = byColor.get(key)
  if (found) return found
  const result = filled(image, background)
  byColor.set(key, result)
  return result
}
