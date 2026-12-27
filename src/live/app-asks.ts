// The asks YellowCode opens in the chat itself, such as the one about the project's MCP servers: each goes into a store,
// and the user's answer goes back to whoever asked.
import { createEffect, createRoot } from "solid-js"
import type { Ask, AskOutcome, AskReply } from "../agent/ask.ts"
import type { AskId } from "../agent/ids.ts"
import type { SessionStore } from "../session/session.ts"

type Open = { store: SessionStore; ask: Ask; answered(reply: AskReply): void }

const allows = ({ options }: Ask, reply: AskReply): boolean =>
  reply.type === "option" && options.some(({ id, effect }) => id === reply.option && effect === "allow")

function outcomeOf(ask: Ask, reply: AskReply): AskOutcome {
  if (allows(ask, reply)) return { status: "allowed" }
  if (ask.escCloses && reply.type !== "option") return { status: "cancelled" }
  return { status: "denied", said: "", why: "declined", note: "" }
}

export function createAppAsks() {
  const asks = new Map<AskId, Open>()

  function open(store: SessionStore, ask: Ask, answered: (reply: AskReply) => void): void {
    asks.set(ask.id, { store, ask, answered })
    store.event({ type: "ask.open", ask, at: Date.now() })
  }

  return {
    open,
    // True when the user let it. An agent that goes away takes the question off the screen, which is a no.
    confirm: (store: SessionStore, ask: Ask): Promise<boolean> =>
      new Promise((resolve) => {
        open(store, ask, (reply) => resolve(allows(ask, reply)))
        createRoot((dispose) => {
          createEffect(() => {
            const item = store.state.byId[`ask-${ask.id}`]
            if (item?.kind === "ask" && item.status === "pending") return
            dispose()
            if (asks.delete(ask.id)) resolve(false)
          })
        })
      }),
    // For one whose session left the screen: nobody can answer it any more.
    forget: (id: AskId): void => void asks.delete(id),
    // False for an ask that is not one of these.
    answer(id: AskId, reply: AskReply): boolean {
      const known = asks.get(id)
      if (!known) return false
      asks.delete(id)
      known.store.event({ type: "ask.close", id, outcome: outcomeOf(known.ask, reply), at: Date.now() })
      known.answered(reply)
      return true
    },
  }
}

export type AppAsks = ReturnType<typeof createAppAsks>
