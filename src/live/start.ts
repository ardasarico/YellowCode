// How a session starts: with what the user saved, what the project was last used with, and what YellowCode gives the
// agent beside its own (the shared MCP servers, the mods, the memory, its tools).
import type { ClientTool, RelayedCall, RelayedReply, RestartOptions, StartOptions } from "../agent/agent.ts"
import type { AskId, AgentKindId, ModelRef } from "../agent/ids.ts"
import { detectSafely } from "../agent/registry.ts"
import type { SessionEntry } from "../agent/sessions.ts"
import { CLAUDE } from "../agents/claude/caps.ts"
import { Crashed } from "../agents/shared/stdio.ts"
import { errorText } from "../errors.ts"
import { log } from "../log/log.ts"
import { createSharedMcp, type Handover, handover, withoutServers } from "../mcp/handover.ts"
import { withoutServerValues } from "../mcp/safe-text.ts"
import { loadShared, type SharedList } from "../mcp/trust.ts"
import type { SessionMemory } from "../memory/session.ts"
import { effortsFor } from "../models/listed.ts"
import { mods } from "../mods/mods.ts"
import { modInstructions } from "../mods/registry.ts"
import { follow } from "../session/follow.ts"
import { lastUsed, startEffortOf, startModeOf } from "../settings/project-last.ts"
import type { SessionStore } from "../session/session.ts"
import { firstReplaced, refreshSettings, settings } from "../settings/settings.ts"
import type { SessionEnd } from "../session/types.ts"
import { builtInSkills } from "../skills/skills.ts"
import { agentClientTools, SUBAGENTS_NOTE } from "../subagents/tool.ts"
import { shownText } from "../text.ts"
import { folderTrusted } from "../trust/folder.ts"
import { guardPath, placeLaunch } from "../trust/outside.ts"
import type { LiveChildren } from "./children.ts"
import type { Knobs } from "./knobs.ts"
import { type Live, type Runner, sameSession } from "./live.ts"
import type { Sends } from "./send.ts"
import { tellOnce } from "./told-once.ts"

export function createStarter(deps: {
  cwd: string
  replay: boolean
  live: () => Live
  memory: SessionMemory
  children: Pick<LiveChildren, "of">
  knobs: Pick<Knobs, "started">
  sends: () => Pick<Sends, "post">
  relay: (call: RelayedCall, signal: AbortSignal) => Promise<RelayedReply | null>
  // The tools for the other open sessions.
  peerTools: () => ClientTool[]
  // The session of --continue or --resume, and the --model it opens with the first time.
  asked: { open: SessionEntry | null; model: ModelRef | null }
  // A session runs: the questions of a start go into it. `trusted`: it has the project's own things.
  started: (store: SessionStore, trusted: boolean, shared: SharedList) => void
}) {
  const { cwd, live, memory } = deps

  // The shared MCP list of the folder, as a session of `runner` gets it now.
  function sharedFor(runner: Runner, shared = loadShared(cwd)): Handover {
    const given = handover(shared, settings.ownMcpServers !== "off")
    for (const found of [...shared.global.problems, ...(shared.project?.problems ?? [])]) log.warn(found)
    return runner.kind.caps.mcpServers === "none" ? withoutServers(given) : given
  }

  // The mods' servers go to an agent that takes them only at its start; Claude takes them on its own path
  // (syncModServers).
  const modLaunches = ({ kind }: Runner) =>
    kind.caps.mcpServers === "start" ? mods.launches().map((server) => placeLaunch(server, cwd)) : []
  const ownLaunches = (runner: Runner) => [...modLaunches(runner), ...memory.launches(runner.kind)]

  // The providers whose old version was told of in this run.
  const versionWarned = new Set<AgentKindId>()
  async function warnOfVersion({ kind }: Runner, store: SessionStore): Promise<void> {
    if (versionWarned.has(kind.id)) return
    const found = await detectSafely(kind)
    if (!found.installed || !found.warning || versionWarned.has(kind.id)) return
    versionWarned.add(kind.id)
    tellOnce(store, { type: "notice", level: "warning", text: found.warning, at: Date.now() })
  }

  // Each call goes to the session that runs now.
  const subagentTools = agentClientTools(
    (name, input, mustAsk) => live().subagents.call(name, input, mustAsk),
    (input) => live().subagents.asksFirst(input),
  )

  // What the agent is given beside its own tools: the mods' tools of the moment, the tools for the other sessions,
  // those for subagents and those of the memory. A subagent gets none of them.
  const clientTools = (): ClientTool[] => [
    ...mods.clientTools(),
    ...deps.peerTools(),
    ...(deps.replay ? [] : subagentTools),
    ...memory.tools(),
  ]

  function followUp(text: string, ask?: AskId): void {
    const lost = () =>
      live().store.event({
        type: "notice",
        level: "warning",
        text: `This did not reach the agent:\n${text}`,
        at: Date.now(),
      })
    const about = ask === undefined ? undefined : `ask-${ask}`
    if (!deps.sends().post({ text, images: [], to: null }, lost, about, live())) lost()
  }

  // Every session the user sees starts here: the first one, and the one of each switch. Something that must hold a
  // start goes here; what the user sends during a switch waits as long.
  async function start(runner: Runner, given: StartOptions, store: SessionStore): Promise<Live> {
    const trusted = folderTrusted(cwd)
    guardPath(cwd)
    const shared = loadShared(cwd)
    const mcp = createSharedMcp(sharedFor(runner, shared))
    const { agent, hooks, goBack } = await runner.start(
      {
        ...given,
        effort: startEffortOf({ effort: given.effort ?? undefined }, effortsFor(runner.kind.id, given.model)),
        mcpServers: [...given.mcpServers, ...mcp.handover.launches],
        ownMcp: mcp.handover.own,
        ownPlugins: settings.providerPlugins === "on",
        mcpHeld: mcp.hold,
        mcpOff: mcp.off,
        mcpReplaced: (name, different) => {
          mcp.replace(name)
          if (different === true && firstReplaced(runner.kind.id, name)) {
            const shown = shownText(name)
            const text = `${shown} here is the shared one · ${runner.kind.name}'s own ${shown} is a different server and is off`
            tellOnce(store, { type: "notice", level: "info", text, at: Date.now() })
          }
        },
      },
      store,
    )
    void follow(agent.events, store, runner.kind.name)
    void warnOfVersion(runner, store)
    const { own } = mcp.handover
    if (runner.kind.id === CLAUDE && own.on && own.unsure)
      store.event({ type: "notice", level: "warning", text: own.unsure, at: Date.now() })
    const started: Live = {
      runner,
      agent,
      store,
      hooks,
      goBack,
      startMode: given.defaultMode,
      subagents: deps.children.of(runner, store, () => started),
      mcp,
    }
    if (given.model) deps.knobs.started(started, given.model)
    deps.started(store, trusted, shared)
    return started
  }

  // An agent starts with the thinking display and mode saved by now, in any window. A new session has the effort the
  // project was last used with, and the agent's own model unless the caller names one.
  function options(runner: Runner, resume: StartOptions["resume"]): StartOptions {
    refreshSettings()
    // --model for the session of --continue or --resume, the first time it opens.
    const { asked } = deps
    const model = resume && asked.open && sameSession(resume.ref, asked.open.ref) ? asked.model : null
    if (model !== null) asked.model = null
    const last = lastUsed(cwd, runner.kind.id)
    return {
      cwd,
      resume,
      mode: null,
      defaultMode: startModeOf(settings, runner.kind.id, last),
      model,
      effort: resume ? null : (last.effort ?? null),
      extraEffort: false,
      ephemeral: false,
      plain: false,
      thinking: settings.thinking !== "hidden",
      instructions: [
        ...(deps.replay || runner.kind.caps.clientTools === "none" ? [] : [SUBAGENTS_NOTE]),
        ...modInstructions(),
        ...memory.notes(runner.kind),
      ],
      skills: builtInSkills(),
      clientTools: clientTools(),
      mcpServers: ownLaunches(runner),
      ownMemory: settings.memory === "provider",
      relay: deps.relay,
      followUp,
    }
  }

  // A restarted session goes on in the mode it was in, unless the user picked a saved mode since. It gets the shared
  // MCP list as it is now.
  function restartOptions(modePicked: boolean): RestartOptions {
    const { runner, mcp, startMode } = live()
    const next = sharedFor(runner)
    mcp.set(next)
    return {
      mode: modePicked ? startMode : null,
      defaultMode: startMode,
      thinking: settings.thinking !== "hidden",
      mcpServers: [...ownLaunches(runner), ...next.launches],
      ownMcp: next.own,
    }
  }

  // An agent that takes tools mid-session gets the mods' tools of the moment.
  function giveTools(target: Live, tools = clientTools()): void {
    if (target.agent.caps.clientTools !== "live") return
    void target.agent.setClientTools(tools).then((done) => {
      if (!done.ok) log.warn(`${target.runner.kind.id} did not take the mods' tools`, done.problem)
    })
  }

  // A provider's start error can quote what it was given, such as a shared server's expanded env value. Claude takes
  // the mods' servers on its own path, so they are in the list for every provider. `text` may be logged; `detail`,
  // the last lines of a process that died, is for the screen only.
  function problem(error: unknown): SessionEnd {
    const servers = [...mods.launches(), ...handover(loadShared(cwd), true).launches]
    const shown = (text: string) => withoutServerValues(text, servers)
    return { text: shown(errorText(error)), detail: error instanceof Crashed ? error.end.detail.map(shown) : [] }
  }

  return { start, options, restartOptions, problem, sharedFor, clientTools, giveTools }
}

export type Starter = ReturnType<typeof createStarter>
