import { NativeImage, type RGBA, TextAttributes } from "@opentui/core"
import { readFileSync } from "node:fs"
import { Show } from "solid-js"
import clawdPng from "../../assets/claude-clawd.png" with { type: "file" }
import codexPng from "../../assets/codex-mark.png" with { type: "file" }
import copilotDarkPng from "../../assets/copilot-mark-dark.png" with { type: "file" }
import copilotLightPng from "../../assets/copilot-mark-light.png" with { type: "file" }
import fxPng from "../../assets/fx-mark.png" with { type: "file" }
import grokDarkPng from "../../assets/grok-mark-dark.png" with { type: "file" }
import grokLightPng from "../../assets/grok-mark-light.png" with { type: "file" }
import ocDarkPng from "../../assets/opencode-mark-dark.png" with { type: "file" }
import ocLightPng from "../../assets/opencode-mark-light.png" with { type: "file" }
import piPng from "../../assets/pi-mark.png" with { type: "file" }
import type { AgentKindId } from "../agent/ids.ts"
import { cut } from "../text.ts"
import { NO_COLOR } from "../theme/no-color.ts"
import { theme } from "../theme/theme.ts"
import { agentColor } from "./agent-color.ts"
import { modelName } from "./format.ts"
import { blank, drawsMarks, onBackground, trackImage } from "./images.ts"

// Each mark belongs to the provider's maker and is shown only to say which provider answers. YellowCode is not a
// product of any of them.
const asset = (path: string) => NativeImage.decode(readFileSync(path))
const same = (path: string) => {
  const image = asset(path)
  return { dark: image, light: image }
}
const MARKS: Record<string, { dark: NativeImage; light: NativeImage }> = {
  claude: same(clawdPng),
  codex: same(codexPng),
  opencode: { dark: asset(ocDarkPng), light: asset(ocLightPng) },
  pi: same(piPng),
  copilot: { dark: asset(copilotDarkPng), light: asset(copilotLightPng) },
  grok: { dark: asset(grokDarkPng), light: asset(grokLightPng) },
  fx: same(fxPng),
}

const MARK_WIDTH = 2

// Whether the provider's mark is drawn: it has colors of its own, so not under NO_COLOR.
export const hasMark = (provider: AgentKindId) => !NO_COLOR && drawsMarks() && MARKS[provider] !== undefined

// Only for where `hasMark` is true.
export function ProviderMark(props: { provider: AgentKindId; background: RGBA | null }) {
  const mark = () => {
    const marks = MARKS[props.provider]
    if (!marks) return null
    const { r, g, b } = theme.canvas
    return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.5 ? marks.light : marks.dark
  }
  return (
    <Show when={mark()}>
      {(image) => (
        <Show when={!blank()} fallback={<box width={MARK_WIDTH} height={1} flexShrink={0} />}>
          <image
            ref={trackImage}
            source={onBackground(image(), props.background)}
            width={MARK_WIDTH}
            height={1}
            flexShrink={0}
          />
        </Show>
      )}
    </Show>
  )
}

// `switching`: the next message goes to another provider than the one that runs.
export type ModelOwner = { id: AgentKindId; name: string; switching: boolean }

export type ModelLabelParts = { mark: boolean; model: string; name: string; width: number }

// The model with its provider's mark. The provider's name comes after it while switching to it, and where no mark can
// be drawn; it goes first when `nameRoom` is too narrow, then the mark, and the model is cut last.
export function modelLabelParts(
  model: string | null,
  owner: ModelOwner | undefined,
  room: number,
  nameRoom = room,
): ModelLabelParts {
  if (!model) return { mark: false, model: "", name: "", width: 0 }
  const full = modelName(model)
  const drawn = owner !== undefined && hasMark(owner.id)
  const mark = drawn && MARK_WIDTH + 1 + Bun.stringWidth(full) <= room
  const shown = cut(full, room)
  const width = (mark ? MARK_WIDTH + 1 : 0) + Bun.stringWidth(shown)
  const name = owner && (owner.switching || !drawn) ? ` · ${owner.name}` : ""
  const named = width + Bun.stringWidth(name)
  return named <= nameRoom ? { mark, model: shown, name, width: named } : { mark, model: shown, name: "", width }
}

export function ModelLabel(props: { parts: ModelLabelParts; owner: ModelOwner | undefined; background: RGBA | null }) {
  return (
    <box flexDirection="row">
      <Show when={props.parts.mark}>
        <box marginRight={1} flexShrink={0}>
          <ProviderMark provider={props.owner?.id ?? ""} background={props.background} />
        </box>
      </Show>
      <text fg={agentColor(props.owner?.id ?? "")} attributes={TextAttributes.BOLD} wrapMode="none">
        {props.parts.model}
      </text>
      <Show when={props.parts.name}>
        <text fg={theme.muted} wrapMode="none">
          {props.parts.name}
        </text>
      </Show>
    </box>
  )
}
