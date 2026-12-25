// What went wrong last, for the notice row: something that did not happen (a model the agent refused, an agent that could not start, …). A
// new object each time, so the same text shows again.
import { createSignal } from "solid-js"

export const [controlProblem, setControlProblem] = createSignal<{ text: string } | null>(null)
