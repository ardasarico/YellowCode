import { type Ask, onceOption, appAsk } from "../agent/ask.ts"
import type { ModeRow } from "../agent/lists.ts"
import { type Handoff, moving } from "../session/handoff.ts"
import { inWords } from "../session/stops.ts"

// What a session of the provider `name` would run without asking that the one on the screen, in the mode `from`, asks
// about. `mode` is null when the provider did not say which it has.
export function widerText(name: string, mode: ModeRow | null, from: ModeRow): string {
  const runs =
    mode === null
      ? `YellowCode can't tell what ${name} asks about.`
      : mode.kind === "bypass"
        ? `${name} runs every tool without asking.`
        : `${name} would run in ${mode.label}, which asks less.`
  return `${runs} You are in ${from.label.toLowerCase()} mode.`
}

export type Move = {
  // Null: there is no chat to take along.
  handoff: Pick<Handoff, "moved" | "leftOut" | "images" | "unmoved"> | null
  from: string
  to: string
  model: string
  // See widerText.
  wider: string | null
  // What stops with the session that is left.
  stops: string[]
  // A message goes out with it.
  sends: boolean
}

function chatText({ handoff, from, to }: Move): string {
  if (!handoff) return ""
  const left = handoff.leftOut > 0 ? ` (${handoff.leftOut} left out)` : ""
  const { what, stay } = moving(handoff)
  return (
    `This chat continues in a new ${to} session. It takes ${what} along as text${left}, and tools as summaries. ` +
    `${stay ? "Images do not move. " : ""}The ${from} session stays in /resume.`
  )
}

// Asked before /resume opens a session of a provider that runs more without asking.
export const resumeAsk = (id: string, { from, to, wider }: Pick<Move, "from" | "to"> & { wider: string }): Ask =>
  appAsk("switch", {
    id: `resume-${id}`,
    title: `Open this session · ${to}`,
    target: wider,
    options: [onceOption("cancel", "deny", `Stay on ${from}`), onceOption("open", "allow", "Open anyway")],
  })

// Asked before a switch to a model of another provider that moves the conversation with a message, runs more without
// asking, or stops something. Esc stays.
export function moveAsk(id: string, move: Move): Ask {
  const { from, to, model, wider, stops } = move
  const stopped = stops.length > 0 ? `This stops ${inWords(stops)}.` : ""
  return appAsk("switch", {
    id: `move-${id}`,
    title: `Switch to ${model} · ${to}`,
    target: [wider, stopped, chatText(move)].filter(Boolean).join(" "),
    options: wider
      ? [onceOption("cancel", "deny", `Stay on ${from}`), onceOption("switch", "allow", "Switch anyway")]
      : [
          onceOption("switch", "allow", move.sends ? "Switch and send" : "Switch"),
          onceOption("cancel", "deny", "Cancel"),
        ],
  })
}
