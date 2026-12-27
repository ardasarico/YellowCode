import { NativeImage, type RGBA } from "@opentui/core"
import type { Mesh, Rgb, Texture } from "../three-d/mesh.ts"
import { createRenderer, halved, type Paint, type View } from "../three-d/render.ts"
import { theme } from "../theme/theme.ts"
import { decodeImage } from "./image-label.tsx"

export const FRONT: View = { yaw: -0.6, pitch: 0.38, zoom: 1 }

const CLAY: Rgb = [205, 203, 198]
const rgbOf = (color: RGBA): Rgb => {
  const [red, green, blue] = color.toInts()
  return [red, green, blue]
}

// The colors a model is drawn with on `background`: one without colors of its own takes some of the theme's accent.
export function meshPaint(background: RGBA): Paint {
  const accent = rgbOf(theme.accent)
  const mix = (axis: 0 | 1 | 2) => Math.round(CLAY[axis] * 0.5 + accent[axis] * 0.5)
  return { background: rgbOf(background), plain: [mix(0), mix(1), mix(2)] }
}

export function decodeTexture(bytes: Uint8Array): Texture | null {
  const image = decodeImage(bytes)
  if (!image) return null
  const { width, height } = image
  // Into memory of its own, so that it can be read as whole pixels.
  const pixels = new Uint8Array(width * height * 4)
  image.copyTo(pixels)
  image.dispose()
  return { width, height, pixels }
}

export const renderer = createRenderer()

// With smooth edges, for a picture that stands still. The caller disposes of it.
export function meshPicture(mesh: Mesh, view: View, paint: Paint, width: number, height: number): NativeImage {
  const large = renderer.draw(mesh, view, paint, width * 2, height * 2)
  return NativeImage.fromRgba(halved(large, width * 2, height * 2), width, height)
}
