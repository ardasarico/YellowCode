import { type Ask, appAsk, onceOption } from "../agent/ask.ts"
import type { PeerMessage } from "./inbox.ts"

const PREFIX = "peer-"
const EVERYWHERE = "peer-everywhere-"

// A message held for the user, asked the way a permission is. Esc takes the first no, the decline.
export const peerAsk = (id: string, message: PeerMessage): Ask =>
  appAsk("message", {
    id: `${PREFIX}${id}`,
    title: `← ${message.from.title || message.from.id} · ${message.from.agent}${message.broadcast ? " · broadcast" : ""}`,
    target: message.text,
    options: [
      onceOption("run", "allow", "Run it"),
      { ...onceOption("always", "allow", "Run it, and stop asking in this session"), lasts: "session" },
      onceOption("decline", "deny", "Decline"),
    ],
  })

// A broadcast to every session on the machine, asked before it goes out, whatever the permission mode.
export const everywhereAsk = (id: string, text: string): Ask =>
  appAsk("message", {
    id: `${EVERYWHERE}${id}`,
    title: "→ every session on this machine",
    target: text,
    options: [onceOption("send", "allow", "Send"), onceOption("dont", "deny", "Don't send")],
  })

// The held message an ask is about, if it is one of ours.
export const heldOf = (askId: string): string | null =>
  askId.startsWith(PREFIX) && !askId.startsWith(EVERYWHERE) ? askId.slice(PREFIX.length) : null

export const everywhereOf = (askId: string): string | null =>
  askId.startsWith(EVERYWHERE) ? askId.slice(EVERYWHERE.length) : null
