import { CliRenderEvents, type CliRenderer } from "@opentui/core"
import { createEffect, createMemo, on, onCleanup } from "solid-js"
import type { ModAskKind, ModEvents, ModToolRef } from "../mods/api.ts"
import { emitModEvent } from "../mods/registry.ts"
import type { Ask, Session, ToolCall, TurnEnd } from "../session/types.ts"
import { asksQuestions, pendingAsk } from "./ask/ask-surface.tsx"

const STOPPED = "The agent stopped"

// What the turns since item `from` came to. An agent that went away in the middle leaves no end of a turn.
function turnEnd(session: Session, from: number, elapsedMs: number): ModEvents["turn-end"] {
  const items = session.items.slice(from).flatMap((id) => session.byId[id] ?? [])
  const turns = items.filter((item): item is TurnEnd => item.kind === "turn-end")
  const last = turns.at(-1)
  const gone = session.status === "ended"
  const said = items.findLast((item) => item.kind === "system" && item.level === "error")
  const why = said?.kind === "system" ? said.text : STOPPED
  return {
    error: last?.error ?? (gone ? why : null),
    interrupted: last?.interrupted ?? false,
    durationMs: gone ? elapsedMs : turns.reduce((sum, turn) => sum + turn.durationMs, 0),
    by: last?.by ?? "user",
  }
}

const kindOf = (ask: Ask): ModAskKind => (asksQuestions(ask) ? "question" : ask.plan ? "plan" : "permission")

const refOf = (call: ToolCall): ModToolRef => ({
  name: call.title,
  server: call.server,
  kind: call.toolKind,
  rawName: call.name,
})

// The call the ask is about, which names its tool best.
function toolOf(ask: Ask, session: Session): ModToolRef {
  const call = session.byId[ask.toolUseId]
  if (call?.kind === "tool") return refOf(call)
  return { name: ask.displayName, server: ask.server, kind: ask.toolKind, rawName: ask.toolName }
}

const onFocus = () => emitModEvent("window-focused", {})

// The last model and session the mods were told of. They outlive the App, which a provider switch starts again, and both
// are unknown for a moment while another agent starts, so a change is from the last one to the next known one.
let known: string | null = null
let knownSession: string | null = null
// The asks told of. A session that left the screen with one open shows it again when it comes back.
const asked = new WeakSet<Ask>()

// Tells the mods what happens in the session. Only what happens during a turn counts, so loading a transcript fires
// nothing.
export function useModEvents(renderer: CliRenderer, session: () => Session, model: () => string | null): void {
  const running = new Set<string>()
  // Only new items and running tools are read, so a long session costs no more than a short one.
  let seen = 0
  let last: Session | null = null
  createEffect(() => {
    const current = session()
    if (current !== last || current.items.length < seen) {
      last = current
      seen = 0
      running.clear()
    }
    for (const id of current.items.slice(seen)) {
      const item = current.byId[id]
      if (item?.kind === "tool" && item.status === "running") running.add(id)
    }
    seen = current.items.length
    for (const id of running) {
      const item = current.byId[id]
      if (item?.kind === "tool" && item.status === "running") continue
      running.delete(id)
      if (item?.kind === "tool" && item.status !== "running")
        emitModEvent("tool-done", { ...refOf(item), status: item.status })
    }
  })
  // Where the turns that run now began in the chat; a /clear empties it.
  let from = 0
  let began = 0
  createEffect(
    on(
      () => [session(), session().status] as const,
      ([current, status], previous) => {
        const before = previous?.[0] === current ? previous[1] : null
        const { length } = current.items
        if (status === "running" && before !== "running") {
          from = length
          began = Date.now()
        }
        if (before === "running" && status !== "running")
          emitModEvent("turn-end", turnEnd(current, length < from ? 0 : from, Date.now() - began))
      },
    ),
  )
  const ask = createMemo(() => pendingAsk(session()))
  createEffect(
    on(ask, (now) => {
      if (!now || asked.has(now)) return
      asked.add(now)
      const kind = kindOf(now)
      emitModEvent("ask-opened", {
        id: now.requestId,
        kind,
        tool: kind === "permission" ? toolOf(now, session()) : null,
      })
    }),
  )
  createEffect(
    on(model, (now) => {
      if (now === null) return
      // The model becoming known at start is not a change.
      if (known !== null && now !== known) emitModEvent("model-changed", { model: now })
      known = now
    }),
  )
  createEffect(
    on(
      () => session().info?.id || null,
      (now) => {
        if (now === null) return
        if (knownSession !== null && now !== knownSession) emitModEvent("session-changed", { id: now })
        knownSession = now
      },
    ),
  )
  renderer.on(CliRenderEvents.FOCUS, onFocus)
  onCleanup(() => renderer.off(CliRenderEvents.FOCUS, onFocus))
}
