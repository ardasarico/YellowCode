import { type Accessor, createEffect, createSignal, onCleanup } from "solid-js"
import { settings } from "../settings/settings.ts"

// For what only moves; a time that counts up goes on.
export const animated = () => settings.motion === "full"

export function useTicker(active: () => boolean, ms: number): Accessor<number> {
  const [tick, setTick] = createSignal(0)
  createEffect(() => {
    if (!active()) return
    const timer = setInterval(() => setTick((value) => value + 1), ms)
    onCleanup(() => clearInterval(timer))
  })
  return tick
}
