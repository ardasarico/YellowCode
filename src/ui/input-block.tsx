import type { BoxRenderable, KeyBinding, RGBA } from "@opentui/core"
import { type Accessor, createSignal, onMount, Show } from "solid-js"
import { readClipboard } from "../input/clipboard.ts"
import { loadImage } from "../input/image-file.ts"
import { bindingsOf, hinted, keyHint } from "../keys/keymap.ts"
import type { Draft } from "../input/draft.ts"
import type { InputProvider } from "../input/provider.ts"
import type { ModeRow } from "../agent/lists.ts"
import { settings } from "../settings/settings.ts"
import { effortColor } from "../theme/brand.ts"
import { syntaxStyle, theme } from "../theme/theme.ts"
import type { FoldKey } from "./chips.ts"
import { type Submission, useCompletion } from "./completion.ts"
import { ImageStrip } from "./image-strip.tsx"
import { ModelLabel, modelLabelParts, type ModelOwner } from "./provider-mark.tsx"
import { filledPadding, SuggestionList } from "./suggestion-list.tsx"
import { animated, useTicker } from "./ticker.ts"
import { InputEdge, UltracodeWord } from "./ultracode.tsx"

// The textarea's own keys stay where no action takes them.
export const promptKeyBindings = (): KeyBinding[] => [
  { name: "return", action: "submit" },
  // Home and End stay on the line, as in other editors; the textarea's own go to the ends of the text.
  { name: "home", action: "visual-line-home" },
  { name: "home", shift: true, action: "select-visual-line-home" },
  { name: "end", action: "visual-line-end" },
  { name: "end", shift: true, action: "select-visual-line-end" },
  ...(["newline", "undo", "redo"] as const).flatMap((action) =>
    bindingsOf(action).map((binding) => Object.assign({ action }, binding)),
  ),
]

export type InputBlockProps = {
  focused: boolean
  placeholder: string
  model: string | null
  width: number
  provider: InputProvider
  onSubmit: (submission: Submission) => boolean
  onLeaveDown?: () => void
  onQuit?: () => void
  onEscape?: () => void
  // The agent the prompt writes to: its label and the keys that leave or restore the mode.
  messageTo?: { id: string; name: string } | null
  onBackspaceEmpty?: () => boolean
  // Called by ↑ on an empty prompt that is not browsing the history; true when it took the key.
  onUpEmpty?: () => boolean
  // `!` shell mode, and the call that turns it on when `!` starts an empty prompt (true when it did).
  shell?: boolean
  onBang?: () => boolean
  onRecall?: (to: { id: string; name: string } | null) => void
  fill?: { draft: Draft; seq: number; ifEmpty?: boolean; insert?: boolean; front?: boolean }
  // Gets what the input still holds when it goes away.
  onDraft?: (draft: Draft) => void
  onFilled?: (filled: boolean) => void
  // What the input starts from, such as what the prompt bar held when a /clear brought the welcome screen back.
  draft?: Draft
  // Earlier messages, for ↑ and ↓ on an empty input.
  history?: Accessor<Draft[]>
  // The running session's permission mode; auto shows nothing.
  permissionMode?: string | null
  // The provider the shown model belongs to.
  owner?: ModelOwner
}

// `modes` are the agent's, which say what kind of mode it is.
export function modeWord(mode: string | null, modes: ModeRow[]): { text: string; color: RGBA } | null {
  const row = modes.find((known) => known.id === mode)
  if (mode === null || row?.kind === "auto" || row?.quiet) return null
  if (row?.kind === "edits") return { text: "⏵⏵ accept edits", color: theme.shell }
  if (row?.kind === "plan") return { text: "⏸ plan", color: theme.accent }
  return { text: row?.label ?? mode, color: theme.warning }
}

export const TILE_PADDING = 3

// The columns "@name " takes before the textarea; a CJK name is wider than its length.
export const mentionWidth = (to: InputBlockProps["messageTo"]) => (to ? Bun.stringWidth(`@${to.name} `) : 0)

const foldWord = (key: FoldKey) => (key === "undo" ? "fold" : "unfold")

export const foldHint = (key: FoldKey) => (key && hinted(key, foldWord(key))[0]) ?? ""

export function FoldHint(props: { action: FoldKey }) {
  return (
    <text wrapMode="none">
      <span style={{ fg: theme.text }}>{props.action && keyHint(props.action)}</span>
      <span style={{ fg: theme.muted }}>{` ${foldWord(props.action)}`}</span>
    </text>
  )
}

const rightWidth = () =>
  (settings.effort ? `  effort ${settings.effort}`.length : 0) + (settings.ultracode ? "  ultracode".length : 0)

// The suggestion list opens above the tile, over whatever the welcome screen shows there, and its padding rows are
// taken from the room.
export function InputBlock(props: InputBlockProps) {
  let block: BoxRenderable | undefined
  const frame = useTicker(() => settings.ultracode && animated(), 60)
  // The key that closes a question at the start is still being dispatched when the welcome screen comes back.
  const [armed, setArmed] = createSignal(false)
  onMount(() => queueMicrotask(() => setArmed(true)))
  const focused = () => props.focused && armed()
  // "! " in shell mode and "@name " before the textarea.
  const prefixWidth = () => (props.shell ? 2 : 0) + mentionWidth(props.messageTo)
  const completion = useCompletion({
    focused,
    provider: () => props.provider,
    width: () => Math.max(0, props.width - 2 * TILE_PADDING - prefixWidth()),
    room: () => {
      const padding = filledPadding()
      return Math.max(0, (block?.y ?? 0) - padding.top - padding.bottom)
    },
    onSubmit: (submission) => props.onSubmit(submission),
    onDraft: (draft) => props.onDraft?.(draft),
    onFilled: (filled) => props.onFilled?.(filled),
    readClipboard,
    loadImage,
    onLeaveDown: () => props.onLeaveDown?.(),
    onQuit: () => props.onQuit?.(),
    onEscape: () => props.onEscape?.(),
    onBackspaceEmpty: () => props.onBackspaceEmpty?.() ?? false,
    onUpEmpty: () => props.onUpEmpty?.() ?? false,
    onBang: () => props.onBang?.() ?? false,
    onRecall: (to) => props.onRecall?.(to),
    fill: () => props.fill,
    history: () => props.history?.() ?? [],
  })
  onMount(() => {
    if (props.draft) completion.restore(props.draft)
  })
  const modelLabel = () => {
    const word = modeWord(props.permissionMode ?? null, props.provider.modes())
    const modeWidth = word ? Bun.stringWidth(word.text) + 2 : 0
    return modelLabelParts(props.model, props.owner, props.width - 2 * TILE_PADDING - rightWidth() - modeWidth)
  }
  const folds = () => {
    const hint = foldHint(completion.foldKey())
    return hint !== "" && modelLabel().width + 2 + hint.length + rightWidth() <= props.width - 2 * TILE_PADDING
  }

  return (
    <box ref={(element) => (block = element)} flexDirection="column" flexShrink={0} width={props.width}>
      <SuggestionList
        entries={completion.shown()}
        selected={completion.selected()}
        width={props.width}
        indent={TILE_PADDING}
        filled
      />
      <box flexDirection="column" backgroundColor={theme.tile ?? undefined}>
        <box height={1} flexShrink={0} />
        <box flexDirection="column" paddingX={TILE_PADDING} paddingBottom={1}>
          <ImageStrip chips={completion.chips()} />
          <box flexDirection="row">
            <Show when={props.shell}>
              <text fg={theme.shell} flexShrink={0}>
                {"! "}
              </text>
            </Show>
            <Show when={props.messageTo}>
              {(to) => (
                <text fg={theme.accent} flexShrink={0} wrapMode="none">
                  {`@${to().name} `}
                </text>
              )}
            </Show>
            <textarea
              ref={completion.ref}
              flexGrow={1}
              focused={focused()}
              placeholder={props.placeholder}
              placeholderColor={theme.muted}
              textColor={theme.text}
              focusedTextColor={theme.text}
              backgroundColor={theme.tile ?? undefined}
              focusedBackgroundColor={theme.tile ?? undefined}
              syntaxStyle={syntaxStyle()}
              minHeight={1}
              maxHeight={6}
              keyBindings={promptKeyBindings()}
              onSubmit={() => completion.submit()}
              onPaste={completion.paste}
              onContentChange={completion.refresh}
              onCursorChange={completion.leftToken}
            />
            <Show when={completion.hint()}>
              {(hint) => (
                <text position="absolute" top={0} left={prefixWidth() + hint().left} zIndex={1} fg={theme.muted}>
                  {hint().text}
                </text>
              )}
            </Show>
          </box>
          <box height={1} />
          <box flexDirection="row" justifyContent="space-between">
            <box flexDirection="row">
              <Show when={modeWord(props.permissionMode ?? null, props.provider.modes())}>
                {(word) => (
                  <text fg={word().color} wrapMode="none">
                    {`${word().text}  `}
                  </text>
                )}
              </Show>
              <ModelLabel parts={modelLabel()} owner={props.owner} background={theme.tile ?? theme.background} />
            </box>
            <box flexDirection="row">
              <Show when={folds()}>
                <FoldHint action={completion.foldKey()} />
                <text>{settings.effort ? "  " : ""}</text>
              </Show>
              <Show when={settings.effort}>
                {(level) => (
                  <text wrapMode="none">
                    <span style={{ fg: theme.muted }}>effort </span>
                    <span style={{ fg: effortColor(level(), theme.rgb, theme.light) }}>{level()}</span>
                  </text>
                )}
              </Show>
              <Show when={settings.ultracode}>
                <text>{"  "}</text>
                <UltracodeWord frame={frame()} />
              </Show>
            </box>
          </box>
        </box>
      </box>
      <InputEdge width={props.width} ultracode={settings.ultracode} frame={frame()} />
    </box>
  )
}
