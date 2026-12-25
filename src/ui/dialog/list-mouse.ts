import type { MouseEvent } from "@opentui/core"
import { useRenderer } from "@opentui/solid"
import { type Accessor, createEffect, createSignal, on, untrack } from "solid-js"

const ENTER = {
  name: "return",
  sequence: "\r",
  raw: "\r",
  ctrl: false,
  meta: false,
  shift: false,
  option: false,
  number: false,
  eventType: "press" as const,
  source: "raw" as const,
}

// The mouse in a list. The wheel scrolls it and leaves the selection where it is. A click on a row that is not selected
// selects it; one on the selected row is Enter.
export function useListMouse(list: {
  selected: Accessor<string | undefined>
  // Undefined where the rows are only shown.
  pick: Accessor<((id: string) => void) | undefined>
  count: Accessor<number>
  rows: Accessor<number>
  // The lines in view.
  view: () => { start: number; end: number }
  // What brings the list back to its selection when it changes, besides the selection itself.
  reset: Accessor<unknown>
}) {
  const renderer = useRenderer()
  const [wheeled, setWheeled] = createSignal<number>()
  createEffect(on([list.selected, list.reset, list.count], () => setWheeled(undefined), { defer: true }))
  return {
    // The line the wheel brought into view.
    wheeled,
    wheel: (event: MouseEvent): void => {
      const direction = event.scroll?.direction
      if ((direction !== "up" && direction !== "down") || list.count() <= list.rows()) return
      event.stopPropagation()
      const { start, end } = untrack(list.view)
      setWheeled(direction === "up" ? Math.max(0, start - 1) : Math.min(list.count() - 1, end))
    },
    click: (event: MouseEvent, id: string): void => {
      const pick = list.pick()
      if (!pick || event.button !== 0) return
      event.preventDefault()
      event.stopPropagation()
      if (id === list.selected()) renderer.keyInput.processParsedKey(ENTER)
      else pick(id)
    },
  }
}
