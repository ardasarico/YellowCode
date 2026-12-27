// /model and Shift+←→ read the other added providers' models from the catalog, and start one of them with the
// conversation so far.
import type { AgentKindId, ModelRef } from "../agent/ids.ts"
import { log } from "../log/log.ts"
import { effortsFor, listedRows, rowIn } from "../models/listed.ts"
import { moveAsk, movedNote } from "../models/move.ts"
import { settings } from "../settings/settings.ts"
import { buildHandoff, handoffBudget } from "../session/handoff.ts"
import type { Definition } from "../subagents/definitions.ts"
import { modelName } from "../ui/format.ts"
import type { AppAsks } from "./app-asks.ts"
import type { Knobs } from "./knobs.ts"
import type { Live, Runner } from "./live.ts"
import type { Sends } from "./send.ts"
import type { Switch } from "./switch.ts"
import type { ModelSource } from "../ui/models.ts"

// A Claude alias row is labelled by its alias; the model it resolves to reads as the info line shows it.
const labelOf = (id: AgentKindId, model: ModelRef) => {
  const row = rowIn(id, model)
  return row?.resolves ? modelName(row.resolves) : (row?.label ?? model.id)
}

export function createModelSource(deps: {
  cwd: string
  live: () => Live
  asks: AppAsks
  switcher: Pick<Switch, "startNew" | "giveBack">
  sends: Pick<Sends, "carry" | "carriedBy">
  knobs: Pick<Knobs, "keepMode" | "keepPicked">
  runnerById: (id: AgentKindId) => Runner | undefined
  nameOf: (id: AgentKindId) => string
  added: ModelSource["added"]
  ensure: ModelSource["ensure"]
  definitions: () => Definition[]
}): ModelSource {
  const { live, asks, switcher, sends, knobs, definitions } = deps
  return {
    added: () => deps.added().map(({ id, name }) => ({ id, name, shortName: deps.runnerById(id)?.kind.shortName })),
    listed: listedRows,
    ensure: deps.ensure,
    agents: () => definitions().filter((one) => one.active),
    defined: () => definitions().length,
    carry: (id, model) => {
      const window = rowIn(id, model)?.window
      const label = labelOf(id, model)
      if (!window) return { ok: false, problem: `${label} has no known context window, so the chat stays here` }
      if (handoffBudget(window) === 0)
        return { ok: false, problem: `${label}'s context window is too small for this chat` }
      return { ok: true, handoff: buildHandoff(live().store.state, window, deps.cwd) }
    },
    confirm: (id, model, handoff) =>
      asks.confirm(
        live().store,
        moveAsk(crypto.randomUUID(), handoff, live().runner.kind.name, deps.nameOf(id), labelOf(id, model)),
      ),
    start: (id, model, first, handoff) => {
      const runner = deps.runnerById(id)
      if (!runner) {
        if (first) switcher.giveBack(first)
        return
      }
      const old = live()
      // A session left before its first message hands on the conversation it was given.
      const carried = handoff ?? sends.carriedBy(old.store)
      const said = handoff ? movedNote(handoff, old.runner.kind.name) : "The moved chat came along"
      switcher
        .startNew(runner, {
          waits: `switch to ${runner.kind.name}`,
          model,
          // The level the session had, where the new model has it.
          ...(effortsFor(id, model)?.some((level) => level.id === settings.effort) && {
            picked: { effort: settings.effort },
          }),
          first,
          inherit: (next) => knobs.keepMode(old, next),
          ready: ({ store }) => {
            knobs.keepPicked(id, model)
            if (!carried) return
            sends.carry({ store, handoff: carried })
            store.event({ type: "notice", level: "info", text: said, at: Date.now() })
          },
        })
        .catch((error: unknown) => log.error(`cannot start ${id}`, error))
    },
  }
}
