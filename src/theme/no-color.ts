import { RGBA } from "@opentui/core"
import { brightness } from "./palette.ts"

// https://no-color.org: any value but an empty one asks for no color.
export const NO_COLOR = Boolean(process.env["NO_COLOR"])

const GREYS = new Set([0, 7, 8, 15])

// The grey as bright as the color, so what could be read before still can. One of the terminal's 16 colors, whose look
// is not known, becomes its text color, unless it is black, white or one of the two greys.
export function grey(color: RGBA): RGBA {
  if (color.intent === "default") return color
  if (color.intent === "indexed" && color.slot < 16) return GREYS.has(color.slot) ? color : RGBA.defaultForeground()
  const [r, g, b, a] = color.toInts()
  const hex = `#${[r, g, b].map((value) => value.toString(16).padStart(2, "0")).join("")}`
  const light = brightness(hex)
  const value = Math.round(255 * (light <= 0.0031308 ? light * 12.92 : 1.055 * light ** (1 / 2.4) - 0.055))
  return RGBA.fromInts(value, value, value, a)
}

export const tone = NO_COLOR ? grey : (color: RGBA) => color
