// /model and Shift+←→ read the other added providers' models from the catalog, and start one of them with the
// conversation so far.
import type { AgentKindId, ModelRef } from "../agent/ids.ts"
import { log } from "../log/log.ts"
import { errorText } from "../errors.ts"
import { effortsFor, listedRows, rowIn } from "../models/listed.ts"
import { moveAsk, widerText } from "../models/move.ts"
import { settings } from "../settings/settings.ts"
import { buildHandoff, handoffBudget } from "../session/handoff.ts"
import { leaving, movedTo } from "../session/moved.ts"
import { setControlProblem } from "../session/problem.ts"
import { runningShellCount } from "../session/shells.ts"
import { itemsOf } from "../session/walk.ts"
import type { ChildState } from "../subagents/children.ts"
import type { Definition } from "../subagents/definitions.ts"
import { modelName, plural } from "../ui/format.ts"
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

// What a chat is cut to for a model whose context window nobody told. Few have a smaller one.
const CAREFUL_WINDOW = 128_000
const windowOf = (id: AgentKindId, model: ModelRef) => rowIn(id, model)?.window ?? CAREFUL_WINDOW

// An idle one holds no work, as for /fork.
const WORKING = new Set<ChildState>(["queued", "running"])

// What ends with the session, in the user's words.
function stopsWith({ store, subagents }: Live): string[] {
  const { state } = store
  const commands = itemsOf(state, "tool").filter((tool) => tool.local && tool.status === "running").length
  const shells = runningShellCount(state)
  const agents =
    subagents.list().filter((child) => WORKING.has(child.state)).length +
    Object.values(state.tasks).filter(
      ({ kind, parentId, state: now }) => kind === "agent" && !parentId && now === "running",
    ).length
  return [
    ...(commands > 0 ? [`the running ! ${commands === 1 ? "command" : "commands"}`] : []),
    ...(shells > 0 ? [plural(shells, "background shell")] : []),
    ...(agents > 0 ? [plural(agents, "subagent")] : []),
  ]
}

export function createModelSource(deps: {
  cwd: string
  live: () => Live
  asks: AppAsks
  switcher: Pick<Switch, "startNew" | "giveBack" | "working">
  sends: Pick<Sends, "carry">
  knobs: Pick<Knobs, "keepMode" | "keepPicked" | "across">
  runnerById: (id: AgentKindId) => Runner | undefined
  nameOf: (id: AgentKindId) => string
  added: ModelSource["added"]
  ensure: ModelSource["ensure"]
  definitions: () => Definition[]
  // Reads what of a long saved conversation is not in the chat yet.
  whole: () => Promise<void>
}): ModelSource {
  const { live, asks, switcher, sends, knobs, definitions } = deps
  const waits = (id: AgentKindId) => `switch to ${deps.nameOf(id)}`

  async function agree(
    id: AgentKindId,
    model: ModelRef,
    { sends: first, talked }: { sends: boolean; talked: boolean },
  ): Promise<{ wider: boolean } | null> {
    const old = live()
    const to = deps.nameOf(id)
    const from = old.runner.kind.name
    const label = labelOf(id, model)
    if (handoffBudget(windowOf(id, model)) === 0) {
      setControlProblem({ text: `${label}'s context window is too small for this chat` })
      return null
    }
    const [across] = await Promise.all([knobs.across(old, id), deps.whole()])
    if (live() !== old || switcher.working(waits(id))) return null
    const wider = across?.wider ? widerText(to, across.mode, across.from) : null
    const stops = stopsWith(old)
    if ((first && talked) || wider !== null || stops.length > 0) {
      const handoff = talked ? buildHandoff(old.store.state, windowOf(id, model), deps.cwd) : null
      const ask = moveAsk(crypto.randomUUID(), { handoff, from, to, model: label, wider, stops, sends: first })
      if (!(await asks.confirm(old.store, ask))) return null
    }
    return { wider: wider !== null }
  }

  return {
    added: () => deps.added().map(({ id, name }) => ({ id, name, shortName: deps.runnerById(id)?.kind.shortName })),
    listed: listedRows,
    ensure: deps.ensure,
    agents: () => definitions().filter((one) => one.active),
    defined: () => definitions().length,
    busy: (id) => switcher.working(waits(id)),
    agree: (id, model, how) =>
      agree(id, model, how).catch((error: unknown) => {
        log.error(`cannot switch to ${id}`, error)
        setControlProblem({ text: `Couldn't switch to ${deps.nameOf(id)}: ${errorText(error)}` })
        return null
      }),
    start: (id, model, first, { wider }) => {
      const runner = deps.runnerById(id)
      if (!runner) {
        if (first) switcher.giveBack(first)
        return
      }
      const old = live()
      const { name } = runner.kind
      switcher
        .startNew(runner, {
          waits: waits(id),
          model,
          // The level the session had, where the new model has it.
          ...(effortsFor(id, model)?.some((level) => level.id === settings.effort) && {
            picked: { effort: settings.effort },
          }),
          first,
          inherit: (next) => knobs.keepMode(old, next, wider),
          ready: ({ store }) => {
            knobs.keepPicked(id, model)
            const { moved, from } = leaving(old.store.state, old.runner.kind.name)
            if (moved.ids.length === 0) return
            const between = { from, to: name }
            const chat = { items: moved.ids, byId: moved.byId, rewound: null }
            const handoff = buildHandoff(chat, windowOf(id, model), deps.cwd, undefined, between)
            store.moveIn(movedTo(moved, handoff.line, between))
            sends.carry({ store, handoff })
          },
        })
        .catch((error: unknown) => log.error(`cannot start ${id}`, error))
    },
  }
}
