// The subagents of the running session: what its model may start, and what the agent panel shows of them.
import { createSignal } from "solid-js"
import type { RelayedCall, RelayedReply } from "../agent/agent.ts"
import type { AgentKindId, Outcome } from "../agent/ids.ts"
import type { ModeKind, ModeRow, ModelRow } from "../agent/lists.ts"
import type { Provider } from "../agents/providers.ts"
import { mentionNames } from "../input/token.ts"
import { handover } from "../mcp/handover.ts"
import { loadShared } from "../mcp/trust.ts"
import { catalogOf, listedRows } from "../models/listed.ts"
import { readSubagentMessage } from "../peers/envelope.ts"
import type { Capture } from "../rewind/live-rewind.ts"
import type { SessionStore } from "../session/session.ts"
import { settings } from "../settings/settings.ts"
import type { UserMessage } from "../session/types.ts"
import { builtInSkills } from "../skills/skills.ts"
import { modelText, nameOf } from "../subagents/children.ts"
import { type Definition, loadDefinitions } from "../subagents/definitions.ts"
import { rowNamed } from "../models/named.ts"
import { createSubagents, type Subagents } from "../subagents/tool.ts"
import { folderTrusted } from "../trust/folder.ts"
import { guardPath } from "../trust/outside.ts"
import type { ChildActions, ChildView } from "../ui/agents/tree.ts"
import type { Live, Runner } from "./live.ts"
import type { Sends } from "./send.ts"
import type { Switch } from "./switch.ts"

// How long a narrower mode has to hold before it stops what the subagents run.
const HELD_MS = 1500

const STARTING: Outcome = { ok: false, problem: "another session is starting" }

export function createLiveChildren(deps: {
  cwd: string
  // None while the first session starts.
  live: () => Live | undefined
  providers: Provider[]
  // The providers the user added.
  added: () => { id: AgentKindId; name: string }[]
  // Lists a provider's models when that was not done yet.
  models: (id: AgentKindId) => Promise<ModelRow[]>
  relay: (call: RelayedCall, signal: AbortSignal) => Promise<RelayedReply | null>
  switcher: () => Pick<Switch, "active" | "stop">
  sends: () => Pick<Sends, "post">
  capture?: () => Pick<Capture, "helper"> | null
}) {
  const { cwd, providers } = deps
  const [shown, setShown] = createSignal<ChildView[]>([])
  const providerOf = (id: AgentKindId) => providers.find(({ launcher }) => launcher.id === id)
  const modes = (id: AgentKindId): Promise<ModeRow[]> => providerOf(id)?.modes(cwd) ?? Promise.resolve([])

  function show(subagents: Subagents): void {
    setShown(
      subagents.list().flatMap(({ state, ...child }) =>
        state === "closed"
          ? []
          : [
              {
                id: child.id,
                name: nameOf({ ...child, state }),
                provider: providerOf(child.provider)?.launcher.name ?? child.provider,
                providerId: child.provider,
                model: modelText(child.model),
                task: child.task,
                state,
                startedAt: child.startedAt,
                endedAt: child.endedAt,
                problem: child.problem,
                store: child.store,
              },
            ],
      ),
    )
  }

  const definitions = (): Definition[] =>
    loadDefinitions(
      cwd,
      (provider, model) =>
        deps.added().some(({ id }) => id === provider) && rowNamed(catalogOf(provider), model) !== undefined,
    )

  // `owner`: the session whose model starts them.
  function of(runner: Runner, store: SessionStore, owner: () => Live): Subagents {
    const made: Subagents = createSubagents({
      cwd,
      relay: deps.relay,
      skills: builtInSkills(),
      parent: store,
      provider: runner.kind.id,
      providers: deps.added,
      launcher: (id) => providerOf(id)?.launcher ?? null,
      modes,
      parentMode: (): ModeKind => {
        const rows = store.state.modes ?? runner.provider.modes()
        return rows.find((row) => row.id === store.state.permissionMode && row.group === null)?.kind ?? "other"
      },
      models: deps.models,
      listed: (id) => listedRows(id) !== null,
      definitions,
      mcp: () => {
        // The session goes on with the servers it started with, but a no given since holds for what starts now.
        guardPath(cwd)
        const { launches, own } = folderTrusted(cwd)
          ? owner().mcp.handover
          : handover(loadShared(cwd), settings.ownMcpServers !== "off")
        return { mcpServers: launches, ownMcp: own, ownMemory: settings.memory === "provider" }
      },
      // Of the user's newest message alone: a name from an earlier one is no yes for this run.
      mentioned: () => {
        const newest = store.state.items
          .map((id) => store.state.byId[id])
          .findLast(
            (item): item is UserMessage =>
              item?.kind === "user" &&
              item.queue === null &&
              !item.held &&
              !item.from &&
              !item.to &&
              !readSubagentMessage(item.text),
          )
        return newest ? mentionNames(newest.text) : []
      },
      plugins: () => settings.providerPlugins === "on",
      limit: () => settings.maxSubagents,
      // The prompt of the turn the agent is on.
      turn: () =>
        store.state.items.findLast((id) => {
          const item = store.state.byId[id]
          return item?.kind === "user" && item.queue === null && !item.held
        }),
      // A result waits for the turn that runs, where the agent can queue it, and for the user while the chat is
      // rewound. One that cannot go out stays in the chat.
      tell: (text, about) => {
        const own = owner()
        if (deps.live() !== own) return
        const lost = () => {
          const message = readSubagentMessage(text)
          store.event({
            type: "notice",
            level: "warning",
            text: `${message?.name ?? "A subagent"}'s message did not reach the agent:\n${message?.text ?? text}`,
            at: Date.now(),
          })
        }
        if (!deps.sends().post({ text, images: [], to: null }, lost, about, own)) lost()
      },
      // What a subagent writes is the work of the prompt that asked for it.
      started: (child, about) =>
        deps.capture?.()?.helper(store, child, () => {
          const item = store.state.byId[about() ?? ""]
          return item?.kind === "user" ? item.uuid : undefined
        }),
      close: (agent) => deps.switcher().stop(agent),
      held: (then) => {
        const timer = setTimeout(then, HELD_MS)
        return () => clearTimeout(timer)
      },
      onChange: () => {
        if (deps.live() === owner() && owner().subagents === made) show(made)
      },
    })
    return made
  }

  const actions: ChildActions = {
    list: shown,
    send: (id, text) => (deps.switcher().active() ? STARTING : (deps.live()?.subagents.send(id, text) ?? STARTING)),
    stop: async (id) => (await deps.live()?.subagents.stop(id)) ?? STARTING,
    close: async (id) => deps.live()?.subagents.close(id),
  }

  return { of, show, definitions, modes, actions }
}

export type LiveChildren = ReturnType<typeof createLiveChildren>
