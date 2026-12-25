import type { SessionStore } from "../../../session/session.ts"
import { log } from "../../../log/log.ts"
import { errorText } from "../../../errors.ts"
import { compactWindowOf, type ProtocolMessage } from "../wire/messages.ts"
import { getContextSummaryRequest } from "../wire/outgoing.ts"
import type { Requests } from "./requests.ts"

// Live only: the size claude compacts the chat at, for the footer's meter. claude never says that it changed, so it is
// asked for with the first request to the model (the size of an account's experiment holds only from there), after a
// model switch and after the commands that set it. A failed ask leaves the meter with the model's window.
export type CompactWindow = {
  initialized(): void
  onMessage(message: ProtocolMessage): void
  // The model claude says it uses, each time it says it.
  model(id: string): void
  dispose(): void
}

// claude takes a /config in a moment after its result.
const SETTLE_MS = 300
const SETTERS = new Set(["autocompact", "config"])

export function createCompactWindow(options: { requests: Requests; session: SessionStore }): CompactWindow {
  const { requests, session } = options
  let started = false
  let current: string | null = null
  // Only the last ask's answer counts.
  let asks = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  let disposed = false

  const ask = () => {
    const mine = ++asks
    const tell = (tokens: number | null) => {
      if (!disposed && mine === asks) session.event({ type: "context.compactWindow", tokens, at: Date.now() })
    }
    requests.send(getContextSummaryRequest, undefined, { quiet: true }).then(
      (reply) => tell(compactWindowOf(reply)),
      (error: unknown) => {
        log.debug("claude's compaction size is not known", errorText(error))
        tell(null)
      },
    )
  }

  const changed = () => {
    if (!started || disposed) return
    clearTimeout(timer)
    timer = setTimeout(ask, SETTLE_MS)
  }

  return {
    initialized() {},
    onMessage(message) {
      if (message.type === "system" && message.subtype === "status" && message.status === "requesting") {
        if (started) return
        started = true
        ask()
      } else if (message.type === "result" && SETTERS.has(message.local_command ?? "")) changed()
    },
    model(id) {
      const switched = current !== null && current !== id
      current = id
      if (switched) changed()
    },
    dispose() {
      disposed = true
      clearTimeout(timer)
    },
  }
}
