import { type MouseEvent, type OptimizedBuffer, parseKeypress, TextAttributes } from "@opentui/core"
import { useRenderer, useTerminalDimensions } from "@opentui/solid"
import { createEffect, createSignal, type JSX, onCleanup, onMount, Show } from "solid-js"
import { theme } from "../../theme/theme.ts"
import { cover, scrim, seenThrough } from "../images.ts"
import { DimmedImages } from "./dimmed-images.tsx"
import { fill, PAD_X } from "./list-view.tsx"

type Rect = { x: number; y: number; width: number; height: number }

const MARGIN = 0.03

// The rectangle a full-screen viewer takes, a small margin in from the terminal edge.
export function useViewPanel(): () => Rect {
  const dimensions = useTerminalDimensions()
  return () => {
    const { width, height } = dimensions()
    const gapX = Math.max(1, Math.round(width * MARGIN))
    const gapY = Math.max(1, Math.round(height * MARGIN))
    return { x: gapX, y: gapY, width: width - 2 * gapX, height: height - 2 * gapY }
  }
}

// The panels on the screen, the lowest first: a dialog over another one must not show the images that one hides.
const [panels, setPanels] = createSignal<(() => Rect)[]>([])

// Without a dim the panel is framed instead, on its padding cells. One box with a border would cover the whole panel, and
// no image or video under a box is drawn.
function Border(props: { panel: Rect }) {
  const row = (left: string, right: string) => `${left}${"─".repeat(Math.max(0, props.panel.width - 2))}${right}`
  const right = () => props.panel.x + props.panel.width - 1
  const bottom = () => props.panel.y + props.panel.height - 1
  const Side = (side: { left: number }) => (
    <box
      position="absolute"
      top={props.panel.y + 1}
      left={side.left}
      zIndex={12}
      width={1}
      height={Math.max(0, props.panel.height - 2)}
      border={["left"]}
      borderColor={theme.panelMuted}
    />
  )
  const Edge = (edge: { top: number; text: string }) => (
    <text position="absolute" top={edge.top} left={props.panel.x} zIndex={12} wrapMode="none" fg={theme.panelMuted}>
      {edge.text}
    </text>
  )
  return (
    <>
      <Edge top={props.panel.y} text={row("┌", "┐")} />
      <Side left={props.panel.x} />
      <Side left={right()} />
      <Edge top={bottom()} text={row("└", "┘")} />
    </>
  )
}

// A panel over the dimmed app.
export function Frame(props: { panel: Rect; children: JSX.Element }) {
  const renderer = useRenderer()
  onMount(() => onCleanup(cover()))
  const own = () => props.panel
  setPanels((all) => [...all, own])
  onCleanup(() => setPanels((all) => all.filter((panel) => panel !== own)))
  const upToOwn = () => panels().slice(0, panels().indexOf(own) + 1)

  // With no colors to blend with, the cells around the panel are set faint, so the terminal fades them itself.
  const faint = (buffer: OptimizedBuffer) => {
    const { attributes } = buffer.buffers
    const { x, y, width, height } = props.panel
    for (let row = 0; row < buffer.height; row++) {
      for (let column = 0; column < buffer.width; column++) {
        const index = row * buffer.width + column
        if (column < x || column >= x + width || row < y || row >= y + height)
          attributes[index] = (attributes[index] ?? 0) | TextAttributes.DIM
      }
    }
  }
  // Every panel has "esc" at the right end of its first row. A click there is the key, which each one takes its own way.
  const pressEsc = (event: MouseEvent) => {
    const { x, y, width } = props.panel
    const right = x + width - PAD_X
    if (event.y !== y + 1 || event.x < right - "esc".length || event.x >= right) return
    const key = parseKeypress("\x1B")
    if (!key) return
    event.preventDefault()
    renderer.keyInput.processParsedKey(key)
  }
  createEffect(() => {
    if (theme.dim || seenThrough() > 0) return
    renderer.addPostProcessFn(faint)
    onCleanup(() => renderer.removePostProcessFn(faint))
  })

  return (
    <>
      <box
        position="absolute"
        top={0}
        left={0}
        width="100%"
        height="100%"
        zIndex={10}
        backgroundColor={theme.dim ? scrim() : undefined}
      />
      <Show when={theme.dim}>
        <DimmedImages panels={upToOwn().map((panel) => panel())} />
      </Show>
      <box
        position="absolute"
        top={props.panel.y}
        left={props.panel.x}
        zIndex={11}
        width={props.panel.width}
        height={props.panel.height}
        paddingTop={1}
        paddingBottom={1}
        flexDirection="column"
        backgroundColor={fill()}
        onMouseDown={pressEsc}
      >
        {props.children}
      </box>
      <Show when={!theme.dim || seenThrough() > 0}>
        <Border panel={props.panel} />
      </Show>
    </>
  )
}
