import {
  BoxRenderable,
  type ImageRenderable,
  NativeImage,
  type Renderable,
  resolveImageRenderProtocol,
  type RGBA,
} from "@opentui/core"
import { useRenderer } from "@opentui/solid"
import { createEffect, createMemo, createSignal, on, onCleanup, Show } from "solid-js"
import { defineMod, theme } from "yellowcode/mod"
import { inksOf } from "./coat.ts"
import { createActor, FACES, type Mood, ROOM, still, THINGS } from "./actor.ts"
import { paint } from "./pixels.ts"

const STEP_MS = 50
const HAPPY_MS = 8_000
const WORRIED_MS = 3_000
const NAP_AFTER_MS = 3 * 60_000
// The last of them is the row of the line above usage, which the picture draws again, so that the cat sits on it.
const ROWS = 4
// A cell's pixels, until the terminal tells them.
const CELL = { width: 10, height: 20 }

// The color the sidebar has behind the picture. What an image leaves transparent shows the terminal's own background and
// not the cells under it, so the picture is painted on this.
function behind(element: Renderable): RGBA | null {
  for (let parent = element.parent; parent; parent = parent.parent)
    if (parent instanceof BoxRenderable && parent.backgroundColor.a > 0) return parent.backgroundColor
  return theme.background
}

type CatProps = { mood: Mood; moves: boolean; width: number; model: string | null; agent: string | null }

// The cat in a mood, drawn anew only when something in it moved.
function Cat(props: CatProps) {
  const renderer = useRenderer()
  let element: ImageRenderable | undefined
  const coat = createMemo(() => inksOf(props.model, props.agent))
  // The same cat through every mood, coat and width.
  const actor = createActor()
  createEffect(
    on([() => props.mood, () => props.moves, () => props.width, coat], ([mood, moves, columns, inks]) => {
      const { resolution, terminalWidth, terminalHeight } = renderer
      const cell = resolution
        ? { width: resolution.width / terminalWidth, height: resolution.height / terminalHeight }
        : CELL
      const width = Math.round(columns * cell.width)
      const height = Math.round(ROWS * cell.height)
      // As the terminal draws the line: through the middle of its row, two pixels thick on a sharp screen.
      const thick = Math.max(1, Math.round(cell.height / 16))
      const floor = Math.round((ROWS - 0.5) * cell.height - thick / 2)
      const scale = Math.max(1, Math.floor(floor / ROOM.height))
      const left = width - ROOM.width * scale
      const reach = Math.max(0, Math.floor(left / scale) - 1)
      let last = Date.now()
      let shown = ""
      const show = () => {
        if (!element) return
        const now = Date.now()
        // A clock that jumped, as after sleep, moves the cat no further than one slow step.
        const layers = moves ? actor.act(mood, Math.min(0.2, (now - last) / 1000), reach) : still(mood)
        last = now
        const ground = behind(element)?.toInts() ?? null
        const color = theme.frame.toInts().slice(0, 3)
        const looks = JSON.stringify([
          ground,
          color,
          layers.map(({ art, x, y, mirror, alpha = 1 }) => [
            art,
            Math.round(x * scale),
            Math.round(y * scale),
            mirror,
            Math.round(alpha * 12),
          ]),
        ])
        if (looks === shown) return
        shown = looks
        const stage = {
          width,
          height,
          scale,
          left,
          top: floor - ROOM.height * scale + scale,
          ground,
          line: { y: floor, thick, color },
        }
        const image = NativeImage.fromRgba(paint(stage, layers, inks, THINGS), width, height)
        element.source = image
        image.dispose()
      }
      show()
      if (!moves) return
      const timer = setInterval(show, STEP_MS)
      onCleanup(() => clearInterval(timer))
    }),
  )
  return (
    <image
      ref={(image) => (element = image)}
      fit="fill"
      width={props.width}
      height={ROWS}
      flexShrink={0}
      marginBottom={-1}
    />
  )
}

export default defineMod({
  settings: {
    moves: { type: "boolean", label: "Moves", default: true, note: "off keeps the cat still; its mood still changes" },
  },
  setup(mod) {
    const [now, setNow] = createSignal(Date.now())
    const [moves, setMoves] = createSignal(mod.settings.get("moves"))
    mod.settings.onChange("moves", setMoves)
    // When something last happened, which puts off the nap.
    const [active, setActive] = createSignal(Date.now())
    const [end, setEnd] = createSignal<{ at: number; mood: Mood } | null>(null)
    const [trouble, setTrouble] = createSignal(0)

    const wake = () => {
      setActive(Date.now())
      setNow(Date.now())
    }
    mod.events.on("window-focused", wake)
    mod.events.on("session-changed", () => {
      setEnd(null)
      wake()
    })
    mod.events.on("message-sent", () => {
      setEnd(null)
      wake()
    })
    mod.events.on("tool-done", ({ status }) => {
      if (status === "error") setTrouble(Date.now())
      wake()
    })
    mod.events.on("turn-end", ({ error, interrupted }) => {
      setEnd(interrupted ? null : { at: Date.now(), mood: error === null ? "happy" : "sad" })
      setTrouble(0)
      wake()
    })

    // A memo, so that the clock behind it does not start the same mood over.
    const mood = createMemo((): Mood => {
      if (mod.session.asking()) return "asking"
      if (mod.session.running()) return now() - trouble() < WORRIED_MS ? "worried" : "working"
      if (now() - active() > NAP_AFTER_MS) return "asleep"
      const last = end()
      if (last?.mood === "sad") return "sad"
      return last && now() - last.at < HAPPY_MS ? "happy" : "idle"
    })

    // The mood changes with time alone too, when a happy cat calms down or falls asleep.
    const timer = setInterval(() => setNow(Date.now()), 1000)
    mod.onDispose(() => clearInterval(timer))

    mod.sidebar.add({
      id: "cat",
      title: "Cat",
      zone: "usage",
      view: (props) => {
        const renderer = useRenderer()
        const draws =
          resolveImageRenderProtocol("auto", renderer.capabilities, renderer.resolution !== null) !== "blocks"
        return (
          <Show when={draws} fallback={<text fg={theme.muted}>{FACES[mood()]}</text>}>
            <Cat
              mood={mood()}
              moves={moves()}
              width={props.width}
              model={mod.session.model()}
              agent={mod.session.agent()?.id ?? null}
            />
          </Show>
        )
      },
    })
  },
})
