// Draws pictures made of letters into the memory of an image, each letter as a square of pixels.
import type { Art } from "./sprites.ts"

export type Inks = Readonly<Record<string, readonly [red: number, green: number, blue: number]>>
// `x` and `y` are in the pictures' pixels and need not be whole. `own`: something beside the cat, in colors of its own.
export type Layer = { art: Art; x: number; y: number; own?: boolean; mirror?: boolean; alpha?: number }

export type Stage = {
  width: number
  height: number
  scale: number
  // Where the pictures' own corner is.
  left: number
  top: number
  // What is behind everything; null leaves it transparent.
  ground: readonly number[] | null
  line: { y: number; thick: number; color: readonly number[] }
}

export function paint(stage: Stage, layers: readonly Layer[], coat: Inks, things: Inks): Uint8Array {
  const { width, height, scale, left, top, ground, line } = stage
  const bytes = new Uint8Array(width * height * 4)
  const rect = (x: number, y: number, wide: number, high: number, color: readonly number[], alpha: number) => {
    for (let py = Math.max(0, y); py < Math.min(height, y + high); py++)
      for (let px = Math.max(0, x); px < Math.min(width, x + wide); px++) {
        const at = (py * width + px) * 4
        for (let part = 0; part < 3; part++) {
          const under = bytes[at + part] ?? 0
          bytes[at + part] = under + ((color[part] ?? 0) - under) * (ground ? alpha : 1)
        }
        bytes[at + 3] = ground ? 255 : Math.max(bytes[at + 3] ?? 0, alpha * 255)
      }
  }
  if (ground) rect(0, 0, width, height, ground, 1)
  rect(0, line.y, width, line.thick, line.color, 1)
  for (const { art, x, y, own, mirror, alpha = 1 } of layers) {
    const [fromX, fromY] = [left + Math.round(x * scale), top + Math.round(y * scale)]
    art.forEach((row, down) => {
      for (let across = 0; across < row.length; across++) {
        const color = (own ? things : coat)[row[mirror ? row.length - 1 - across : across] ?? "."]
        if (color) rect(fromX + across * scale, fromY + down * scale, scale, scale, color, alpha)
      }
    })
  }
  return bytes
}
