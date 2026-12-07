// What a mod imports as "yellowcode/mod", versioned as `apiVersion`. Within a compatible range (0.2.x now) things are only
// added: new fields, methods, union members and props fields. A mod written against an older 0.2.x keeps working; a mod
// that switches exhaustively over a union should keep a default case.

import type { KeyEvent } from "@opentui/core"
import type { Component, JSX } from "solid-js"

export type ModStorage = {
  get(key: string): unknown
  set(key: string, value: unknown): void
  // The JSON file the values live in, outside the mod's folder.
  readonly path: string
}

export type ModLog = {
  info(message: string, detail?: unknown): void
  warn(message: string, detail?: unknown): void
  error(message: string, detail?: unknown): void
}

export type Dispose = () => void

export type ModSettingDefinition =
  // The stored value is the option's id, so a label can change without losing what users chose.
  | {
      type: "choice"
      label: string
      options: readonly { readonly id: string; readonly label: string }[]
      default: string
      note?: string
    }
  | { type: "boolean"; label: string; default: boolean; note?: string }
  | { type: "number"; label: string; min: number; max: number; step: number; default: number; unit?: string }
  | { type: "text"; label: string; default: string; note?: string }
  // A shortcut like "ctrl+g", set in /mods by pressing it.
  | { type: "key"; label: string; default: string; note?: string }

export type ModSettingDefinitions = Record<string, ModSettingDefinition>

export type ModSettingValue<D extends ModSettingDefinition = ModSettingDefinition> = D extends { type: "boolean" }
  ? boolean
  : D extends { type: "number" }
    ? number
    : D extends { type: "choice"; options: readonly { readonly id: infer I }[] }
      ? I
      : string

export type ModSettings<S extends ModSettingDefinitions> = {
  get<K extends keyof S & string>(id: K): ModSettingValue<S[K]>
  set<K extends keyof S & string>(id: K, value: ModSettingValue<S[K]>): void
  // Called right after the value changes, from /mods or from `set`.
  onChange<K extends keyof S & string>(id: K, listener: (value: ModSettingValue<S[K]>) => void): Dispose
}

export type ModCommand = {
  // Without the slash: "terminal" is /terminal.
  name: string
  description: string
  argumentHint?: string
  run(args: string): void | Promise<void>
}

export type ModKey = {
  // Such as "ctrl+`" or "ctrl+shift+k".
  key: string
  run(): void
  // "pane" keys work only while the mod's pane has the focus; "always" ones anywhere but in a dialog.
  when?: "always" | "pane"
}

export type ModPanePosition = "bottom" | "right"

export type ModPaneViewProps = {
  // Rows and columns inside the pane, its edge left out.
  width: number
  height: number
  focused: boolean
  // While the pane has the focus, every key but the mods' shortcuts and ctrl+g (which leaves the pane) comes here, ctrl+c
  // and Esc included. The last handler given wins; the returned function removes it.
  onKey: (handler: (key: KeyEvent) => void) => Dispose
  // Text the user pastes while the pane has the focus. The last handler given wins; without one a paste is dropped.
  onPaste: (handler: (text: string) => void) => Dispose
}

export type ModPaneOptions = {
  id: string
  // Shown in /mods.
  title?: string
  position: () => ModPanePosition
  // Rows for a bottom pane, columns for a right one.
  size: () => number
  // The user dragged the pane's edge to this size.
  onResize?(size: number): void
  view: (props: ModPaneViewProps) => JSX.Element
}

export type ModPane = {
  show(): void
  hide(): void
  // Shows the pane and gives it the focus.
  focus(): void
  // Hides a shown pane; shows a hidden one and gives it the focus.
  toggle(): void
  visible(): boolean
  focused(): boolean
  // Takes the pane away for good, like turning the mod off does.
  remove(): void
}

export type ModSidebarZone = "top" | "body" | "bottom"

// A section in the sidebar. The app draws its heading with the open/closed arrow; the mod gives what goes under it.
export type ModSectionOptions = {
  id: string
  title: string
  // "top" is above the session title, "body" between the title and usage, "bottom" under usage. "body" by default.
  zone?: ModSidebarZone
  // The place in its zone, low first. Tasks is 10 and MCP 20; 30 by default.
  order?: number
  // A short text at the right of the heading.
  right?: () => string
  visible?: () => boolean
  view: (props: { width: number }) => JSX.Element
}

// What a mod can listen to, with what each event carries.
export type ModEvents = {
  // One of the agent's tools finished during a turn.
  "tool-done": { name: string; kind: ModToolKind; status: "done" | "error" | "stopped" }
  // The agent's turn ended; error is null when it went well.
  "turn-end": { error: string | null }
  // The terminal window got the focus back.
  focus: Record<string, never>
  // The user sent a message they typed, after every before-send.
  "message-sent": { text: string }
  // The model of the session changed.
  "model-changed": { model: string | null }
}

export type ModNotifyOptions = { level?: "info" | "warning" | "error" }

// What a mode does, whatever the agent calls it.
export type ModModeKind = "default" | "edits" | "plan" | "auto" | "bypass" | "readonly" | "other"

// `id` is the agent's own, `label` the name the app shows for it.
export type ModMode = { id: string; label: string; kind: ModModeKind }

// The session as the app shows it. Read in a view or an effect and they follow changes; null before it is known.
export type ModSession = {
  model(): string | null
  id(): string | null
  // A turn is running.
  running(): boolean
  mode(): ModMode | null
}

export type ModChooseOptions = {
  title: string
  items: { id: string; label: string; note?: string }[]
  // Shown by default when there are more than a few items.
  search?: boolean
}

export type ModConfirmOptions = { title: string; message: string; action: string }

export type ModInputOptions = { title: string; placeholder?: string; initial?: string }

export type ModDialogViewProps = {
  // Rows and columns for the mod's content, the title and footer left out.
  width: number
  height: number
  // Every key comes here. Esc closes the dialog unless the handler returns true for it. The last handler given wins;
  // the returned function removes it.
  onKey: (handler: (key: KeyEvent) => boolean | void) => Dispose
  close(): void
}

export type ModDialogOptions = {
  title: string
  // Nearly the whole screen instead of the usual dialog width.
  wide?: boolean
  // Footer hints, like "↑↓ scroll".
  hints?: { key: string; action: string }[]
  view: (props: ModDialogViewProps) => JSX.Element
}

export type ModDialogHandle = {
  // False when the dialog was refused and nothing shows.
  readonly shown: boolean
  close(): void
  // Resolves when the dialog closes.
  closed: Promise<void>
}

// One dialog is open at a time. While another one is open, or before YellowCode has drawn its window (in `setup` at
// startup), a call answers null at once and shows nothing.
export type ModDialogs = {
  // The chosen item's id, or null on Esc.
  choose(options: ModChooseOptions): Promise<string | null>
  // true on Enter, null on Esc.
  confirm(options: ModConfirmOptions): Promise<true | null>
  // The text, or null on Esc.
  input(options: ModInputOptions): Promise<string | null>
  open(options: ModDialogOptions): ModDialogHandle
}

// What a tool does, whatever the agent calls it.
export type ModToolKind =
  | "shell"
  | "read"
  | "search"
  | "edit"
  | "write"
  | "delete"
  | "move"
  | "fetch"
  | "websearch"
  | "agent"
  // A message to a running subagent.
  | "message"
  | "workflow"
  | "question"
  // A finished plan put up for approval.
  | "plan"
  // A switch to another of the agent's modes.
  | "mode"
  | "think"
  | "skill"
  | "todo"
  | "mcp"
  | "other"

// A tool call in the chat, as a row renderer sees it.
export type ModToolCall = {
  // The agent's own name, like "Bash" or "mcp__mod-terminal__terminal_read" on Claude Code; Codex names a mod tool
  // "terminal_read". Match a mod's own tools by `source` and `short`, which every agent fills alike.
  readonly name: string
  readonly kind: ModToolKind
  // The name the app shows, without the MCP server: "terminal_read".
  readonly short: string
  // The MCP server the tool came from, like "mod-terminal"; null for the agent's own tools.
  readonly source: string | null
  readonly input: unknown
  readonly result: string
  readonly status: "running" | "done" | "error" | "stopped"
  // The app's one-line summary of the input, like a file path or a command.
  readonly summary: string
}

// What a mod draws in a tool row; a part left out is drawn by the app.
export type ModRowParts = {
  // In place of the tool's name.
  title?: string
  // In place of the summary next to the name.
  text?: string
  // In place of the result lines under the row.
  body?: (props: { width: number; expanded: boolean }) => JSX.Element
}

// Null leaves the row to the next mod, and in the end to the app.
export type ModRowRenderer = { render(tool: ModToolCall): ModRowParts | null }

// A fenced code block in the agent's reply, drawn once it is finished.
export type ModFenceBlock = { code: string; lang: string }

export type ModFence = {
  // The info strings it draws, like ["csv", "tsv"], or a test on one.
  langs: string[] | ((lang: string) => boolean)
  // False leaves a block it cannot draw to the next mod, and in the end to the app.
  accept?(block: ModFenceBlock): boolean
  view: (props: ModFenceBlock & { width: number }) => JSX.Element
  // Tells the agent when and how to write the block; see `ModApi.instructions`.
  instructions?: string
}

// The parts of the screen a mod may wrap, with what a wrap can read of each. The part gets more than this at runtime;
// pass the props on whole (`<Original {...props} />`) and the original draws as before.
export type ModOverridePoints = {
  "user-message": {
    readonly item: {
      readonly id: string
      readonly text: string
      // The background agent the message was written to.
      readonly to: { readonly id: string; readonly name: string } | null
    }
    readonly selected: boolean
    readonly expanded: boolean
  }
  thinking: {
    readonly item: {
      readonly id: string
      readonly text: string
      readonly streaming: boolean
      readonly durationMs: number | null
    }
    readonly selected?: boolean
    readonly expanded?: boolean
  }
  // A turn and the turns it continued, oldest first.
  "turn-end": {
    readonly parts: readonly {
      readonly durationMs: number
      readonly inputTokens: number
      readonly outputTokens: number
      readonly costUsd: number
      readonly error: string | null
      readonly retries: number
      readonly interrupted: boolean
      readonly endedAt: number
    }[]
    // Background agents still running after the latest turn.
    readonly waiting: number
  }
  "system-row": {
    readonly item: {
      readonly level: "info" | "warning" | "error"
      readonly text: string
      readonly detail?: readonly string[]
    }
  }
  prompt: { readonly focused: boolean; readonly width: number; readonly placeholder: string }
  "status-line": {
    readonly width: number
    readonly model: string | null
    readonly mode?: ModMode | null
    // The agent is waiting for an answer from the user.
    readonly asking: boolean
  }
}

// Gets the part as it is drawn now, the original or an earlier mod's wrap, and returns what to draw instead. A point's
// props only ever gain fields.
export type ModWrap<P extends ModOverridePoints[keyof ModOverridePoints]> = (Original: Component<P>) => Component<P>

export type ModOverrides = {
  wrap<K extends keyof ModOverridePoints>(point: K, wrap: ModWrap<ModOverridePoints[K]>): Dispose
  // Runs on a message the user typed, not on /commands or ! shell commands. Returns the text to send, or null to keep
  // the message in the prompt.
  beforeSend(change: (text: string) => string | null): Dispose
}

export type ModToolResult = string | { text: string; isError?: boolean }

// A tool the agent can call, served as the MCP server mod-<mod id>. Calls go through the agent's permission prompt. On
// an agent that takes no tools from YellowCode, the first `tools.add` stops the whole mod; list the agents that take
// tools in the manifest's `agents`.
export type ModTool = {
  name: string
  description: string
  // A JSON schema object for the arguments.
  inputSchema: Record<string, unknown>
  annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean; title?: string }
  run(input: Record<string, unknown>): ModToolResult | Promise<ModToolResult>
}

export type ModApi<S extends ModSettingDefinitions = ModSettingDefinitions> = {
  readonly id: string
  readonly storage: ModStorage
  readonly log: ModLog
  readonly settings: ModSettings<S>
  readonly commands: { add(command: ModCommand): Dispose }
  readonly keys: { add(key: ModKey): Dispose }
  readonly panes: { add(pane: ModPaneOptions): ModPane }
  readonly tools: { add(tool: ModTool): Dispose }
  readonly sidebar: { add(section: ModSectionOptions): Dispose }
  readonly dialogs: ModDialogs
  readonly overrides: ModOverrides
  readonly fences: { add(fence: ModFence): Dispose }
  // Text added to the agent's instructions when a session starts, up to 800 characters each.
  readonly instructions: { add(text: string): Dispose }
  readonly toolRows: { add(renderer: ModRowRenderer): Dispose }
  readonly events: { on<E extends keyof ModEvents>(event: E, handler: (data: ModEvents[E]) => void): Dispose }
  // The project folder YellowCode was started in.
  readonly cwd: string
  // A line on the notice line under the prompt, with the mod's name in front.
  notify(text: string, options?: ModNotifyOptions): void
  readonly clipboard: { write(text: string): Promise<boolean> }
  // A URL in the browser, or a file in the user's editor. False when nothing opened it.
  open(target: string): Promise<boolean>
  readonly session: ModSession
  // Puts text in the prompt at the cursor; sending stays with the user.
  readonly prompt: { insert(text: string): void }
  // Runs when the mod is turned off, reloaded or fails, newest first.
  onDispose(dispose: () => void): void
}

export type ModDefinition<S extends ModSettingDefinitions = ModSettingDefinitions> = {
  settings?: S
  // Keep it light: start timers, sockets and processes on the first event or command, not here.
  setup(mod: ModApi<S>): void | Dispose | Promise<void | Dispose>
}

const BRAND = Symbol.for("yellowcode.mod")

export type DefinedMod = ModDefinition & { readonly [BRAND]: true }

export function defineMod<const S extends ModSettingDefinitions = ModSettingDefinitions>(
  definition: ModDefinition<S>,
): DefinedMod {
  return { settings: definition.settings, setup: (mod) => definition.setup(mod), [BRAND]: true }
}

export { Code, Diff, type ModTheme, Rule, syntaxStyle, theme } from "./kit.tsx"
export { apiVersion } from "./version.ts"
