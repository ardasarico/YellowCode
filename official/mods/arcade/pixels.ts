// A picture in memory, drawn with rectangles and sprites, for an <image> to show.
import type { RGBA } from "@opentui/core"
import type { Art } from "./sprites.ts"

// One pixel as the image's memory holds it: alpha, blue, green, red from the highest byte down.
export type Ink = number
export type Rgb = readonly [red: number, green: number, blue: number]

export const ink = ([red, green, blue]: Rgb, alpha = 255): Ink =>
  ((alpha << 24) | (blue << 16) | (green << 8) | red) >>> 0
export function rgb(color: RGBA): Rgb {
  const [red, green, blue] = color.toInts()
  return [red, green, blue]
}
export const hex = (value: string): Rgb => [
  Number.parseInt(value.slice(1, 3), 16),
  Number.parseInt(value.slice(3, 5), 16),
  Number.parseInt(value.slice(5, 7), 16),
]
export const mix = (from: Rgb, to: Rgb, amount: number): Rgb => [
  Math.round(from[0] + (to[0] - from[0]) * amount),
  Math.round(from[1] + (to[1] - from[1]) * amount),
  Math.round(from[2] + (to[2] - from[2]) * amount),
]

type Run = { x: number; y: number; length: number; ink: Ink }
export type Sprite = { width: number; height: number; runs: Run[] }

export function sprite(art: Art, inks: Readonly<Record<string, Ink>>): Sprite {
  const runs: Run[] = []
  art.forEach((row, y) => {
    for (let x = 0; x < row.length;) {
      const key = row[x] ?? "."
      let end = x + 1
      while (row[end] === key) end++
      const found = inks[key]
      if (found !== undefined) runs.push({ x, y, length: end - x, ink: found })
      x = end
    }
  })
  return { width: art[0]?.length ?? 0, height: art.length, runs }
}

export function createCanvas(width: number, height: number) {
  const bytes = new Uint8Array(width * height * 4)
  const words = new Uint32Array(bytes.buffer)
  const rect = (x: number, y: number, wide: number, high: number, color: Ink) => {
    const left = Math.max(0, Math.round(x))
    const right = Math.min(width, Math.round(x + wide))
    if (left >= right) return
    const bottom = Math.min(height, Math.round(y + high))
    for (let row = Math.max(0, Math.round(y)); row < bottom; row++)
      words.fill(color, row * width + left, row * width + right)
  }
  // Each pixel of the sprite becomes a square of `scale` pixels. `x` and `y` need not fall on that grid.
  const draw = ({ runs }: Sprite, x: number, y: number, scale: number) => {
    const left = Math.round(x)
    const top = Math.round(y)
    for (const run of runs) rect(left + run.x * scale, top + run.y * scale, run.length * scale, scale, run.ink)
  }
  return { width, height, bytes, fill: (color: Ink) => words.fill(color), rect, draw }
}
export type Canvas = ReturnType<typeof createCanvas>
