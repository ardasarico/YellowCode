// Notices no later session tells again; one that takes a session's place before its first message shows them too.
import type { AgentEvent } from "../agent/events.ts"
import type { SessionStore } from "../session/session.ts"

const told = new WeakMap<SessionStore, AgentEvent[]>()

export function tellOnce(store: SessionStore, notice: AgentEvent): void {
  told.set(store, [...(told.get(store) ?? []), notice])
  store.event(notice)
}

export function tellAgain(from: SessionStore, to: SessionStore): void {
  for (const notice of told.get(from) ?? []) tellOnce(to, notice)
}
