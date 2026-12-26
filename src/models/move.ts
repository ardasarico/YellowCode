import { type Ask, onceOption, appAsk } from "../agent/ask.ts"
import type { Handoff } from "../session/handoff.ts"

const messages = (count: number) => `${count} ${count === 1 ? "message" : "messages"}`

// "6 messages and 2 images", and whether images stay behind with none going along.
function moving(handoff: Handoff): { what: string; stay: boolean } {
  const count = handoff.images.length
  const images = count === 0 ? "" : ` and ${count} ${count === 1 ? "image" : "images"}`
  return { what: `${messages(handoff.moved)}${images}`, stay: count === 0 && handoff.unmoved > 0 }
}

// The chat row in the new session.
export function movedNote(handoff: Handoff, from: string): string {
  const left = handoff.leftOut > 0 ? [`${handoff.leftOut} left out`] : []
  const { what, stay } = moving(handoff)
  const tools = `${stay ? "images did not move, " : ""}tools went as summaries`
  return [`Moved ${what} from ${from}`, ...left, tools].join(" · ")
}

// Asked before a message on a model of another provider moves the conversation. Esc cancels.
export function moveAsk(id: string, handoff: Handoff, from: string, to: string, model: string): Ask {
  const left = handoff.leftOut > 0 ? ` (${handoff.leftOut} left out)` : ""
  const { what, stay } = moving(handoff)
  return appAsk("switch", {
    id: `move-${id}`,
    title: `Switch to ${model} · ${to}`,
    target:
      `This chat continues in a new ${to} session. It takes ${what} along as text${left}, and tools as summaries. ` +
      `${stay ? "Images do not move. " : ""}The ${from} session stays in /resume.`,
    options: [onceOption("switch", "allow", "Switch and send"), onceOption("cancel", "deny", "Cancel")],
  })
}
