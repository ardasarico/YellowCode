// What the app takes from the session on the screen as it runs: what the project keeps for its next start, what the
// other sessions on this machine see, and what the providers' lists and limits get from it. Live only.
import { type Accessor, createEffect, createMemo, on, untrack } from "solid-js"
import type { ClientTool } from "../agent/agent.ts"
import type { AgentKindId } from "../agent/ids.ts"
import type { ModelRow } from "../agent/lists.ts"
import { CLAUDE } from "../agents/claude/caps.ts"
import { keepModels, keepWindow } from "../models/listed.ts"
import type { PeerHost } from "../peers/host.ts"
import { keepMode, keepUsed } from "../settings/project-last.ts"
import type { SessionStore } from "../session/session.ts"
import { keepLastModel, pickedMode, settings } from "../settings/settings.ts"
import type { LiveChildren } from "./children.ts"
import type { Knobs } from "./knobs.ts"
import type { createLimits } from "./limits.ts"
import { hasMessage, type Live } from "./live.ts"
import type { Starter } from "./start.ts"

export function followScreen(deps: {
  cwd: string
  live: () => Live
  // The kind of the agent that runs now.
  running: Accessor<AgentKindId>
  shown: Accessor<SessionStore>
  knobs: Knobs
  limits: Pick<ReturnType<typeof createLimits>, "told">
  children: Pick<LiveChildren, "of" | "show">
  starter: Pick<Starter, "clientTools" | "giveTools">
  peers: PeerHost | null
  // claude's own list, which it does not tell as an event.
  claudeModels: Accessor<ModelRow[]>
  // The session the terminal brings back after a restart; null while there is none.
  resumable: (id: string | null) => void
}): { modePicked(): boolean } {
  const { cwd, live, running, shown, knobs, children, starter, peers } = deps
  // A mode picked after the agent last said which one it uses wins at a restart: the agent may never have applied it
  // (picked while it was down or restarting, Claude's bypassPermissions without the allow flag).
  let modePicked = false

  createEffect(
    on(
      pickedMode,
      (choice) => {
        if (choice?.agent !== live().runner.kind.id) return
        live().startMode = choice.mode
        modePicked = true
      },
      { defer: true },
    ),
  )
  createEffect(
    on(
      () => shown().state.permissionMode,
      (now) => {
        knobs.toldMode(live(), now)
        modePicked = false
        // Running subagents now wider than the session are stopped.
        live().subagents.modeChanged()
      },
      { defer: true },
    ),
  )
  createEffect(
    on(
      () => settings.maxSubagents,
      () => live().subagents.limitChanged(),
      { defer: true },
    ),
  )
  // What a session starts in says nothing about the project; a change during it does.
  createEffect(
    on(
      () => [shown(), shown().state.permissionMode] as const,
      ([session, now], before) => {
        if (!now || before?.[0] !== session || !before[1] || before[1] === now) return
        const { kind, provider } = live().runner
        keepMode(cwd, kind.id, now, session.state.modes ?? provider.modes(), undefined, !knobs.named())
      },
    ),
  )
  createEffect(() => deps.limits.told(shown().state.usage.limits))
  // A provider counts as used in the project from the first message to it.
  createEffect(() => {
    if (knobs.named() || !hasMessage(shown().state)) return
    untrack(() => {
      const model = knobs.modelOf(live())
      keepUsed(cwd, live().runner.kind.id, model ? { model: { provider: model.provider, id: model.id } } : {})
    })
  })
  // Claude clears itself, and its subagents go with the conversation.
  createEffect(
    on(
      () => [shown(), shown().state.conversation] as const,
      ([session], before) => {
        const target = live()
        if (before?.[0] !== session || target.store !== session) return
        void target.subagents.closeAll()
        target.subagents = children.of(target.runner, target.store, () => target)
        children.show(target.subagents)
      },
    ),
  )
  createEffect(() => peers?.update({ hidden: settings.peerVisible === "no" }))
  createEffect(() => {
    if (!peers) return
    const { state } = shown()
    peers.update({
      session: state.info?.id ?? (live().agent.session.id || null),
      agent: running(),
      // The one the prompt names: a pick shows before the agent's session info does, which some never change.
      model: settings.model ?? state.info?.model ?? "",
      status: state.status === "idle" ? "idle" : "busy",
    })
  })
  // One without a message is in no list to resume from.
  const resumable = createMemo(() => {
    const { state } = shown()
    const { agent } = live()
    if (!agent.caps.restart || !hasMessage(state)) return null
    return state.info?.id || agent.session.id || null
  })
  createEffect(() => deps.resumable(resumable()))

  createEffect(
    on(
      deps.claudeModels,
      (models) => {
        const { runner, agent } = live()
        if (runner.kind.id === CLAUDE) void keepModels(runner.kind, agent, [{ provider: null, applies: "now", models }])
      },
      { defer: true },
    ),
  )
  createEffect(
    on(
      () => shown().state.models,
      (groups) => {
        if (groups) void keepModels(live().runner.kind, live().agent, groups)
      },
    ),
  )
  createEffect(
    on(
      () => shown().state.model,
      (model) => {
        if (model) knobs.keepModel(running(), model)
      },
    ),
  )
  // Claude tells no model events; its model is kept when the user picks one, and here when it starts after another
  // provider's.
  createEffect(
    on(
      () => shown().state.info?.model,
      (model) => {
        if (model && running() === CLAUDE && settings.lastModel?.provider !== CLAUDE && !knobs.named())
          keepLastModel(CLAUDE, { provider: null, id: model })
      },
    ),
  )
  createEffect(
    on(
      () => shown().state.usage.context.window,
      (window) => {
        if (window === null || window <= 0) return
        const { state } = shown()
        const model = state.model?.id ?? state.info?.model
        if (model) keepWindow(running(), model, window)
      },
      { defer: true },
    ),
  )
  createEffect(on(starter.clientTools, (tools: ClientTool[]) => starter.giveTools(live(), tools), { defer: true }))

  return { modePicked: () => modePicked }
}
