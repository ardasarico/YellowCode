// The cat's coat, by the model at work: its maker's color, as YellowCode writes it, and a shade of its own for each of
// Claude's families.
import type { Inks } from "./pixels.ts"

type Rgb = readonly [red: number, green: number, blue: number]

const MASCOT: Rgb = [0xff, 0xd2, 0x3f]
const BLACK_CAT: Rgb = [0x5b, 0x60, 0x6b]
const COATS: readonly [model: RegExp, coat: Rgb][] = [
  [/opus/, [0xe0, 0x74, 0x4e]],
  [/sonnet/, [0xf2, 0xa3, 0x5e]],
  [/haiku/, [0xf3, 0xcf, 0xa2]],
  [/fable/, [0xb5, 0x4b, 0x4b]],
  [/claude/, [0xd9, 0x77, 0x57]],
  [/gpt|codex|^o\d/, [0x78, 0x9a, 0xff]],
  [/gemini|gemma/, [0x5f, 0xc3, 0xe4]],
  [/grok/, BLACK_CAT],
  [/deepseek/, [0x4d, 0x6b, 0xfe]],
  [/qwen|qwq/, [0x8b, 0x7c, 0xf6]],
  [/kimi|moonshot/, [0xd5, 0xda, 0xe3]],
  [/glm|zai/, [0x4f, 0xc4, 0x9a]],
  [/mistral|devstral|codestral|magistral/, [0xfa, 0x6b, 0x2d]],
  [/llama|muse/, [0x3f, 0x8c, 0xf0]],
  [/minimax/, [0xf0, 0x62, 0x8a]],
]
// For a model with a name that says nothing, such as "default".
const AGENTS: Readonly<Record<string, string>> = { claude: "claude", codex: "gpt", grok: "grok" }

const mix = (from: Rgb, to: Rgb, amount: number): Rgb => [
  Math.round(from[0] + (to[0] - from[0]) * amount),
  Math.round(from[1] + (to[1] - from[1]) * amount),
  Math.round(from[2] + (to[2] - from[2]) * amount),
]
const WHITE: Rgb = [0xff, 0xff, 0xff]
const DARK: Rgb = [0x24, 0x16, 0x10]

const coatOf = (name: string) => COATS.find(([model]) => model.test(name))?.[1]

export function inksOf(model: string | null, agent: string | null): Inks {
  // An id like "anthropic/claude-opus-5-6": the maker in front can tell what the name does not.
  const id = (model ?? "").toLowerCase()
  const coat = coatOf(id.split("/").at(-1) ?? "") ?? coatOf(id) ?? coatOf(AGENTS[agent ?? ""] ?? "") ?? MASCOT
  const black = coat === BLACK_CAT
  return {
    K: mix(coat, DARK, black ? 0.72 : 0.84),
    Y: coat,
    D: mix(coat, DARK, 0.2),
    L: mix(coat, WHITE, 0.4),
    C: mix(coat, WHITE, 0.8),
    P: [0xf5, 0x9c, 0x9c],
    E: [0x2e, 0x1f, 0x16],
    // The eyes. A black cat's are yellow, or they would not show.
    I: black ? MASCOT : [0x2e, 0x1f, 0x16],
    W: WHITE,
  }
}
