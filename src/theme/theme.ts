import { type NativeResourceOwner, RGBA, SyntaxStyle } from "@opentui/core"
import { createSignal } from "solid-js"
import { createStore } from "solid-js/store"
import { claudeColor } from "./brand.ts"
import { tone } from "./no-color.ts"
import { isDark, mix, readable, readableGrey, type TerminalLook, type Tints } from "./palette.ts"
import { readThemes, type ThemeEntry } from "./theme-file.ts"

type SyntaxTokens<T> = { keyword: T; string: T; number: T; function: T; type: T; comment: T }

export type Theme = {
  background: RGBA | null
  // What is behind everything: the painted background, or the terminal's own default background.
  canvas: RGBA
  // A dialog dims the app only when the colors under it are known; blending against a guessed default draws a slab.
  dim: boolean
  text: RGBA
  muted: RGBA
  faint: RGBA
  // Muted and faint text on a dialog panel, which can be lighter than the canvas.
  panelMuted: RGBA
  panelFaint: RGBA
  success: RGBA
  frame: RGBA
  dimFrame: RGBA
  accent: RGBA
  // The `!` shell mode.
  shell: RGBA
  warning: RGBA
  error: RGBA
  warningBand: RGBA | null
  warningLine: RGBA | null
  errorBand: RGBA | null
  errorLine: RGBA | null
  band: RGBA | null
  tile: RGBA | null
  // The background of a pasted text or image label in the prompt.
  chip: RGBA | null
  dimTile: RGBA | null
  selection: RGBA | null
  diffAdd: RGBA | null
  diffDel: RGBA | null
  diffAddText: RGBA
  diffDelText: RGBA
  claude: RGBA
  agents: RGBA[]
  rgb: boolean
  // The canvas is light, so brand colours need their dark tones.
  light: boolean
  syntax: SyntaxTokens<RGBA>
}

export type ThemeColors = {
  [
    K in Exclude<
      keyof Theme,
      | "faint"
      | "panelMuted"
      | "panelFaint"
      | "dimFrame"
      | "dimTile"
      | "shell"
      | "success"
      | "warningBand"
      | "warningLine"
      | "errorBand"
      | "errorLine"
      | "claude"
      | "agents"
      | "syntax"
      | "rgb"
      | "light"
      | "canvas"
      | "dim"
      | "chip"
    >
  ]: string
} & { agents: string[]; syntax: SyntaxTokens<string> }

export type ThemeDefinition = { id: string; name: string; dark: ThemeColors; light: ThemeColors }

export type Terminal = TerminalLook & { rgb: boolean }

const hex = (value: string) => tone(RGBA.fromHex(value))

// Grey text on a light background washes out sooner, so there it is kept at these contrasts at least.
const MUTED_CONTRAST = 4.5
const FAINT_CONTRAST = 3.5
const onLight = (color: string, background: string, text: string, least: number) =>
  isDark(background) ? color : readable(color, background, text, least)

export function terminalTheme(terminal: Terminal): Theme {
  const { tints, palette } = terminal
  const ansi = (index: number) => tone(RGBA.fromIndex(index, palette[index] ?? undefined))
  const tint = (key: keyof Tints) => {
    const value = tints?.[key]
    return value ? hex(value) : null
  }
  const text = RGBA.defaultForeground(terminal.foreground ?? undefined)
  const grey = readableGrey(terminal.background, terminal.foreground, palette[8] ?? null)
  const muted = grey ? hex(grey) : ansi(8)
  const mixed = (surface: string | undefined | null, amount: number, least: number) =>
    surface && terminal.foreground
      ? hex(onLight(mix(surface, terminal.foreground, amount), surface, terminal.foreground, least))
      : null
  return {
    background: null,
    canvas: RGBA.defaultBackground(terminal.background ?? undefined),
    dim: terminal.background !== null && terminal.foreground !== null,
    text,
    muted,
    faint: mixed(tints && terminal.background, 0.45, FAINT_CONTRAST) ?? ansi(8),
    panelMuted: mixed(tints?.tile, 0.55, MUTED_CONTRAST) ?? ansi(8),
    panelFaint: mixed(tints?.tile, 0.45, FAINT_CONTRAST) ?? ansi(8),
    success: ansi(2),
    frame: tint("frame") ?? ansi(8),
    dimFrame: tint("dimFrame") ?? ansi(8),
    accent: ansi(4),
    shell: ansi(5),
    warning: ansi(3),
    error: ansi(1),
    warningBand: tint("warningBand"),
    warningLine: tint("warningLine"),
    errorBand: tint("errorBand"),
    errorLine: tint("errorLine"),
    band: tint("band"),
    tile: tint("tile"),
    chip: tints && terminal.background && palette[4] ? hex(mix(terminal.background, palette[4], 0.25)) : null,
    dimTile: tint("dimTile"),
    selection: tint("selection"),
    diffAdd: tint("diffAdd"),
    diffDel: tint("diffDel"),
    diffAddText: ansi(2),
    diffDelText: ansi(1),
    claude: claudeColor(terminal.rgb, !isDark(terminal.background)),
    agents: [6, 5, 2, 3, 4].map((index) => ansi(index)),
    rgb: terminal.rgb,
    light: !isDark(terminal.background),
    syntax: { keyword: ansi(4), string: ansi(2), number: ansi(3), function: ansi(4), type: ansi(3), comment: muted },
  }
}

export function paintedTheme(c: ThemeColors): Theme {
  const faint = mix(c.muted, c.background, 0.4)
  const text = (color: string, surface: string, least: number) => hex(onLight(color, surface, c.text, least))
  return {
    background: hex(c.background),
    canvas: hex(c.background),
    dim: true,
    text: hex(c.text),
    muted: text(c.muted, c.background, MUTED_CONTRAST),
    faint: text(faint, c.background, FAINT_CONTRAST),
    panelMuted: text(c.muted, c.tile, MUTED_CONTRAST),
    panelFaint: text(faint, c.tile, FAINT_CONTRAST),
    success: hex(c.diffAddText),
    frame: hex(c.frame),
    dimFrame: hex(mix(c.frame, c.background, 0.45)),
    accent: hex(c.accent),
    shell: hex(c.agents[1] ?? c.accent),
    warning: hex(c.warning),
    error: hex(c.error),
    warningBand: hex(mix(c.background, c.warning, 0.09)),
    warningLine: hex(mix(c.background, c.warning, 0.16)),
    errorBand: hex(mix(c.background, c.error, 0.09)),
    errorLine: hex(mix(c.background, c.error, 0.16)),
    band: hex(c.band),
    tile: hex(c.tile),
    chip: hex(mix(c.background, c.accent, 0.25)),
    dimTile: hex(mix(c.tile, c.background, 0.5)),
    selection: hex(c.selection),
    diffAdd: hex(c.diffAdd),
    diffDel: hex(c.diffDel),
    diffAddText: hex(c.diffAddText),
    diffDelText: hex(c.diffDelText),
    claude: claudeColor(true, !isDark(c.background)),
    agents: c.agents.map((value) => hex(value)),
    rgb: true,
    light: !isDark(c.background),
    syntax: {
      keyword: hex(c.syntax.keyword),
      string: hex(c.syntax.string),
      number: hex(c.syntax.number),
      function: hex(c.syntax.function),
      type: hex(c.syntax.type),
      comment: text(c.syntax.comment, c.background, FAINT_CONTRAST),
    },
  }
}

function syntaxStyles(t: Theme) {
  return {
    default: { fg: t.text },
    keyword: { fg: t.syntax.keyword, bold: true },
    string: { fg: t.syntax.string },
    comment: { fg: t.syntax.comment, italic: true },
    number: { fg: t.syntax.number },
    function: { fg: t.syntax.function },
    type: { fg: t.syntax.type },
    "variable.member": { fg: t.syntax.number },
    property: { fg: t.syntax.number },
    constant: { fg: t.syntax.number },
    boolean: { fg: t.syntax.number },
    "variable.builtin": { fg: t.syntax.type },
    operator: { fg: t.muted },
    punctuation: { fg: t.muted },
    "input-token": { fg: t.accent },
    "input-chip": t.chip ? { fg: t.accent, bg: t.chip } : { fg: t.accent, bold: true },
  }
}

// The theme files, read again when a picker opens so a file added meanwhile shows up.
const [entries, setEntries] = createSignal<ThemeEntry[]>(readThemes())
export const reloadThemes = () => setEntries(readThemes())

const TERMINAL: ThemeEntry = { id: "terminal", name: "Terminal", source: "built-in", definition: null, problem: null }

// Every theme for the pickers: the two defaults, Terminal, the other built-ins, then the user's, broken ones too.
export function themeEntries(): ThemeEntry[] {
  const all = entries()
  const defaults = all.filter((entry) => entry.source === "built-in" && entry.id.startsWith("default-"))
  return [...defaults, TERMINAL, ...all.filter((entry) => !defaults.includes(entry))]
}

// The themes that can be used, by id and name.
export const themes = () =>
  themeEntries()
    .filter((entry) => entry.problem === null)
    .map(({ id, name }) => ({ id, name }))

let terminal: Terminal = { tints: null, dark: true, rgb: false, palette: [], background: null, foreground: null }
const [theme, setThemeStore] = createStore<Theme>(terminalTheme(terminal))
const [themeId, setThemeId] = createSignal("terminal")
const [style, setStyle] = createSignal<SyntaxStyle>()
let owner: NativeResourceOwner | undefined

export { theme, themeId }

// The style lives in native memory that the renderer owns, so it exists only after startTheme.
export function syntaxStyle(): SyntaxStyle {
  const value = style()
  if (!value) throw new Error("syntaxStyle() before startTheme()")
  return value
}

export function startTheme(scene: NativeResourceOwner, id: string): void {
  owner = scene
  setTheme(id)
}

function build(id: string): Theme {
  const definition = entries().find((candidate) => candidate.id === id)?.definition
  if (!definition) return terminalTheme(terminal)
  return paintedTheme(terminal.dark ? definition.dark : definition.light)
}

export function setTheme(id: string): void {
  const next = build(id)
  const previous = style()
  setThemeId(themes().some((candidate) => candidate.id === id) ? id : "terminal")
  setThemeStore(next)
  // Code blocks bake colors in when they highlight, so a new style object is what makes them re-highlight.
  if (owner) setStyle(SyntaxStyle.fromStyles(syntaxStyles(next), owner))
  if (previous) setTimeout(() => previous.destroy(), 0)
}

export function setTerminal(next: Terminal): void {
  terminal = next
  setTheme(themeId())
}
