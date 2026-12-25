import { expect, test } from "bun:test"
import { RGBA } from "@opentui/core"
import { grey } from "./no-color.ts"
import { contrast } from "./palette.ts"
import { readThemes } from "./theme-file.ts"
import { paintedTheme } from "./theme.ts"

const hex = (color: RGBA | null) =>
  `#${(color?.toInts() ?? [])
    .slice(0, 3)
    .map((value) => value.toString(16).padStart(2, "0"))
    .join("")}`

test("grey text can be read on every light theme", () => {
  const low = readThemes().flatMap(({ id, definition }) => {
    if (!definition) return []
    const theme = paintedTheme(definition.light)
    if (!theme.light) return []
    const least = (name: string, color: RGBA, surface: RGBA | null, contrastAtLeast: number) =>
      contrast(hex(color), hex(surface)) < contrastAtLeast ? [`${id} ${name}`] : []
    return [
      least("muted", theme.muted, theme.background, 4.5),
      least("muted on a panel", theme.panelMuted, theme.tile, 4.5),
      least("faint", theme.faint, theme.background, 3.5),
      least("faint on a panel", theme.panelFaint, theme.tile, 3.5),
    ].flat()
  })
  expect(low).toEqual([])
})

test("without color a color becomes the grey that is as bright", () => {
  const red = grey(RGBA.fromHex("#c64042"))
  const [r, g, b] = red.toInts()
  expect([r === g, g === b]).toEqual([true, true])
  expect(contrast(hex(red), "#c64042")).toBeCloseTo(1, 1)
  expect(grey(RGBA.fromIndex(1)).intent).toBe("default")
  expect(grey(RGBA.fromIndex(8)).slot).toBe(8)
})
