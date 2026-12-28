import { RGBA } from "@opentui/core"
import { tone } from "./no-color.ts"

const hex = (value: string) => tone(RGBA.fromHex(value))
const index = (value: number) => tone(RGBA.fromIndex(value))

const EFFORT_HEX = {
  low: "#6FA8DC",
  medium: "#7CC68A",
  high: "#FFD23F",
  xhigh: "#FF9A3C",
  max: "#FF5C5C",
}
// The same hues, dark enough to read on a light background.
const EFFORT_LIGHT_HEX: Record<keyof typeof EFFORT_HEX, string> = {
  low: "#26608F",
  medium: "#256B37",
  high: "#785800",
  xhigh: "#9A4400",
  max: "#B02A2A",
}
const EFFORT_ANSI: Record<keyof typeof EFFORT_HEX, number> = { low: 4, medium: 2, high: 3, xhigh: 9, max: 1 }
const hasColor = (level: string): level is keyof typeof EFFORT_HEX => Object.hasOwn(EFFORT_HEX, level)

const ULTRACODE_HEX = [
  "#7B5CE0",
  "#9568EE",
  "#B07BFA",
  "#C98EFF",
  "#E39BF0",
  "#F2A4DA",
  "#E39BF0",
  "#C98EFF",
  "#B07BFA",
  "#9568EE",
]
const GRADIENT_HEX = ["#6A4FD0", "#9A6CF5", "#C98EFF", "#F2A4DA", "#C98EFF", "#9A6CF5"]

type Brand = { dark: string; light: string; ansi: number }
// From the makers' own brand pages and logos, on a light background darker where the color itself is hard to read.
// Codex names no color for text, so its two are from its logo. OpenCode's, Grok's and fx's logos have no color.
const PROVIDER_BRANDS: Record<string, Brand | "text"> = {
  claude: { dark: "#d97757", light: "#a84c2a", ansi: 3 },
  codex: { dark: "#789aff", light: "#3d47ff", ansi: 12 },
  copilot: { dark: "#c898fd", light: "#8534f3", ansi: 5 },
  pi: { dark: "#4d9abf", light: "#2b6c8a", ansi: 6 },
  opencode: "text",
  grok: "text",
  fx: "text",
}

// "text": drawn in the text color. Null for a provider that is not known.
export function providerColor(id: string, rgb: boolean, light: boolean): RGBA | "text" | null {
  const brand = Object.hasOwn(PROVIDER_BRANDS, id) ? PROVIDER_BRANDS[id] : undefined
  if (brand === undefined || brand === "text") return brand ?? null
  return rgb ? hex(light ? brand.light : brand.dark) : index(brand.ansi)
}

// `light`: for text on a light background.
export function yellow(rgb: boolean, light = false): RGBA {
  return rgb ? hex(light ? EFFORT_LIGHT_HEX.high : EFFORT_HEX.high) : index(3)
}

// A level of another name takes high's color.
export function effortColor(level: string, rgb: boolean, light: boolean): RGBA {
  const known = hasColor(level) ? level : "high"
  return rgb ? hex((light ? EFFORT_LIGHT_HEX : EFFORT_HEX)[known]) : index(EFFORT_ANSI[known])
}

export function ultracodePalette(rgb: boolean): RGBA[] {
  return rgb ? ULTRACODE_HEX.map((value) => hex(value)) : [index(5), index(13)]
}

export function ultracodeGradient(rgb: boolean): RGBA[] {
  return rgb ? GRADIENT_HEX.map((value) => hex(value)) : [index(5)]
}
