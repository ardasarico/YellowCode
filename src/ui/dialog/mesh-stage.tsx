import { type ImageRenderable, type MouseEvent, NativeImagePool } from "@opentui/core"
import { createEffect, createSignal, onCleanup, Show } from "solid-js"
import { type Loaded, loadMesh } from "../../three-d/load.ts"
import { theme } from "../../theme/theme.ts"
import { videoFile } from "../image-label.tsx"
import { type Cell, cellOf } from "../images.ts"
import { decodeTexture, FRONT, meshPaint, meshPicture, renderer } from "../mesh-picture.ts"
import { animated } from "../ticker.ts"
import { fill, PAD_X } from "./list-view.tsx"

const FRAME_MS = 16
// While it turns by itself, which it may do for as long as the view is open.
const SPIN_FRAME_MS = 33
const FALLBACK_CELL: Cell = { width: 8, height: 16 }
const TURN = Math.PI / 12
const SPIN = 0.45
const ZOOM = 1.18
const STEEPEST = Math.PI / 2 - 0.05
// How sharp a moving picture is, sharpest first. One that takes too long to draw gives way to the next.
const DETAIL = [1, 0.75, 0.5, 0.34] as const
const SLOW_MS = 15
const QUICK_MS = 5

const still = () => {}
const between = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value))

// Where the model is looked at from, and what changes it. It turns by itself until it is first touched.
export function createTurner(path: string) {
  const file = videoFile(path)
  const [found] = createSignal<Loaded | null>(file && loadMesh(path, file.key, decodeTexture))
  const [spinning, setSpinning] = createSignal(animated())
  const target = { ...FRONT }
  let wake = still
  const change = (next: Partial<typeof target>) => {
    setSpinning(false)
    Object.assign(target, next)
    target.pitch = between(target.pitch, -STEEPEST, STEEPEST)
    target.zoom = between(target.zoom, 0.4, 12)
    wake()
  }
  return {
    found,
    target,
    spinning,
    onChange: (run: () => void) => (wake = run),
    turn: (yaw: number, pitch: number) => change({ yaw: target.yaw + yaw, pitch: target.pitch + pitch }),
    step: (across: number, down: number) =>
      change({ yaw: target.yaw + across * TURN, pitch: target.pitch + down * TURN }),
    zoom: (steps: number) => change({ zoom: target.zoom * ZOOM ** steps }),
    reset: () =>
      change({ ...FRONT, yaw: FRONT.yaw + Math.round((target.yaw - FRONT.yaw) / (Math.PI * 2)) * Math.PI * 2 }),
    spin: () => {
      setSpinning((now) => !now)
      wake()
    },
  }
}
export type Turner = ReturnType<typeof createTurner>

export function MeshStage(props: { turner: Turner }) {
  let element: ImageRenderable | undefined
  const [size, setSize] = createSignal(
    { columns: 0, rows: 0 },
    { equals: (a, b) => a.columns === b.columns && a.rows === b.rows },
  )

  createEffect(() => {
    const { turner } = props
    const mesh = turner.found()?.mesh
    const { columns, rows } = size()
    if (!mesh || !element || columns < 1 || rows < 1) return
    const image = element
    const cell = cellOf(image) ?? FALLBACK_CELL
    const [width, height] = [Math.round(columns * cell.width), Math.round(rows * cell.height)]
    const paint = meshPaint(fill())
    const shown = { ...turner.target }
    const pools = new Map<number, NativeImagePool>()
    let detail = 0
    let last = performance.now()
    let timer: Timer | undefined
    // Once it stands still it is drawn a last time, with smooth edges.
    let smooth = false

    const tick = () => {
      timer = undefined
      const now = performance.now()
      const seconds = Math.min(0.05, (now - last) / 1000)
      last = now
      const { target } = turner
      if (turner.spinning()) target.yaw += SPIN * seconds
      const pull = animated() ? 1 - Math.exp(-seconds * 16) : 1
      let moved = turner.spinning()
      for (const key of ["yaw", "pitch", "zoom"] as const) {
        const rest = target[key] - shown[key]
        if (Math.abs(rest) > 0.0015) moved = true
        shown[key] = Math.abs(rest) > 0.0015 ? shown[key] + rest * pull : target[key]
      }
      if (!moved && smooth) return
      if (moved) {
        const scale = DETAIL[detail] ?? 1
        const [w, h] = [Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale))]
        let pool = pools.get(scale)
        if (!pool) pools.set(scale, (pool = new NativeImagePool({ width: w, height: h, capacity: 4 })))
        const picture = pool.publishRgba(renderer.draw(mesh, shown, paint, w, h))
        // None while the terminal still reads the last ones.
        if (picture) image.source = picture
        picture?.dispose()
        const took = performance.now() - now
        if (took > SLOW_MS && detail < DETAIL.length - 1) detail++
        else if (took < QUICK_MS && detail > 0) detail--
        smooth = false
      } else {
        const picture = meshPicture(mesh, shown, paint, width, height)
        image.source = picture
        picture.dispose()
        smooth = true
      }
      timer = setTimeout(tick, Math.max(1, (turner.spinning() ? SPIN_FRAME_MS : FRAME_MS) - (performance.now() - now)))
    }
    const wake = () => {
      if (timer) return
      last = performance.now() - FRAME_MS
      timer = setTimeout(tick, 0)
    }
    turner.onChange(wake)
    wake()
    onCleanup(() => {
      turner.onChange(still)
      clearTimeout(timer)
      for (const pool of pools.values()) pool.dispose()
    })
  })

  let from: { x: number; y: number } | null = null
  const drag = (event: MouseEvent) => {
    event.preventDefault()
    if (from) {
      const cell = (element && cellOf(element)) ?? FALLBACK_CELL
      // A drag over the height of the picture turns the model halfway around.
      const whole = Math.max(1, size().rows * cell.height)
      props.turner.turn(
        (((event.x - from.x) * cell.width) / whole) * Math.PI,
        (((event.y - from.y) * cell.height) / whole) * Math.PI,
      )
    }
    from = { x: event.x, y: event.y }
  }

  return (
    <Show
      when={props.turner.found()?.mesh}
      fallback={
        <box flexGrow={1} paddingX={PAD_X} justifyContent="center" alignItems="center">
          <text fg={theme.text}>This model can't be shown here</text>
          <text fg={theme.panelMuted}>
            {`The file ${props.turner.found()?.problem ?? "is not there"}. YellowCode shows STL, OBJ and GLB files.`}
          </text>
        </box>
      }
    >
      <box
        flexGrow={1}
        flexDirection="column"
        paddingX={PAD_X}
        onMouseDown={(event) => {
          event.preventDefault()
          from = { x: event.x, y: event.y }
        }}
        onMouseDrag={drag}
        onMouseDragEnd={() => (from = null)}
        onMouseScroll={(event) => {
          const direction = event.scroll?.direction
          if (direction === "up" || direction === "down") props.turner.zoom(direction === "up" ? 1 : -1)
        }}
      >
        <image
          ref={(image) => (element = image)}
          fit="fill"
          flexGrow={1}
          onSizeChange={function () {
            setSize({ columns: this.width, rows: this.height })
          }}
        />
      </box>
    </Show>
  )
}
