// One session of an agent that speaks ACP, on a process of its own started in the session's folder. What differs from
// agent to agent is in its profile. In a folder without the user's yes the process, or the messages, wait where the
// agent would run something of the project by itself.
import { existsSync, readFileSync } from "node:fs"
import { resolve as resolvePath } from "node:path"
import type { Agent, AgentKind, McpLaunch, Prompt, RestartOptions, StartOptions } from "../../agent/agent.ts"
import type { AgentEvent, SessionInfo } from "../../agent/events.ts"
import type { EffortId, ModeId, Outcome, PromptId, TaskId } from "../../agent/ids.ts"
import type { ListName } from "../../agent/lists.ts"
import { instructionsFor } from "../../agent/yellowcode-prompt.ts"
import { suggestFiles } from "../../input/files.ts"
import { log } from "../../log/log.ts"
import { type Handoff, withoutHandoff } from "../../session/handoff.ts"
import { oneLine, cut } from "../../text.ts"
import { IN_FOLDER, withoutServerValues } from "../../mcp/safe-text.ts"
import { RpcError, type RpcId } from "../shared/json-rpc.ts"
import { Crashed, crashOf } from "../shared/stdio.ts"
import { createAsks } from "./asks.ts"
import { capsOf } from "./caps.ts"
import { asker, connect, type Deps, realDeps, said, usable, waitsFor } from "./connect.ts"
import { pastOf } from "./history.ts"
import { keyFor, type Past, pointOf, readKept, removeKept, sharedWith, writeKept } from "./kept.ts"
import {
  AGENT,
  effortId,
  effortOf,
  efforts,
  MODEL,
  modelGroups,
  modelOf,
  modeOf,
  modeRows,
  modeSteps,
  type Options,
  optionsOf,
  withModeNames,
} from "./options.ts"
import { type OwnTools, serveOwnTools } from "./own-mcp.ts"
import type { Launch, Profile, Wanted } from "./profile.ts"
import type { AcpClient, Handlers, Reply } from "./rpc.ts"
import { listModels, listSessions, readHistory, readLimits, removeSession, searchSessions } from "./sessions.ts"
import { createOneShots } from "./one-shot.ts"
import { createTranslator } from "./translate.ts"
import { metaOf, opened, permissionRequest, promptEnd, sessionUpdate, type SessionUpdate } from "./wire.ts"
import { errorText } from "../../errors.ts"
import { OWN_SERVERS } from "../../own-tools/names.ts"
import { createQueue } from "../shared/queue.ts"

const now = () => Date.now()

const textOf = (prompt: Prompt) =>
  [...(prompt.context === null ? [] : [prompt.context]), prompt.text].filter(Boolean).join("\n\n")

// A conversation as text, for a new session that goes on from it.
export type Copy = Pick<Handoff, "textFor" | "images">
// `copy`: gives what a copy of a session holds as text for a context window of that size, where the agent's own way to
// copy one will not do.
export type AcpStart = StartOptions & { copy?(window: number): Copy }
export type AcpAgent = Agent & {
  // Takes the pending cut. `copy` gives the conversation up to there as text for a context window of that size, with
  // what moved here from another provider; null when there is none.
  goBack(copy: (window: number) => Copy | null): Promise<Outcome>
}

// What one process has said and which session it is on; the session can change under it.
type State = { link: Link | null; early: SessionUpdate[] }
type Link = {
  client: AcpClient
  session: string
  options: Options
  launch: Launch
  state: State
  // The mode that holds in place of asking.
  held: Launch["mode"]
}

// The context window a copy is cut to while the agent has not told its own.
const COPY_WINDOW = 200_000
const TITLE_LENGTH = 60
const titleOf = (text: string) => cut(oneLine(text), TITLE_LENGTH) || "Copied session"

const variables = (values: Record<string, string>) => Object.entries(values).map(([name, value]) => ({ name, value }))

// A server as ACP has it, which knows no folder: a shell goes into it first.
function serverOf(server: McpLaunch, folder: string): Record<string, unknown> {
  const { name } = server
  if ("url" in server) return { type: server.type ?? "http", name, url: server.url, headers: variables(server.headers) }
  const { command, args, env, cwd } = server
  return cwd === undefined
    ? { name, command, args, env: variables(env) }
    : {
        name,
        command: "/bin/sh",
        args: [...IN_FOLDER, resolvePath(folder, cwd), command, ...args],
        env: variables(env),
      }
}

const wantedOf = (options: StartOptions, instructions: string): Wanted => ({
  instructions,
  skills: options.skills,
  servers: options.mcpServers,
  ownServers: options.ownMcp?.on !== false && !options.plain,
  ownPlugins: options.ownPlugins !== false && !options.plain,
  ownMemory: options.ownMemory !== false,
  mode: options.mode ?? options.defaultMode,
})

// How long a session that is not kept may take to go.
const REMOVE_MS = 2000

// What only an agent that runs a turn tells.
const WORK = new Set(["agent_message_chunk", "agent_thought_chunk", "tool_call"])
// A message sent into the turn of an agent that tells late whether it took it. `own`: it came after the turn's end, and
// runs as one of its own.
type Late = { prompt: Prompt; text: string; own: boolean; settle(taken: boolean): void }

// What a session tells of itself as it opens again; the conversation is read apart.
const STANDING = new Set(["available_commands_update", "session_info_update", "usage_update", "config_option_update"])

async function start(profile: Profile, options: AcpStart, deps: Deps): Promise<AcpAgent> {
  const version = await usable(profile, deps)
  const { cwd } = options
  const down = `${profile.shortName} is not running`
  const instructions = instructionsFor(options.instructions)
  const out = createQueue<AgentEvent>()
  const tell = (events: AgentEvent[]) => {
    for (const one of events) out.push(one)
  }
  let link: Link | null = null
  let ended = false
  let closed = false
  // A prompt is on its way out, or a turn runs; the prompts behind it wait here, in order.
  let busy = false
  const waiting: Prompt[] = []
  let stopping = false
  // A name the agent takes only as a command, which waits for the turn as a prompt does.
  let naming: string | null = null
  // The command for it runs, and what the agent answers is no part of the chat.
  let muted = false
  const untold: Late[] = []
  // What waits for the turn to be over.
  const resting: (() => void)[] = []
  // The commands of the process that runs, and whether it left one of them running.
  const commands = new Set<string>()
  let leftRunning = false
  // The plan file an agent that does not ask wrote last in this turn.
  let planned: string | null = null
  // The session's prompts, oldest first.
  let past: Past[] = []
  // Where the next message goes back to.
  let pendingCut: PromptId | null = null
  // A conversation the next message takes along.
  let copy: Copy | null = null
  // The session's name as last told, by the agent or the user.
  let title: string | null = null
  // The agent would name the session after text that goes ahead of the user's, so it gets a name of ours.
  let ownTitle: string | null = null
  // The session to open again.
  let source = options.resume?.ref.id ?? null
  // A copy the agent makes itself would follow the user's own settings, where they let more through.
  const asText = options.resume?.fork === true && (!profile.branches || profile.unbound?.(cwd) !== undefined)
  if (asText) {
    if (!options.copy) throw new Error(`${profile.name} has nothing to copy the session from`)
    copy = options.copy(COPY_WINDOW)
    source = null
    const text = `${profile.shortName} gets this copy as text. It knows what was said and reads files again.`
    tell([{ type: "notice", level: "info", text, at: now() }])
  }

  // What the agent says about a server can quote what it was given.
  const problemText = (error: unknown) =>
    withoutServerValues(error instanceof Error ? said(profile, error) : errorText(error), options.mcpServers)
  // No names to go by: a call says itself, or an event does, whose server's it is, as ours are let through unasked.
  const translator = createTranslator(profile, cwd, [], true)
  // YellowCode's own tools, from the first process on.
  let tools: OwnTools | null = null
  const asks = createAsks({
    profile,
    cwd,
    translator,
    ours: ({ server, tool }) =>
      OWN_SERVERS.includes(server) && options.clientTools.some((one) => one.server === server && one.name === tool),
    respond: (id, result) => link?.client.respond(id, result),
  })
  const unreadable = () => tell([{ type: "unreadable", what: profile.binary, at: now() }])

  // Tells what changed since `before`; everything when there is no before.
  function tellOptions(at: Link, before: Options | null): void {
    const { held } = at
    const all = (of: Options) => ({
      modes: modeRows(of, held),
      mode: modeOf(of, held),
      models: modelGroups(of),
      model: modelOf(of),
      effort: effortOf(of),
    })
    const next = all(at.options)
    const old = before && all(before)
    const differs = (key: keyof typeof next) => !old || JSON.stringify(old[key]) !== JSON.stringify(next[key])
    const { modes, mode, models, model, effort } = next
    if (differs("modes")) tell([{ type: "lists", lists: { modes }, at: now() }])
    if (differs("mode")) tell([{ type: "mode", mode, at: now() }])
    if (differs("models")) tell([{ type: "lists", lists: { models }, at: now() }])
    if (differs("model"))
      tell([{ type: "model", model: model === null ? null : { provider: null, id: model }, at: now() }])
    if (differs("effort")) tell([{ type: "effort", effort, at: now() }])
  }

  function change(at: Link, next: Partial<Options>): void {
    const before = at.options
    at.options = { ...before, ...next }
    tellOptions(at, before)
  }

  function took(at: Link, one: SessionUpdate): void {
    const { update, session } = one
    if (session === at.session && update?.sessionUpdate === "config_option_update" && update.configOptions)
      change(at, { config: withModeNames(update.configOptions, profile.modeNames) })
    if (session === at.session && update?.sessionUpdate === "current_mode_update") {
      const currentModeId = profile.modeNames?.[update.currentModeId] ?? update.currentModeId
      const config = at.options.config.map((row) => (row.id === "mode" ? { ...row, currentValue: currentModeId } : row))
      change(at, { config, modes: { ...at.options.modes, currentModeId } })
    }
    if (muted && update?.sessionUpdate === "agent_message_chunk") return
    if (update?.sessionUpdate === "session_info_update") {
      if (ownTitle !== null) return
      title = update.title ?? title
    }
    if (untold.length > 0) tookLate(at, one)
    const events = translator.update(one, at.session, now())
    for (const event of events) {
      if (event.type === "tool.called" && event.command !== null) commands.add(event.id)
      if (event.type !== "tool.end") continue
      if (commands.delete(event.id) && event.status === "done" && event.exitCode === null) leftRunning = true
      for (const { path } of event.files) if (profile.planFile?.(path, at.session)) planned = path
    }
    tell(events)
  }

  // What the agent tells in messages of its own, a turn it started by itself among it. False: nothing for the chat.
  function heard(at: Link, method: string, params: unknown): boolean {
    const all = profile.approvesAll(method, params, at.session)
    if (all !== null && all !== at.options.approvesAll) change(at, { approvesAll: all })
    if (muted) return false
    const told = profile.told(method, params, at.session)
    if (told.length === 0) return false
    const own = translator.ownTurn()
    const events = translator.told(told, now())
    if (own && !translator.running()) over(at, events)
    else tell(events)
    if (translator.ownTurn()) busy = true
    return true
  }

  // A turn ended with these events; what waited goes out.
  function over(at: Link, events: AgentEvent[]): void {
    // One the agent has not answered for may still run as a turn of its own.
    busy = untold.length > 0
    if (stopping) tell([{ type: "interrupt", state: "answered", at: now() }])
    stopping = false
    tools?.cancel()
    // An ask it left open has nobody to answer to.
    tell([...asks.cancel(now()), ...events])
    tellPlan(at)
    rest()
    if (ownTitle !== null)
      nameIt(ownTitle).catch((error: unknown) => log.warn(`${profile.binary} took no name`, errorText(error)))
    void readFacts(at)
    void goOn()
  }

  function rest(): void {
    for (const resume of resting.splice(0)) resume()
  }

  // Copilot asks nothing about a finished plan: the file it wrote in plan mode stands for one.
  function tellPlan(at: Link): void {
    const path = planned
    planned = null
    if (path === null || modeOf(at.options, at.held) !== "plan") return
    try {
      tell([{ type: "plan", text: readFileSync(path, "utf8"), path, next: AGENT, at: now() }])
    } catch (error) {
      log.warn(`${profile.binary}: cannot read the plan`, error)
    }
  }

  // What an agent tells only when asked, such as how full the context is. One that does not answer leaves it out.
  async function readFacts(at: Link): Promise<void> {
    if (!profile.facts) return
    const told = await profile.facts(asker(profile, at.client), at.session)
    if (link === at && !ended && !closed && told.length > 0) tell(translator.told(told, now()))
  }

  // Of one process: what it says before its session is known waits for that.
  function handlersFor(state: State): Handlers {
    return {
      notification(method, params) {
        const at = state.link
        const known = at !== null && heard(at, method, params)
        if (method !== "session/update") {
          if (!known) tell([{ type: "seen", at: now() }])
          return
        }
        const update = sessionUpdate(params)
        if (update === null) return unreadable()
        if (at) took(at, update)
        else state.early.push(update)
      },
      request(id: RpcId, method, params) {
        const at = state.link
        if (!at) return false
        if (method !== "session/request_permission") {
          const question = profile.question(method, params)
          if (question) tell(asks.question(id, question, now()))
          return question !== null
        }
        const request = permissionRequest.safeParse(params)
        if (!request.success) return false
        const { sessionId, toolCall } = request.data
        const agent = profile.subagentOf({ ...metaOf(toolCall), ...metaOf(request.data) }, sessionId, at.session)
        tell(asks.open(id, request.data, agent, now()))
        return true
      },
      unreadable,
      ended() {
        if (closed || state.link === null || state.link !== link) return
        ended = true
        rest()
        tools?.cancel()
        const { client } = state.link
        void crashOf(profile.name, client.exited).then((problem) => {
          if (closed) return
          tell([
            ...asks.cancel(now(), true),
            ...translator.fail(problem.text, now(), true),
            { type: "ended", problem, at: now() },
          ])
        })
      },
    }
  }

  // Makes a session, or opens one again. Everything the agent told until its reply is in `state.early`.
  function enter(client: AcpClient, launch: Launch, state: State, id: string | null): Promise<Link> {
    const meta = profile.sessionMeta?.(cwd, wantedOf(options, instructions), id === null)
    const given = [...(tools?.servers() ?? []), ...launch.servers.map((server) => serverOf(server, cwd))]
    const params = {
      cwd,
      mcpServers: given,
      ...(meta ? { _meta: meta } : {}),
      ...(id === null ? {} : { sessionId: id }),
    }
    return new Promise<Link>((resolve, reject: (error: Error) => void) => {
      const taken = (reply: Reply) => {
        if (!reply.ok) return reject(reply.error)
        const read = opened.safeParse(reply.result)
        const session = read.data?.sessionId ?? id
        if (!read.success || session === null)
          return reject(new Error(`${profile.name} opened a session YellowCode can't read`))
        const kept =
          id === null ? { binds: launch.binds ?? null, prompts: [], hidden: options.ephemeral } : readKept(session)
        if (id === null) writeKept(session, kept)
        else {
          past = pastOf(profile, state.early, session, kept)
          state.early = state.early.filter(({ kind }) => STANDING.has(kind))
        }
        state.link = {
          client,
          session,
          options: optionsOf(read.data, profile.modeNames),
          launch,
          state,
          held: heldIn(launch, kept.binds),
        }
        resolve(state.link)
      }
      client.call(id === null ? "session/new" : "session/load", params, taken)
    })
  }

  // A session made without our part of the start, or whose part is gone, follows the user's own settings.
  function heldIn(launch: Launch, binds: string | null): Launch["mode"] {
    const bound = launch.binds === undefined || (binds !== null && existsSync(binds))
    return launch.mode ?? (bound ? undefined : profile.unbound?.(cwd)?.mode)
  }

  function remember(at: Link): void {
    writeKept(at.session, { ...readKept(at.session), prompts: past.map(({ key, id }) => [key, id]) })
  }

  async function open(): Promise<Link> {
    const launch = profile.launch(cwd, wantedOf(options, instructions))
    tools ??= serveOwnTools({
      tools: options.clientTools,
      caller: (input, id) => translator.askedBy(input, id),
      tell,
    })
    const state: State = { link: null, early: [] }
    const { client, fail } = await connect(profile, deps, cwd, launch, handlersFor(state))
    try {
      let id = source
      if (id !== null && options.resume?.fork) id = await copied(client, id)
      const made = await enter(client, launch, state, id)
      const at = options.resume?.fork ? options.resume.at : null
      if (id !== null && at !== null) await cutAt(made, at)
      settled(made)
      for (const { name, different } of launch.replaced ?? []) options.mcpReplaced?.(name, different)
      for (const { name, problem } of launch.held ?? []) options.mcpHeld?.(name, problem)
      for (const name of launch.off ?? []) options.mcpOff?.(name)
      await settleOptions(made)
      return made
    } catch (error) {
      throw await fail(error)
    }
  }

  // A session that is not kept goes with its agent, where the agent can delete one; else no list shows it.
  async function dropped(at: Link): Promise<void> {
    const removed = profile.branches?.remove(asker(profile, at.client), at.session)
    if (await Promise.race([removed, Bun.sleep(REMOVE_MS)])) removeKept(at.session)
  }

  // The agent's own copy of a session, with the prompt ids that go with it.
  async function copied(client: AcpClient, id: string): Promise<string> {
    const made = await profile.branches?.copy(asker(profile, client), id, cwd, cwd)
    if (!made) throw new Error(`${profile.name} couldn't copy the session`)
    writeKept(made, { binds: null, prompts: readKept(id).prompts, hidden: options.ephemeral })
    return made
  }

  function tellLoose(at: Link): void {
    const loose = at.held && at.held !== at.launch.mode ? profile.unbound?.(cwd)?.notice : undefined
    if (loose) tell([{ type: "notice", level: "warning", text: loose, at: now() }])
  }

  // The session is the one that runs from here on.
  function settled(at: Link): void {
    link = at
    source = at.session
    options = { ...options, resume: null, copy: undefined }
    const info: SessionInfo = {
      id: at.session,
      model: { provider: null, id: modelOf(at.options) ?? "" },
      mode: modeOf(at.options, at.held),
      cwd,
      version,
      tools: [],
      mcpServers: [],
      skills: [],
      commands: [],
      subagents: [],
      plugins: [],
      authSource: "none",
    }
    tell([{ type: "info", info, at: now() }])
    tellOptions(at, null)
    const { notice } = at.launch
    if (notice) tell([{ type: "notice", level: "info", text: notice, at: now() }])
    tellLoose(at)
    for (const one of at.state.early.splice(0)) took(at, one)
    void readFacts(at)
  }

  function untaken(what: string, error: unknown): void {
    log.warn(`${profile.binary} did not take the ${what}`, error instanceof RpcError ? { code: error.code } : "")
    const text = `${profile.shortName} did not take the ${what}, so this session runs its own`
    tell([{ type: "notice", level: "warning", text, at: now() }])
  }

  // What the session was asked to start with. One the agent does not take is told, as the messages run without it; a
  // mode asked for this session is what it was opened for, so it does not start in another.
  async function settleOptions(at: Link): Promise<void> {
    const { model, effort, mode, defaultMode } = options
    if (model) await pickModel(at, model.id).catch((error: unknown) => untaken("model", error))
    if (effort !== null) await pickEffort(at, effort).catch((error: unknown) => untaken("effort", error))
    if (mode !== null) await pickMode(at, mode)
    else if (defaultMode !== null) await pickMode(at, defaultMode).catch((error: unknown) => untaken("mode", error))
  }

  async function pickOption(at: Link, configId: string, value: string): Promise<void> {
    const reply = opened.safeParse(
      await at.client.request("session/set_config_option", { sessionId: at.session, configId, value }),
    )
    const config = reply.success ? reply.data.configOptions : undefined
    change(at, {
      config: config
        ? withModeNames(config, profile.modeNames)
        : at.options.config.map((row) => (row.id === configId ? { ...row, currentValue: value } : row)),
    })
  }

  async function pickEffort(at: Link, effort: EffortId): Promise<void> {
    if (effortOf(at.options) === effort) return
    if (!efforts(at.options).some(({ id }) => id === effort)) throw new Error("This model has no such effort level")
    await pickOption(at, effortId(at.options), effort)
  }

  async function pickModel(at: Link, model: string): Promise<void> {
    if (modelOf(at.options) === model) return
    const before = effortOf(at.options)
    await pickOption(at, MODEL, model)
    // The level the session had goes on with the new model, as with the other agents.
    if (before !== null && efforts(at.options).some(({ id }) => id === before)) await pickEffort(at, before)
  }

  async function pickMode(at: Link, mode: ModeId): Promise<void> {
    // What refuses instead of asking is narrower than asking.
    if (mode === AGENT && at.held?.kind === "other" && modeOf(at.options, at.held) === at.held.id) return
    if (profile.modeAtStart) return startIn(at, mode)
    const steps = modeSteps(at.options, at.held, mode)
    if (!steps) throw new Error(`${profile.shortName} has no ${mode} mode`)
    for (const { method, params, leaves } of steps) {
      // oxlint-disable-next-line no-await-in-loop -- each switches from what the one before left
      await at.client.request(method, { sessionId: at.session, ...params })
      change(at, leaves)
    }
  }

  // The session goes on in a process that starts in the mode.
  async function startIn(at: Link, mode: ModeId): Promise<void> {
    if (modeOf(at.options, at.held) === mode) return
    if (!modeRows(at.options, at.held).some(({ id }) => id === mode))
      throw new Error(`${profile.shortName} has no ${mode} mode`)
    if (translator.running() || muted) {
      const text = `${profile.shortName} takes the other mode once this turn is over`
      if (translator.running()) tell([{ type: "notice", level: "info", text, at: now() }])
      await new Promise<void>((resolve) => resting.push(resolve))
    }
    if (ended || closed) throw new Error(down)
    if (leftRunning) {
      const text = `${profile.shortName} started anew for the other mode, which ends a command it had left running`
      tell([{ type: "notice", level: "info", text, at: now() }])
    }
    goOnFrom(link ?? at, { mode })
    link = null
    await at.client.close()
    await open()
  }

  // Null once a message may go out; else why it may not. Asked before each one, as a `git pull` can bring what the
  // agent runs by itself.
  async function refusal(): Promise<string | null> {
    for (let asked = false; ; asked = true) {
      const gate = profile.gate(cwd)
      if (gate === null) return null
      if (gate.trust === "refused" || asked || !options.askFolder) return waitsFor(profile, gate)
      // oxlint-disable-next-line no-await-in-loop -- once, for the user's answer
      await options.askFolder()
    }
  }

  // The reply to a prompt: its turn is over. A process that went away ends the turn itself.
  function done(at: Link, reply: Reply): void {
    if (!reply.ok && !(reply.error instanceof RpcError)) {
      busy = false
      return
    }
    const read = reply.ok ? promptEnd.safeParse(reply.result) : null
    over(
      at,
      reply.ok
        ? translator.end(read?.success ? read.data : promptEnd.parse({}), now())
        : translator.fail(said(profile, reply.error), now()),
    )
  }

  // Sends the prompt; what kept it from going out, or null.
  async function go(prompt: Prompt, late: boolean): Promise<string | null> {
    busy = true
    try {
      const refused = await refusal()
      if (refused !== null) return stay(refused)
      if (ended || closed) return stay(down)
      await changing
      if (!link) await open()
      const back = await takeCut(null)
      if (back !== null) return stay(back)
      await changing
      const at = link
      if (!at) return stay(down)
      if (closed) {
        await at.client.close()
        return stay(down)
      }
      rehold(at)
      const carried = copy
      copy = null
      const text = [carried?.textFor(prompt.images.length) ?? "", textOf(prompt)].filter(Boolean).join("\n\n")
      if (past.length === 0 && withoutHandoff(text) !== text) ownTitle = title ?? titleOf(prompt.text)
      const images = [...prompt.images, ...(carried?.images ?? [])]
      const blocks = [
        ...(text === "" ? [] : [{ type: "text", text }]),
        ...images.map(({ mediaType, base64 }) => ({ type: "image", mimeType: mediaType, data: base64 })),
      ]
      planned = null
      went(at, prompt.id, text)
      tell(translator.open(prompt, late, now()))
      at.client.call("session/prompt", { sessionId: at.session, prompt: blocks }, (reply) => done(at, reply))
      return null
    } catch (error) {
      return stay(problemText(error))
    }
  }

  function stay(problem: string): string {
    busy = false
    return problem
  }

  // Puts the prompt into the running turn; false when the agent does not take it there.
  async function steer(at: Link, prompt: Prompt): Promise<boolean> {
    // The agents run a command only as a message of its own.
    if (prompt.delivery !== "steer" || prompt.text.startsWith("/") || stopping) return false
    const way = profile.steer(prompt, textOf(prompt), at.session)
    if (way === null || (await refusal()) !== null) return false
    if (profile.took) return translator.running() && link === at && steerLate(at, prompt, way)
    try {
      if (!profile.taken(await at.client.request(way.method, way.params))) return false
    } catch (error) {
      log.info(`${profile.binary} took no message into its turn`, error instanceof RpcError ? { code: error.code } : "")
      return false
    }
    went(at, prompt.id, textOf(prompt))
    tell(translator.steered(prompt, now()))
    return true
  }

  function steerLate(at: Link, prompt: Prompt, way: NonNullable<ReturnType<Profile["steer"]>>): Promise<boolean> {
    return new Promise((settle) => {
      const one: Late = { prompt, text: textOf(prompt), own: false, settle }
      untold.push(one)
      at.client.call(way.method, way.params, (reply) => {
        if (one.own) return done(at, reply)
        const index = untold.indexOf(one)
        if (index < 0) return
        untold.splice(index, 1)
        if (untold.length === 0 && !translator.running()) busy = false
        settle(false)
      })
    })
  }

  // The agent says that a message is in the turn, or does its work after the turn's end.
  function tookLate(at: Link, update: SessionUpdate): void {
    const text = profile.took?.(update) ?? null
    const own = !translator.running() && WORK.has(update.kind)
    const index = own
      ? 0
      : text === null
        ? -1
        : Math.max(
            0,
            untold.findIndex((one) => one.text === text),
          )
    const [one] = index < 0 ? [] : untold.splice(index, 1)
    if (!one) return
    one.own = own
    went(at, one.prompt.id, one.text)
    tell(own ? translator.open(one.prompt, false, now()) : translator.steered(one.prompt, now()))
    one.settle(true)
  }

  function went(at: Link, id: PromptId, text: string): void {
    past.push({ id, key: keyFor(text, past), text })
    remember(at)
  }

  // The user's settings can have changed since the last message.
  function rehold(at: Link): void {
    const held = at.launch.mode ?? heldIn(at.launch, readKept(at.session).binds)
    if (held?.id === at.held?.id) return
    at.held = held
    tellOptions(at, null)
    tellLoose(at)
  }

  // Goes back to before the prompt, in the session itself.
  async function cutAt(at: Link, before: PromptId): Promise<void> {
    const points = await profile.branches?.points(asker(profile, at.client), at.session)
    const index = points ? pointOf(before, past, points) : null
    if (index === null) throw new Error(`${profile.shortName} has no record of that message to go back to`)
    if (!(await profile.branches?.cut(asker(profile, at.client), at.session, index)))
      throw new Error(`${profile.shortName} did not go back`)
    const from = past.findIndex(({ id }) => id === before)
    if (from >= 0) past = past.slice(0, from)
    remember(at)
  }

  // An agent that cannot go back goes on in a new session, which gets the conversation up to there as text.
  async function startOver(at: Link, made: Copy | null): Promise<void> {
    const { state, client, launch, options: before, session } = at
    const next = await enter(client, launch, state, null)
    past = []
    copy = made
    settled(next)
    const model = modelOf(before)
    if (model !== null) await pickModel(next, model).catch((error: unknown) => untaken("model", error))
    const effort = effortOf(before)
    if (effort !== null) await pickEffort(next, effort).catch((error: unknown) => untaken("effort", error))
    await pickMode(next, modeOf(before, at.held))
    client.request("session/close", { sessionId: session }).catch(() => undefined)
    const text = `${profile.shortName} can't rewind a session, so this chat continues in a new one. ${profile.shortName} gets the earlier messages as text and reads files again. The old session is in /resume.`
    tell([{ type: "notice", level: "info", text, at: now() }])
  }

  // Null once the pending cut is taken; else why it was not.
  async function takeCut(make: ((window: number) => Copy | null) | null): Promise<string | null> {
    const before = pendingCut
    if (before === null || !link) return null
    try {
      if (profile.branches) await cutAt(link, before)
      else {
        if (make === null) return `${profile.shortName} did not go back`
        await startOver(link, make(translator.context().window || COPY_WINDOW))
      }
      pendingCut = null
      return null
    } catch (error) {
      return problemText(error)
    }
  }

  // What the next process starts with to take the place of this one.
  function goOnFrom(before: Link, more: Partial<StartOptions>): void {
    const model = modelOf(before.options)
    options = {
      ...options,
      model: model === null ? options.model : { provider: null, id: model },
      effort: effortOf(before.options) ?? options.effort,
      ...more,
    }
    // The agents keep nothing of a session without a message.
    if (past.length === 0) source = null
    commands.clear()
    leftRunning = false
  }

  // The same session goes on in a new process, as it was.
  async function restart(saved: RestartOptions): Promise<Outcome> {
    if (!ended || closed) return { ok: false, problem: `${profile.shortName} is still running` }
    const before = link
    tell([{ type: "starting", at: now() }])
    if (before)
      goOnFrom(before, {
        mode: saved.mode ?? modeOf(before.options, before.held),
        defaultMode: saved.defaultMode,
        mcpServers: saved.mcpServers ?? options.mcpServers,
        ownMcp: saved.ownMcp ?? options.ownMcp,
      })
    link = null
    busy = false
    stopping = false
    ended = false
    try {
      await open()
      tell([{ type: "ready", at: now() }])
      return { ok: true, note: null }
    } catch (error) {
      ended = true
      const problem = problemText(error)
      tell([
        { type: "ended", problem: error instanceof Crashed ? error.end : { text: problem, detail: [] }, at: now() },
      ])
      return { ok: false, problem }
    }
  }

  // The name and the prompts that waited, one turn each.
  const free = () => !busy && !ended && !closed
  async function goOn(): Promise<void> {
    if (free()) await sendName()
    while (free()) {
      const prompt = waiting.shift()
      if (!prompt) return
      // oxlint-disable-next-line no-await-in-loop -- in the order they were sent
      const problem = await go(prompt, true)
      if (problem !== null)
        tell([
          { type: "user.dropped", prompt: prompt.id, at: now() },
          { type: "notice", level: "warning", text: problem, at: now() },
        ])
    }
  }

  function sendName(): Promise<void> {
    const command = naming
    // A command is a message too, and none may go out unasked.
    if (command === null || !link || profile.gate(cwd) !== null) return Promise.resolve()
    const { client, session } = link
    naming = null
    busy = true
    muted = true
    return new Promise((resolve) =>
      client.call("session/prompt", { sessionId: session, prompt: [{ type: "text", text: command }] }, () => {
        busy = false
        muted = false
        rest()
        resolve()
      }),
    )
  }

  async function send(prompt: Prompt): Promise<Outcome> {
    if (ended || closed) return { ok: false, problem: down }
    if (busy || waiting.length > 0) {
      const at = waiting.length === 0 && translator.running() ? link : null
      if (at && (await steer(at, prompt))) return { ok: true, note: null }
      waiting.push(prompt)
      // The turn can have ended meanwhile.
      void goOn()
      return { ok: true, note: null }
    }
    const problem = await go(prompt, prompt.waits === true)
    if (problem === null) return { ok: true, note: null }
    void goOn()
    return { ok: false, problem }
  }

  function interrupt(): Promise<Outcome> {
    if (ended || closed || !link) return Promise.resolve({ ok: false, problem: down })
    if (!translator.running()) {
      tell([{ type: "interrupt", state: "refused", at: now() }])
      return Promise.resolve({ ok: false, problem: `${profile.shortName} is not running a turn` })
    }
    stopping = true
    tell([{ type: "interrupt", state: "asked", at: now() }])
    link.client.notify("session/cancel", { sessionId: link.session })
    tools?.cancel()
    tell(asks.cancel(now()))
    return Promise.resolve({ ok: true, note: null })
  }

  // A prompt sent right after a switch waits for it, so it runs with it; one switch at a time.
  let changing: Promise<unknown> = Promise.resolve()
  // `later`: what the start takes instead while there is no process yet.
  function switchTo(later: Partial<StartOptions>, run: (at: Link) => Promise<void>): Promise<Outcome> {
    const picked = changing.then(async (): Promise<Outcome> => {
      if (ended || closed) return { ok: false, problem: down }
      if (!link) {
        options = { ...options, ...later }
        return { ok: true, note: null }
      }
      try {
        await run(link)
        return { ok: true, note: null }
      } catch (error) {
        return { ok: false, problem: problemText(error) }
      }
    })
    changing = picked
    return picked
  }

  async function nameIt(name: string): Promise<void> {
    if (!link) return
    const way = profile.rename(name, link.session)
    if ("method" in way) await link.client.request(way.method, way.params)
    else {
      naming = way.command
      void goOn()
    }
    ownTitle = null
    title = name
    tell([{ type: "title", title: name, at: now() }])
  }

  async function stopTask(id: TaskId): Promise<Outcome> {
    const task = translator.taskOf(id)
    if (ended || closed || !link || !task) return { ok: false, problem: "It is not running any more" }
    const stopped = await profile.stopTask?.(asker(profile, link.client), link.session, task)
    return stopped ? { ok: true, note: null } : { ok: false, problem: `${profile.shortName} did not stop it` }
  }

  async function rename(name: string): Promise<Outcome> {
    if (ended || closed || !link) return { ok: false, problem: down }
    try {
      await nameIt(name)
      return { ok: true, note: null }
    } catch (error) {
      return { ok: false, problem: problemText(error) }
    }
  }

  const gate = profile.gate(cwd)
  if (gate?.holds === "start") {
    const none = optionsOf({})
    const mode = modeOf(none, undefined)
    tell([
      { type: "lists", lists: { modes: modeRows(none, undefined) }, at: now() },
      { type: "mode", mode, at: now() },
    ])
  } else
    await open().catch(async (error: unknown) => {
      await tools?.close()
      throw error
    })
  tell([{ type: "ready", at: now() }])
  if (gate?.trust === "refused") tell([{ type: "notice", level: "warning", text: gate.refusal, at: now() }])

  const no = (what: string) => () =>
    Promise.resolve<Outcome>({ ok: false, problem: `${what} is not there for ${profile.name} yet` })
  return {
    kind: profile.id,
    get session() {
      return { agent: profile.id, id: link?.session ?? source ?? "" }
    },
    version,
    caps: capsOf(profile),
    events: out,
    send,
    interrupt,
    withdraw(id: PromptId) {
      const at = waiting.findIndex((prompt) => prompt.id === id)
      if (at < 0) return Promise.resolve(false)
      waiting.splice(at, 1)
      tell([{ type: "user.withdrawn", prompt: id, at: now() }])
      return Promise.resolve(true)
    },
    answer(id, reply) {
      if (!tools?.answer(id, reply)) tell(asks.answer(id, reply, now()))
      return Promise.resolve()
    },
    restart,
    async close() {
      if (closed) return
      closed = true
      rest()
      tools?.cancel()
      tell(asks.cancel(now(), true))
      if (options.ephemeral && link && !ended) await dropped(link)
      await link?.client.close()
      await tools?.close()
      tell([{ type: "ended", problem: null, at: now() }])
      out.end()
    },
    setMode: (mode) => switchTo({ mode }, (at) => pickMode(at, mode)),
    setModel: (model) => switchTo({ model }, (at) => pickModel(at, model.id)),
    setEffort: (effort) => switchTo({ effort }, (at) => (effort === null ? Promise.resolve() : pickEffort(at, effort))),
    setExtraEffort: no("Extra effort"),
    setThinking: no("Hiding the thinking"),
    rename,
    cut(before) {
      if (ended || closed) return Promise.resolve({ ok: false, problem: down })
      if (!past.some(({ id }) => id === before))
        return Promise.resolve({
          ok: false,
          problem: `${profile.shortName} has no record of that message to go back to`,
        })
      pendingCut = before
      return Promise.resolve({ ok: true, note: null })
    },
    undoCut() {
      pendingCut = null
      return Promise.resolve({ ok: true, note: null })
    },
    async goBack(make) {
      const problem = await takeCut(make)
      return problem === null ? { ok: true, note: null } : { ok: false, problem }
    },
    refresh(list: ListName) {
      if (link && (list === "models" || list === "modes")) tellOptions(link, null)
    },
    tasks: { stop: stopTask, background: no("Sending to the background") },
    mcp: { toggle: no("MCP"), reconnect: no("MCP"), login: no("MCP") },
    skills: { toggle: no("Switching skills"), reload: no("Reloading skills") },
    permissions: { remove: no("Removing a rule") },
    settings: {
      rows: () => Promise.reject(new Error(`${profile.name} has no settings here yet`)),
      write: no("Settings"),
    },
    context: () =>
      Promise.resolve({
        model: (link && modelOf(link.options)) ?? "",
        ...translator.context(),
        categories: [],
        files: [],
        tools: [],
      }),
    usage: () => Promise.reject(new Error(`${profile.name} has no usage report here yet`)),
    files: (query) => suggestFiles(query),
    setClientTools: no("New tools in an open session"),
    setMcpServers: no("New MCP servers in an open session"),
  }
}

export function acpKind(
  profile: Profile,
  deps: Partial<Deps> = {},
): Omit<AgentKind, "start"> & { start(options: AcpStart): Promise<AcpAgent> } {
  const merged = { ...realDeps(profile), ...deps }
  // The sessions another process had open when their history was read, which is right before they open.
  const held = new Set<string>()
  const { oneShot } = profile
  const oneShots = oneShot ? createOneShots({ ...profile, oneShot }, merged) : null
  let swept = false
  function sweepOnce(): void {
    if (!swept)
      oneShots
        ?.sweep()
        .catch((error: unknown) => log.warn(`${profile.binary}: copies of side requests stay`, errorText(error)))
    swept = true
  }
  return {
    id: profile.id,
    name: profile.name,
    shortName: profile.shortName,
    caps: capsOf(profile),
    detect: () => merged.detect(),
    async start(options) {
      const agent = await start(profile, options, merged)
      if (!options.ephemeral) sweepOnce()
      return agent
    },
    ...(oneShots ? { oneShot: oneShots.ask, stopOneShots: oneShots.stop } : {}),
    sessions: (cwd) => listSessions(profile, merged, cwd),
    history: (ref) =>
      readHistory(profile, merged, ref.id, (yes) => {
        if (yes) held.add(ref.id)
        else held.delete(ref.id)
      }),
    ...(profile.branches
      ? {
          remove: {
            loses: `${profile.shortName} deletes the chat for good.`,
            run: (ref) => removeSession(profile, merged, ref.id),
            shared: (ref, prompts) => Promise.try(() => sharedWith(ref.id, prompts)),
          },
        }
      : {}),
    ...(profile.branches ? { heldElsewhere: (ref) => Promise.resolve(held.has(ref.id)) } : {}),
    search: (query, refs, signal, found) => searchSessions(profile, merged, query, refs, signal, found),
    listModels: () => listModels(profile, merged),
    ...(profile.account ? { limits: () => readLimits(profile, merged) } : {}),
  }
}
