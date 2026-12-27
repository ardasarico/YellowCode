import { type Accessor, createEffect, createMemo, createSignal, onCleanup } from "solid-js"

// `since`: when it began, for one that is active before this is first shown.
export function useElapsedSeconds(active: () => boolean, since?: () => number | undefined): Accessor<number> {
  const [seconds, setSeconds] = createSignal(0)
  // Only a change of the flag itself restarts the count, not a change in whatever it is computed from.
  const isActive = createMemo(active)
  let first = true
  createEffect(() => {
    const start = (first && since?.()) || Date.now()
    first = false
    if (!isActive()) return
    const count = () => setSeconds(Math.floor((Date.now() - start) / 1000))
    count()
    const timer = setInterval(count, 250)
    onCleanup(() => clearInterval(timer))
  })
  return seconds
}
