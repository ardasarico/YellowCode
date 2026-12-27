import { type ImageRenderable, NativeImagePool, resolveImageRenderProtocol } from "@opentui/core"
import { useRenderer } from "@opentui/solid"
import { createEffect, createSignal, on, onCleanup, Show, untrack } from "solid-js"
import { defineMod, type ModPaneViewProps, theme } from "yellowcode/mod"
import { duck, type Game, go, jump, newGame, pause, scoreOf, step } from "./game.ts"
import { rgb } from "./pixels.ts"
import { createScene, type Scene } from "./scene.ts"

const FRAME_MS = 16
// While the game stands still, only the cat's tail and the clouds move.
const STILL_MS = 80
// A slow frame moves the game no further than this, so that it never skips an obstacle.
const LONGEST_FRAME = 0.05
// After the game stopped by itself, keys pressed for the run do nothing for this long.
const DEAF_MS = 600
const LEAST_WIDTH = 50
const LEAST_ROWS = 9
// A cell's pixels, until the terminal tells them.
const CELL = { width: 10, height: 20 }

const digits = (score: number) => String(score).padStart(5, "0")

export default defineMod({
  settings: {
    height: { type: "number", label: "Height", min: 10, max: 30, step: 1, default: 15, unit: "rows" },
  },
  setup(mod) {
    // Kept here and not in the view, so that a run is still there when the pane comes back.
    let game: Game = newGame()
    let deafUntil = 0
    const [phase, setPhase] = createSignal(game.phase)
    const [score, setScore] = createSignal(0)
    let highest = Number(mod.storage.get("best") ?? 0) || 0
    const [best, setBest] = createSignal(highest)
    const [record, setRecord] = createSignal(false)
    const [done, setDone] = createSignal(false)
    const agent = () => mod.session.agent()?.name ?? "The agent"

    const update = (next: Game) => {
      const before = game.phase
      game = next
      setPhase(next.phase)
      setScore(scoreOf(next))
      if (next.phase !== "over" || before === "over") return
      deafUntil = Date.now() + DEAF_MS
      const reached = scoreOf(next)
      const higher = reached > highest
      setRecord(higher)
      if (!higher) return
      highest = reached
      setBest(reached)
      mod.storage.set("best", reached)
    }
    const stop = () => {
      if (game.phase !== "running") return
      deafUntil = Date.now() + DEAF_MS
      update(pause(game))
    }
    createEffect(
      on(
        () => mod.session.asking(),
        (asking) => {
          if (asking) stop()
        },
      ),
    )
    mod.events.on("turn-end", () => {
      setDone(true)
      stop()
    })

    const message = () => {
      if (phase() === "running") return ""
      if (mod.session.asking()) return `${agent()} waits for your answer · Esc closes the game`
      if (phase() === "over") return `${record() ? "New best! " : "Game over. "}Space plays again · Esc closes`
      if (phase() === "ready") return "Space jumps · ↓ ducks · Esc closes"
      if (done()) return `${agent()} is done · Space plays on · Esc closes`
      return pane.focused() ? "Paused · Space plays on · Esc closes" : "Paused · a click here and Space play on"
    }

    function View(props: ModPaneViewProps) {
      const renderer = useRenderer()
      let image: ImageRenderable | undefined
      let playable = false
      const draws = () =>
        resolveImageRenderProtocol("auto", renderer.capabilities, renderer.resolution !== null) === "kitty"
      const fits = () => props.width >= LEAST_WIDTH && props.height >= LEAST_ROWS
      const rows = () => props.height - 1
      createEffect(
        on(
          () => props.focused && fits(),
          (can) => {
            playable = can
            if (!can) stop()
          },
        ),
      )

      // A scene is made for one size and one theme.
      const [scene, setScene] = createSignal<{ scene: Scene; pool: NativeImagePool } | null>(null)
      createEffect(() => {
        const { resolution, terminalWidth, terminalHeight } = renderer
        const cell = resolution
          ? { width: resolution.width / terminalWidth, height: resolution.height / terminalHeight }
          : CELL
        const width = Math.round(props.width * cell.width)
        const height = Math.round(rows() * cell.height)
        if (!fits()) return
        const shades = {
          background: theme.background && rgb(theme.background),
          text: rgb(theme.text),
          accent: rgb(theme.accent),
        }
        const pool = new NativeImagePool({ width, height, capacity: 4 })
        setScene({ scene: createScene(width, height, shades), pool })
        onCleanup(() => {
          setScene(null)
          pool.dispose()
        })
      })

      createEffect(() => {
        const made = scene()
        if (!made) return
        const { pool, scene: picturing } = made
        const show = () => {
          const picture = pool.publishRgba(picturing.draw(game, performance.now() / 1000).bytes)
          // None while the terminal still reads the last ones; the next frame is soon.
          if (!picture) return
          if (image) image.source = picture
          picture.dispose()
        }
        let last = performance.now()
        const tick = () => {
          const now = performance.now()
          update(step(game, Math.min(LONGEST_FRAME, (now - last) / 1000), picturing.columns))
          last = now
          show()
        }
        untrack(show)
        const timer = setInterval(tick, phase() === "running" ? FRAME_MS : STILL_MS)
        onCleanup(() => clearInterval(timer))
      })

      untrack(() => props.onKey)((key) => {
        if (key.name === "escape") return pane.hide()
        const up = key.name === "space" || key.name === "up"
        if ((!up && key.name !== "down") || Date.now() < deafUntil || !playable) return
        setDone(false)
        if (game.phase !== "running") {
          if (up) update(go(game))
        } else update(up ? jump(game) : duck(game))
      })
      return (
        <Show
          when={draws()}
          fallback={
            <text fg={theme.muted}>The game needs a terminal that draws images, such as Ghostty or kitty.</text>
          }
        >
          <Show when={fits()} fallback={<text fg={theme.muted}>The game needs a larger pane: drag its edge.</text>}>
            <box flexDirection="column" width={props.width} height={props.height}>
              <box flexDirection="row" justifyContent="space-between" height={1} paddingX={1} flexShrink={0}>
                <text fg={record() && phase() === "over" ? theme.success : theme.muted} wrapMode="none">
                  {message()}
                </text>
                <text fg={theme.muted} wrapMode="none">
                  {best() > 0 ? `HI ${digits(best())}  ` : ""}
                  <span style={{ fg: theme.text }}>{digits(score())}</span>
                </text>
              </box>
              <image ref={(element) => (image = element)} fit="fill" width={props.width} height={rows()} />
            </box>
          </Show>
        </Show>
      )
    }

    const pane = mod.panes.add({
      id: "game",
      title: "Game",
      position: () => "bottom",
      size: () => mod.settings.get("height"),
      onResize: (size) => mod.settings.set("height", size),
      view: View,
    })
    mod.commands.add({
      name: "play",
      description: "Play a game while the agent works",
      run() {
        if (!mod.session.running()) setDone(false)
        pane.toggle()
      },
    })
  },
})
