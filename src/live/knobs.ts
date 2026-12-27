// The model, effort and mode picked in a session: they go to its agent, and to the session that takes its place, and the
// project keeps them for the next start.
import type { Agent, StartOptions } from "../agent/agent.ts"
import type { AgentKindId, ModeId, ModelRef, Outcome } from "../agent/ids.ts"
import type { ModeRow } from "../agent/lists.ts"
import { keepLastModel, settings } from "../settings/settings.ts"
import { keepUsed } from "../settings/project-last.ts"
import { type Across, keptAcross, modeNow } from "./keep.ts"
import type { Live } from "./live.ts"
import type { Knob, NewSession, Switch } from "./switch.ts"
import type { KnobActions } from "../ui/models.ts"

type Picks = Partial<Pick<StartOptions, "model" | "mode" | "effort" | "extraEffort">>

export function createKnobs(deps: {
  cwd: string
  live: () => Live
  switcher: () => Pick<Switch, "picked">
  // The command line named the model, which is for that run: later starts open on it only once the user picked one in
  // the app.
  named: boolean
  // The modes a session of the provider can start in.
  modesOf: (id: AgentKindId) => Promise<ModeRow[]>
}) {
  const { cwd, live } = deps
  let named = deps.named
  // What was picked in a session, for one that takes its place before the first message.
  const picks = new WeakMap<Live, Picks>()
  // The mode asked for in a session that it has not said it runs yet.
  const askedModes = new WeakMap<Live, ModeId>()
  // The model a session was started on, for an agent that does not tell its own.
  const startedOn = new WeakMap<Live, ModelRef>()

  function keepModel(provider: AgentKindId, model: ModelRef): void {
    if (named || model.id === "") return
    keepLastModel(provider, model)
    keepUsed(cwd, provider, { model: { provider: model.provider, id: model.id } })
  }
  function keepPicked(provider: AgentKindId, model: ModelRef): void {
    named = false
    keepModel(provider, model)
  }

  function pickOn(target: Live, picked: Picks, set: (agent: Agent) => Promise<Outcome>): Promise<Outcome> {
    const before = picks.get(target)
    const now = { ...before, ...picked }
    picks.set(target, now)
    return set(target.agent).then((done) => {
      if (!done.ok && picks.get(target) === now) picks.set(target, { ...before })
      return done
    })
  }
  // A session that is starting gets it too: it would be lost with the one on the screen.
  function pick(knob: Knob, picked: Picks, set: (agent: Agent) => Promise<Outcome>): Promise<Outcome> {
    deps.switcher().picked(knob, (next) => pickOn(next, picked, set))
    return pickOn(live(), picked, set)
  }

  const actions: KnobActions = {
    setMode: (mode) => {
      const target = live()
      if (mode !== target.store.state.permissionMode || askedModes.has(target)) askedModes.set(target, mode)
      return pick("mode", { mode }, (agent) => agent.setMode(mode)).then((done) => {
        if (!done.ok && askedModes.get(target) === mode) askedModes.delete(target)
        return done
      })
    },
    setModel: (model) => {
      const { id } = live().runner.kind
      return pick("model", { model }, (agent) => agent.setModel(model)).then((done) => {
        if (done.ok) keepPicked(id, model)
        return done
      })
    },
    setEffort: (effort) => {
      const { id } = live().runner.kind
      return pick("effort", { effort }, (agent) => agent.setEffort(effort)).then((done) => {
        if (done.ok && effort !== null) keepUsed(cwd, id, { effort }, undefined, !named)
        return done
      })
    },
    setExtraEffort: (ultracode) =>
      pick("extraEffort", { extraEffort: ultracode }, (agent) => agent.setExtraEffort(ultracode)),
    setThinking: (shown) => live().agent.setThinking(shown),
  }

  // The mode a session runs, or was started in until it says so; the one on the screen only.
  function modeOf(target: Live): ModeRow | null {
    const { state } = target.store
    const rows = state.modes ?? target.runner.provider.modes()
    return modeNow(rows, state.permissionMode ?? target.startMode, askedModes.get(target))
  }

  // The mode a session of another provider takes over from `old`; `from` is the one it runs. Null: its own will do.
  async function across(old: Live, id: AgentKindId): Promise<(Across & { from: ModeRow }) | null> {
    const from = modeOf(old)
    // Reading a provider's modes can start its service.
    if (keptAcross(from, []) === null) return null
    const kept = keptAcross(from, await deps.modesOf(id))
    return from && kept && { ...kept, from }
  }

  // Puts on `next` what it keeps of the mode of `old`, the session on the screen: all of it for the same agent, else
  // one that asks for as much. `agreed`: the user lets it run in a wider one.
  async function keepMode(old: Live, next: Live, agreed = false): Promise<Outcome> {
    const { kind } = next.runner
    const set = (id: ModeId, under?: ModeId) =>
      pickOn(next, { mode: id }, (agent) => agent.setMode(id, undefined, under))
    if (kind.id === old.runner.kind.id) {
      const id = modeOf(old)?.id ?? old.store.state.permissionMode
      // What Plan keeps goes along, so leaving it lands where the old session would have.
      const under = old.agent.modeBeneath?.()
      return id === null ? { ok: true, note: null } : set(id, under)
    }
    const kept = await across(old, kind.id)
    if (kept === null || (kept.mode === null && agreed)) return { ok: true, note: null }
    if (kept.mode !== null && (agreed || !kept.wider)) return set(kept.mode.id)
    return { ok: false, problem: `YellowCode can't start ${kind.name} in ${kept.from.label.toLowerCase()} mode` }
  }

  return {
    actions,
    keepModel,
    keepPicked,
    keepMode,
    across,
    // True while the model is the one the command line named.
    named: () => named,
    started: (target: Live, model: ModelRef): void => void startedOn.set(target, model),
    // A session said which mode it runs.
    toldMode(target: Live, mode: ModeId | null): void {
      if (askedModes.get(target) === mode) askedModes.delete(target)
    },
    // An agent that tells no model events runs what was picked here, else what it was started on.
    modelOf: (target: Live): ModelRef | null =>
      target.store.state.model ?? picks.get(target)?.model ?? startedOn.get(target) ?? null,
    // What a session of the same agent takes over from one without a message, which it stands in for.
    again(old: Live): Pick<NewSession, "model" | "picked"> & { pass: (next: Live) => void } {
      const { model, ...picked } = picks.get(old) ?? {}
      return {
        model: model ?? old.store.state.model ?? startedOn.get(old) ?? null,
        picked,
        pass(next) {
          const now = picks.get(old)
          if (now) picks.set(next, now)
        },
      }
    },
    // The same for one that goes on with them, as Claude's own /clear does.
    onwards: (old: Live): Pick<NewSession, "model" | "picked" | "inherit"> => ({
      model: old.store.state.model ?? picks.get(old)?.model ?? startedOn.get(old) ?? null,
      picked: {
        mode: modeOf(old)?.id ?? old.store.state.permissionMode,
        effort: picks.get(old)?.effort ?? old.store.state.effort ?? settings.effort,
        extraEffort: picks.get(old)?.extraEffort ?? false,
      },
      inherit: (next: Live) => keepMode(old, next),
    }),
  }
}

export type Knobs = ReturnType<typeof createKnobs>
