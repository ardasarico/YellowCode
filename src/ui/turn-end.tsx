import { overridable } from "../mods/overridable.tsx"
import { NativeImage } from "@opentui/core"
import { readFileSync } from "node:fs"
import clawdPng from "../../assets/claude-clawd.png" with { type: "file" }
import codexPng from "../../assets/codex-mark.png" with { type: "file" }
import ocDarkPng from "../../assets/opencode-mark-dark.png" with { type: "file" }
import ocLightPng from "../../assets/opencode-mark-light.png" with { type: "file" }
import { createContext, createSignal, Match, Show, Switch, useContext } from "solid-js"
import type { Totals } from "../changes/changed-file.ts"
import type { TurnEnd } from "../session/types.ts"
import { theme } from "../theme/theme.ts"
import { PawMark } from "./figures.tsx"
import { Counts } from "./changes/file-row.tsx"
import { countText } from "./changes/rows.ts"
import { formatClock, formatDuration, plural } from "./format.ts"
import { cut } from "../text.ts"
import { blank, drawsMarks, onBackground, trackImage } from "./images.ts"

// Each mark belongs to the agent's maker and is shown only to say which agent answered. YellowCode is not a product of
// Anthropic, OpenAI or opencode.
const asset = (path: string) => NativeImage.decode(readFileSync(path))
const CLAWD = asset(clawdPng)
const CODEX = asset(codexPng)
const MARKS: Record<string, { dark: NativeImage; light: NativeImage }> = {
  claude: { dark: CLAWD, light: CLAWD },
  codex: { dark: CODEX, light: CODEX },
  opencode: { dark: asset(ocDarkPng), light: asset(ocLightPng) },
}

// The id of the agent whose chat this is.
export const AgentOfChat = createContext<() => string>()

// `waiting` counts the background agents still running after the latest turn and `shells` names its background shells
// still running; the agent goes on when they finish.
// `changed` is what the turn did to files, which a click opens.
export type TurnEndRowProps = {
  parts: TurnEnd[]
  waiting: number
  shells?: readonly string[]
  changed?: Totals
  onChanges?: () => void
}

const counted = (count: number, word: string) => `${count} background ${word}${count === 1 ? "" : "s"}`

function waitingText(agents: number, shells: readonly string[]): string {
  const parts = [agents > 0 ? counted(agents, "agent") : "", shells.length > 0 ? counted(shells.length, "shell") : ""]
  const names = shells.length > 0 ? ` · ${shells.join(", ")}` : ""
  return `waiting for ${parts.filter(Boolean).join(" and ")}${names}`
}

function TurnEndRowBase(props: TurnEndRowProps) {
  const [full, setWidth] = createSignal(0)
  const changed = () => (props.changed && props.changed.files > 0 ? props.changed : undefined)
  const changedWidth = () => {
    const now = changed()
    return now ? Bun.stringWidth(` · ${plural(now.files, "file")}${countText(now.plus, now.minus)} ›`) : 0
  }
  // For the text before the changes.
  const width = () => Math.max(0, full() - changedWidth())
  const last = () => props.parts.at(-1)
  const duration = () => formatDuration(props.parts.reduce((sum, part) => sum + part.durationMs, 0))
  const clock = () => formatClock(last()?.endedAt ?? 0)
  const errorSuffix = () => {
    const retries = last()?.retries ?? 0
    return `${retries > 0 ? ` · after ${retries} ${retries === 1 ? "retry" : "retries"}` : ""} · ${duration()}`
  }
  const agent = useContext(AgentOfChat)
  const mark = () => {
    const marks = MARKS[agent?.() ?? ""]
    if (!marks) return null
    const { r, g, b } = theme.canvas
    return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.5 ? marks.light : marks.dark
  }
  const error = () => {
    const part = last()
    return part && !part.interrupted && part.error ? (part.error.split("\n")[0] ?? "") : null
  }

  return (
    <box
      flexDirection="row"
      onSizeChange={function () {
        setWidth(this.width)
      }}
    >
      <Switch
        fallback={
          <box flexDirection="row" gap={1}>
            <Show when={drawsMarks()} fallback={<text fg={theme.success}>✓</text>}>
              <Show when={mark()}>
                {(image) => (
                  <Show when={!blank()} fallback={<box width={2} height={1} flexShrink={0} />}>
                    <image
                      ref={trackImage}
                      source={onBackground(image(), theme.background)}
                      width={2}
                      height={1}
                      flexShrink={0}
                    />
                  </Show>
                )}
              </Show>
            </Show>
            <text fg={theme.text}>{`done in ${duration()} · ${clock()}`}</text>
          </box>
        }
      >
        <Match when={last()?.interrupted}>
          <text fg={theme.warning}>{`interrupted after ${duration()} · ${clock()}`}</text>
        </Match>
        <Match when={!last()?.error && (props.waiting > 0 || (props.shells?.length ?? 0) > 0)}>
          <box flexDirection="row">
            <PawMark />
            <text fg={theme.accent} wrapMode="none">
              {` ${cut(waitingText(props.waiting, props.shells ?? []), Math.max(1, width() - 3))}`}
            </text>
          </box>
        </Match>
        <Match when={error()}>
          {(message) => (
            <text fg={theme.error} wrapMode="none">
              {cut(`✗ ${message()}`, width() - errorSuffix().length) + errorSuffix()}
            </text>
          )}
        </Match>
      </Switch>
      <Show when={changed()}>
        {(now) => (
          <text wrapMode="none" flexShrink={0} onMouseDown={() => props.onChanges?.()}>
            <span style={{ fg: theme.muted }}> · </span>
            <span style={{ fg: theme.text }}>{plural(now().files, "file")}</span>
            <Counts plus={now().plus} minus={now().minus} />
            <span style={{ fg: theme.accent }}> ›</span>
          </text>
        )}
      </Show>
    </box>
  )
}

export const TurnEndRow = overridable("turn-end", TurnEndRowBase, {
  read: (props) => ({
    get turns() {
      return props.parts.map((turn) => ({
        durationMs: turn.durationMs,
        inputTokens: turn.inputTokens,
        outputTokens: turn.outputTokens,
        costUsd: turn.costUsd,
        error: turn.error,
        retries: turn.retries,
        interrupted: turn.interrupted,
        endedAt: turn.endedAt,
      }))
    },
    get waiting() {
      return props.waiting
    },
  }),
  change: (props) => props,
})
