// Every provider YellowCode can run, Claude first, each in one place: how a session of it runs in the app, and how a
// subagent does. src/cli/known-agents.ts names the same ones for what must not load the adapters.
import type { Agent, RestartOptions } from "../agent/agent.ts"
import type { EffortId, ModelRef, PromptId } from "../agent/ids.ts"
import type { ListName, ModeRow } from "../agent/lists.ts"
import type { InputProvider } from "../input/provider.ts"
import type { Back, Runner } from "../live/live.ts"
import { tellOnce } from "../live/told-once.ts"
import { log } from "../log/log.ts"
import { buildHandoff, COPIED } from "../session/handoff.ts"
import { hiddenPrompts } from "../session/rewind.ts"
import type { SessionStore } from "../session/session.ts"
import { firstWarning } from "../settings/settings.ts"
import type { Launcher } from "../subagents/children.ts"
import { acpKind } from "./acp/agent.ts"
import { startModes } from "./acp/options.ts"
import type { Profile } from "./acp/profile.ts"
import { COPILOT } from "./acp/profiles/copilot.ts"
import { FX } from "./acp/profiles/fx.ts"
import { GROK } from "./acp/profiles/grok.ts"
import { acpProvider } from "./acp/provider.ts"
import { claudeKind, type ClaudeKind, showPrompt } from "./claude/agent.ts"
import { CLAUDE_MODES } from "./claude/lists.ts"
import { liveProvider } from "./claude/provider.ts"
import { codexKind } from "./codex/agent.ts"
import { modeRows } from "./codex/modes.ts"
import { opencodeKind } from "./opencode/agent.ts"
import { BUILD } from "./opencode/modes.ts"
import { opencodeProvider } from "./opencode/provider.ts"
import { NO_APPROVALS, piKind } from "./pi/agent.ts"
import { PI } from "./pi/caps.ts"
import { piProvider } from "./pi/provider.ts"
import { listedProvider } from "./shared/listed-provider.ts"

export type Provider = {
  runner: Runner
  // A claude subagent has lists of its own, and no subagent has file snapshots.
  launcher: Launcher
  // The modes a subagent's mode is picked from; empty when not known.
  modes: (cwd: string) => Promise<ModeRow[]>
}

export type ProviderDeps = {
  cwd: string
  // Made by the app, which also plays recordings with it. `lists`: what it fills.
  claude: { kind: ClaudeKind; lists: InputProvider }
  // The session on the screen.
  store: () => SessionStore
  // A file search by the agent that runs.
  files: (query: string) => Promise<string[]>
  restartOptions: () => RestartOptions
  // The question about the folder, for an agent that takes no message without its answer.
  askFolder: () => Promise<void>
}

// An agent that tells what it does as events, and leaves the rest to YellowCode.
const TOLD = { takesShells: false, takesCommands: false, clears: false }

// For an agent that takes no model at start: the switch right after. One it does not take is told in the chat, as the
// next message runs on the agent's own.
function startModel(agent: Agent, store: SessionStore, model: ModelRef | null): void {
  if (model === null) return
  void agent.setModel(model).then((done) => {
    if (done.ok) return
    log.warn(`${agent.kind} did not take the last model`, done.problem)
    tellOnce(store, {
      type: "notice",
      level: "warning",
      text: `${done.problem}, so this session runs its default model`,
      at: Date.now(),
    })
  })
}

// The same for the effort, after the model.
function startEffort(agent: Agent, effort: EffortId | null): void {
  if (effort === null) return
  void agent.setEffort(effort).then((done) => {
    if (!done.ok) log.warn(`${agent.kind} did not take the picked effort`, done.problem)
  })
}

// These tell a list once asked for it.
function askFor(agent: Agent, lists: ListName[]): void {
  for (const list of lists) agent.refresh(list)
}

// The cut goes in at the oldest prompt the store hides.
const cutAt = (store: SessionStore): PromptId | null => hiddenPrompts(store.state).at(-1) ?? null

// For an agent that takes no model at start, in a subagent: the first prompt waits for the switch.
async function withModel(starting: Promise<Agent>, model: ModelRef | null): Promise<Agent> {
  const agent = await starting
  if (model === null) return agent
  const done = await agent.setModel(model)
  if (done.ok) return agent
  await agent.close()
  throw new Error(done.problem)
}

const launched = ({ id, name, caps }: Pick<Launcher, "id" | "name" | "caps">) => ({ id, name, caps })

function claude({ claude: { kind, lists }, restartOptions }: ProviderDeps): Provider {
  return {
    runner: {
      kind,
      provider: lists,
      start: (options, store) =>
        kind
          .start(options, store)
          .then((agent) => ({ agent, hooks: agent, goBack: () => agent.goBack(restartOptions) })),
      show: showPrompt,
      takesShells: true,
      takesCommands: true,
      clears: true,
    },
    launcher: {
      ...launched(kind),
      show: showPrompt,
      keepsAsks: true,
      async start(options, store) {
        const agent = await claudeKind({ provider: liveProvider(() => Promise.resolve([])) }).start(options, store)
        agent.begin()
        return agent
      },
    },
    modes: () => Promise.resolve(CLAUDE_MODES),
  }
}

function opencode({ store: shown, files }: ProviderDeps): Provider {
  const kind = opencodeKind()
  return {
    runner: {
      ...TOLD,
      kind,
      provider: opencodeProvider(shown, files),
      start: (options, store) =>
        kind.start(options).then((agent) => {
          askFor(agent, ["models", "rules", "commands", "skills", "mcp"])
          startModel(agent, store, options.model)
          startEffort(agent, options.effort)
          return { agent, hooks: {}, goBack: () => agent.goBack(cutAt(store)) }
        }),
    },
    launcher: {
      ...launched(kind),
      asking: BUILD,
      start: (options) => withModel(kind.start(options), options.model),
    },
    modes: (cwd) => kind.listModes(cwd).catch(() => []),
  }
}

function codex({ store: shown, files }: ProviderDeps): Provider {
  const kind = codexKind()
  return {
    runner: {
      ...TOLD,
      kind,
      provider: listedProvider(shown, files),
      start: (options, store) =>
        kind.start(options).then((agent) => {
          // The skills come with the commands.
          askFor(agent, ["modes", "models", "commands", "mcp"])
          startEffort(agent, options.effort)
          return { agent, hooks: {}, goBack: () => agent.goBack(cutAt(store)) }
        }),
    },
    launcher: { ...launched(kind), plain: true, start: (options) => kind.start(options) },
    modes: () => Promise.resolve(modeRows(true, [])),
  }
}

function pi({ store: shown, files }: ProviderDeps): Provider {
  const kind = piKind()
  return {
    runner: {
      ...TOLD,
      kind,
      provider: piProvider(shown, files),
      start: (options, store) =>
        kind.start(options).then((agent) => {
          askFor(agent, ["commands", "models"])
          startModel(agent, store, options.model)
          startEffort(agent, options.effort)
          if (firstWarning(PI))
            tellOnce(store, {
              type: "notice",
              level: "warning",
              text: "Pi runs every tool without asking first, file edits and shell commands included.",
              at: Date.now(),
            })
          // The cut goes in before the oldest prompt the store hides.
          const hidden = () =>
            hiddenPrompts(store.state)
              .toReversed()
              .filter((id) => id !== undefined)
          return { agent, hooks: {}, goBack: () => agent.goBack(hidden()) }
        }),
    },
    launcher: {
      ...launched(kind),
      plain: true,
      start: (options) => withModel(kind.start(options), options.model),
    },
    modes: () => Promise.resolve([NO_APPROVALS]),
  }
}

// The agents that speak ACP. They tell their lists, their model and their mode by themselves.
function acp(profile: Profile, { cwd, store: shown, files, askFolder }: ProviderDeps): Provider {
  const kind = acpKind(profile)
  const children = acpKind(profile)
  return {
    runner: {
      ...TOLD,
      kind,
      provider: acpProvider(shown, files),
      start: async (options, store) => {
        const copied = (window: number) => buildHandoff(store.state, window, cwd, COPIED)
        const agent = await kind.start({ ...options, copy: copied, askFolder })
        const before = (window: number) => {
          const text = copied(window)
          return text.moved + text.tools > 0 ? text : null
        }
        const goBack = async (): Promise<Back> => {
          const done = await agent.goBack(before)
          return done.ok ? { ok: true, carried: true } : done
        }
        return { agent, hooks: {}, goBack }
      },
      refusal: () => {
        const gate = profile.gate(cwd)
        return gate?.trust === "refused" ? gate.refusal : null
      },
    },
    launcher: {
      ...launched(children),
      // Grok has no switch for its own servers and plugins.
      ...(profile.switches ? { plain: true } : {}),
      start: (options) => children.start(options),
    },
    modes: () => Promise.resolve(startModes(profile)),
  }
}

export const createProviders = (deps: ProviderDeps): Provider[] => [
  claude(deps),
  opencode(deps),
  codex(deps),
  pi(deps),
  acp(COPILOT, deps),
  acp(GROK, deps),
  acp(FX, deps),
]
