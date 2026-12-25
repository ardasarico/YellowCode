// One session of an agent that speaks ACP, on a process of its own started in the session's folder. What differs from
// agent to agent is in its profile. In a folder without the user's yes the process, or the messages, wait where the
// agent would run something of the project by itself.
import { mkdirSync } from "node:fs"
import {
  type Agent,
  type AgentKind,
  type Detection,
  type Prompt,
  SignInNeeded,
  type StartOptions,
} from "../../agent/agent.ts"
import type { AgentEvent, SessionInfo } from "../../agent/events.ts"
import type { ModelRef, ModeId, Outcome, PromptId } from "../../agent/ids.ts"
import type { ListName, ModelGroup } from "../../agent/lists.ts"
import { instructionsFor } from "../../agent/yellowcode-prompt.ts"
import { appVersion } from "../../build-info.ts"
import { suggestFiles } from "../../input/files.ts"
import { log } from "../../log/log.ts"
import { homePath } from "../../paths.ts"
import {
  crashOf,
  queue,
  RpcError,
  type RpcId,
  startFailure,
  stdioTransport,
  type Transport,
} from "../codex/transport.ts"
import { createAsks } from "./asks.ts"
import { ACP_CAPS } from "./caps.ts"
import { blockedBy, detect, findBinary } from "./detect.ts"
import { MODEL, modelGroups, modelOf, modeOf, type Options, optionsOf } from "./options.ts"
import type { Launch, Profile } from "./profile.ts"
import { type AcpClient, acpClient, type Handlers, type Reply } from "./rpc.ts"
import { createTranslator } from "./translate.ts"
import {
  initialized,
  metaOf,
  modelState,
  opened,
  type Opened,
  permissionRequest,
  promptEnd,
  sessionUpdate,
  type SessionUpdate,
  stringAt,
} from "./wire.ts"

const PROTOCOL = 1
const SIGNED_OUT = -32000

export type Deps = {
  detect(): Promise<Detection>
  spawn(cwd: string, launch: Launch): Transport
}

const realDeps = (profile: Profile): Deps => ({
  detect: () => detect(profile),
  spawn(cwd, launch) {
    const binary = findBinary(profile)
    if (!binary) throw new Error(`${profile.name} is not installed`)
    const env = Object.entries({ ...process.env, ...launch.env })
    return stdioTransport({
      command: [binary, ...launch.args],
      cwd,
      env: Object.fromEntries(env.filter((entry): entry is [string, string] => entry[1] !== undefined)),
      name: profile.binary,
    })
  },
})

const now = () => Date.now()
const problemOf = (error: unknown) => (error instanceof Error ? error.message : String(error))

const signedOut = (error: unknown) => error instanceof RpcError && error.code === SIGNED_OUT
const signIn = (profile: Profile) => new SignInNeeded(`Sign in with \`${profile.signIn}\``, profile.signIn)

// The agent's own words for what went wrong, for the screen only.
function said(profile: Profile, error: Error): string {
  if (signedOut(error)) return signIn(profile).message
  if (!(error instanceof RpcError)) return error.message
  const text = typeof error.data === "string" ? error.data : error.message.replace(`${error.method}: `, "")
  return `${profile.shortName}: ${text}`
}

async function usable(profile: Profile, deps: Deps): Promise<string> {
  const found = await deps.detect()
  if (!found.installed) throw new Error(`${profile.name} is not installed`)
  if (found.blocked) throw new Error(`${profile.name} ${found.version} ${found.blocked}`)
  return found.version
}

const NOTHING: Handlers = {
  notification() {},
  request: () => false,
  unreadable() {},
  ended() {},
}

// A new process after the handshake.
async function connect(
  profile: Profile,
  deps: Deps,
  cwd: string,
  launch: Launch,
  handlers: Handlers = NOTHING,
): Promise<{ client: AcpClient; meta: Record<string, unknown>; fail: (error: unknown) => Promise<unknown> }> {
  let transport: Transport
  try {
    transport = deps.spawn(cwd, launch)
  } catch (error) {
    launch.done?.()
    throw error
  }
  const client = acpClient(transport, profile.binary, handlers)
  void client.exited.then(() => launch.done?.())
  // What a start that went wrong throws, once the process is gone.
  const fail = async (error: unknown) => {
    const failure = signedOut(error) ? signIn(profile) : await startFailure(profile.name, client.exited, error)
    await client.close()
    return failure
  }
  try {
    const reply = initialized.safeParse(
      await client.request("initialize", {
        protocolVersion: PROTOCOL,
        clientCapabilities: profile.capabilities,
        clientInfo: { name: "yellowcode", title: "YellowCode", version: appVersion },
      }),
    )
    if (!reply.success || reply.data.protocolVersion !== PROTOCOL)
      throw new Error(`${profile.name} speaks a version of ACP that YellowCode does not know`)
    // What starts can be another version than `--version` told: Copilot picks one from its cache.
    const version = profile.version(
      reply.data.agentInfo?.version ?? stringAt(reply.data, "_meta", "agentVersion") ?? "",
    )
    const old = version === null ? null : blockedBy(profile, version)
    if (old !== null) throw new Error(`${profile.name} ${version} ${old}`)
    return { client, meta: metaOf(reply.data), fail }
  } catch (error) {
    throw await fail(error)
  }
}

type Link = { client: AcpClient; session: string; options: Options; launch: Launch }

async function start(profile: Profile, options: StartOptions, deps: Deps): Promise<Agent> {
  if (options.resume) throw new Error(`${profile.name} cannot open an earlier session here yet`)
  const version = await usable(profile, deps)
  const { cwd } = options
  const down = `${profile.shortName} is not running`
  const instructions = instructionsFor(options.instructions)
  const out = queue<AgentEvent>()
  const tell = (events: AgentEvent[]) => {
    for (const one of events) out.push(one)
  }
  let link: Link | null = null
  let ended = false
  let closed = false
  // A prompt is on its way out or runs; the ones behind it wait here, in order.
  let busy = false
  const waiting: Prompt[] = []
  let stopping = false

  const translator = createTranslator(profile, cwd)
  const asks = createAsks({
    profile,
    cwd,
    translator,
    respond: (id, result) => link?.client.respond(id, result),
  })
  const unreadable = () => tell([{ type: "unreadable", what: profile.binary, at: now() }])

  // Tells what changed since `before`; everything when there is no before.
  function tellOptions(at: Link, before: Options | null): void {
    const mode = modeOf(at.options, at.launch.mode)
    const model = modelOf(at.options)
    const old = before && { mode: modeOf(before, at.launch.mode), model: modelOf(before) }
    if (old?.mode.id !== mode.id)
      tell([
        { type: "lists", lists: { modes: [mode] }, at: now() },
        { type: "mode", mode: mode.id, at: now() },
      ])
    if (old?.model !== model)
      tell([{ type: "model", model: model === null ? null : { provider: null, id: model }, at: now() }])
    const groups = modelGroups(at.options)
    if (!before || JSON.stringify(modelGroups(before)) !== JSON.stringify(groups))
      tell([{ type: "lists", lists: { models: groups }, at: now() }])
  }

  function change(at: Link, next: Partial<Options>): void {
    const before = at.options
    at.options = { ...before, ...next }
    tellOptions(at, before)
  }

  function took(at: Link, one: SessionUpdate): void {
    const { update, session } = one
    if (session === at.session && update?.sessionUpdate === "config_option_update" && update.configOptions)
      change(at, { config: update.configOptions })
    if (session === at.session && update?.sessionUpdate === "current_mode_update") {
      const { currentModeId } = update
      const config = at.options.config.map((row) => (row.id === "mode" ? { ...row, currentValue: currentModeId } : row))
      change(at, { config, modes: { ...at.options.modes, currentModeId } })
    }
    tell(translator.update(one, at.session, now()))
  }

  // Of one process: what it says before its session is known waits for that.
  function handlersFor(state: { link: Link | null; early: SessionUpdate[] }): Handlers {
    return {
      notification(method, params) {
        const at = state.link
        if (method !== "session/update") {
          const all = at && profile.approvesAll(method, params, at.session)
          if (at && all !== null && all !== at.options.approvesAll) change(at, { approvesAll: all })
          return tell([{ type: "seen", at: now() }])
        }
        const update = sessionUpdate(params)
        if (update === null) return unreadable()
        if (at) took(at, update)
        else state.early.push(update)
      },
      request(id: RpcId, method, params) {
        if (method !== "session/request_permission") return false
        const request = permissionRequest.safeParse(params)
        if (!request.success || !state.link) return false
        const { sessionId, toolCall } = request.data
        const { session } = state.link
        const theirs =
          sessionId !== session || profile.ofSubagent({ ...metaOf(toolCall), ...metaOf(request.data) }, session)
        tell(asks.open(id, request.data, theirs, now()))
        return true
      },
      unreadable,
      ended() {
        if (closed || state.link === null || state.link !== link) return
        ended = true
        const { client } = state.link
        void crashOf(profile.name, client.exited).then((problem) => {
          if (closed) return
          tell([
            ...asks.cancel(now(), true),
            ...translator.fail(problem.text, now()),
            { type: "ended", problem, at: now() },
          ])
        })
      },
    }
  }

  async function open(): Promise<Link> {
    const launch = profile.launch(cwd, instructions)
    const state: { link: Link | null; early: SessionUpdate[] } = { link: null, early: [] }
    const { client, fail } = await connect(profile, deps, cwd, launch, handlersFor(state))
    try {
      const made = await new Promise<Link>((resolve, reject: (error: Error) => void) => {
        const taken = (reply: Reply) => {
          if (!reply.ok) return reject(reply.error)
          const session = opened.safeParse(reply.result)
          if (!session.success || !session.data.sessionId)
            return reject(new Error(`${profile.name} opened a session YellowCode cannot read`))
          state.link = { client, session: session.data.sessionId, options: optionsOf(session.data), launch }
          resolve(state.link)
        }
        client.call(
          "session/new",
          { cwd, mcpServers: [], ...(profile.sessionMeta ? { _meta: profile.sessionMeta(instructions) } : {}) },
          taken,
        )
      })
      link = made
      const model = modelOf(made.options)
      const info: SessionInfo = {
        id: made.session,
        model: { provider: null, id: model ?? "" },
        mode: modeOf(made.options, launch.mode).id,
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
      tellOptions(made, null)
      if (launch.notice) tell([{ type: "notice", level: "info", text: launch.notice, at: now() }])
      if (options.model) await pickModel(made, options.model.id).catch((error: unknown) => notPicked(error))
      for (const one of state.early.splice(0)) took(made, one)
      return made
    } catch (error) {
      throw await fail(error)
    }
  }

  const notPicked = (error: unknown) =>
    log.warn(`${profile.binary} did not take the last model`, error instanceof RpcError ? { code: error.code } : "")

  async function pickModel(at: Link, model: string): Promise<void> {
    if (modelOf(at.options) === model) return
    const params = { sessionId: at.session, configId: MODEL, value: model }
    const reply = opened.safeParse(await at.client.request("session/set_config_option", params))
    const config = reply.success ? reply.data.configOptions : undefined
    change(at, {
      config: config ?? at.options.config.map((row) => (row.id === MODEL ? { ...row, currentValue: model } : row)),
    })
  }

  // Null once a message may go out; else why it may not. Asked before each one, as a `git pull` can bring what the
  // agent runs by itself.
  async function refusal(): Promise<string | null> {
    for (let asked = false; ; asked = true) {
      const gate = profile.gate(cwd)
      if (gate === null) return null
      if (gate.trust === "refused") return gate.refusal
      if (asked || !options.askFolder)
        return `${profile.shortName} waits for your answer about this folder · /trust asks it`
      // oxlint-disable-next-line no-await-in-loop -- once, for the user's answer
      await options.askFolder()
    }
  }

  // The reply to a prompt: its turn is over, and what waited goes out. A process that went away ends the turn itself.
  function done(reply: Reply): void {
    busy = false
    if (!reply.ok && !(reply.error instanceof RpcError)) return
    const read = reply.ok ? promptEnd.safeParse(reply.result) : null
    if (stopping) tell([{ type: "interrupt", state: "answered", at: now() }])
    stopping = false
    // An ask it left open has nobody to answer to.
    tell(asks.cancel(now()))
    tell(
      reply.ok
        ? translator.end(read?.success ? read.data : promptEnd.parse({}), now())
        : translator.fail(said(profile, reply.error), now()),
    )
    void goOn()
  }

  // Sends the prompt; what kept it from going out, or null.
  async function go(prompt: Prompt, late: boolean): Promise<string | null> {
    busy = true
    try {
      const refused = await refusal()
      if (refused !== null) return stay(refused)
      if (ended || closed) return stay(down)
      await changing
      const at = link ?? (await open())
      if (closed) {
        await at.client.close()
        return stay(down)
      }
      const text = [...(prompt.context === null ? [] : [prompt.context]), prompt.text].join("\n\n")
      const blocks = [
        ...(text === "" ? [] : [{ type: "text", text }]),
        ...prompt.images.map(({ mediaType, base64 }) => ({ type: "image", mimeType: mediaType, data: base64 })),
      ]
      tell(translator.open(prompt, late, now()))
      at.client.call("session/prompt", { sessionId: at.session, prompt: blocks }, done)
      return null
    } catch (error) {
      return stay(error instanceof Error ? said(profile, error) : problemOf(error))
    }
  }

  function stay(problem: string): string {
    busy = false
    return problem
  }

  // The prompts that waited, one turn each.
  const free = () => !busy && !ended && !closed
  async function goOn(): Promise<void> {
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

  async function send(prompt: Prompt): Promise<Outcome> {
    if (ended || closed) return { ok: false, problem: down }
    if (busy || waiting.length > 0) {
      waiting.push(prompt)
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
    tell(asks.cancel(now()))
    return Promise.resolve({ ok: true, note: null })
  }

  // A prompt sent right after a model switch waits for it, so it runs with it.
  let changing: Promise<unknown> = Promise.resolve()
  function setModel(model: ModelRef): Promise<Outcome> {
    const picked = changing.then(async (): Promise<Outcome> => {
      if (ended || closed) return { ok: false, problem: down }
      // No process yet: the pick goes with its start.
      if (!link) {
        options = { ...options, model }
        return { ok: true, note: null }
      }
      try {
        await pickModel(link, model.id)
        return { ok: true, note: null }
      } catch (error) {
        return { ok: false, problem: error instanceof Error ? said(profile, error) : problemOf(error) }
      }
    })
    changing = picked
    return picked
  }

  function setMode(mode: ModeId): Promise<Outcome> {
    const same = link !== null && modeOf(link.options, link.launch.mode).id === mode
    return Promise.resolve(
      same
        ? { ok: true, note: null }
        : { ok: false, problem: `${profile.shortName}'s mode cannot be switched here yet` },
    )
  }

  const gate = profile.gate(cwd)
  if (gate?.holds === "start") {
    const mode = modeOf(optionsOf({}), undefined)
    tell([
      { type: "lists", lists: { modes: [mode] }, at: now() },
      { type: "mode", mode: mode.id, at: now() },
    ])
  } else await open()
  tell([{ type: "ready", at: now() }])
  if (gate?.trust === "refused") tell([{ type: "notice", level: "warning", text: gate.refusal, at: now() }])

  const no = (what: string) => () =>
    Promise.resolve<Outcome>({ ok: false, problem: `${what} is not there for ${profile.name} yet` })
  return {
    kind: profile.id,
    get session() {
      return { agent: profile.id, id: link?.session ?? "" }
    },
    version,
    caps: ACP_CAPS,
    events: out.items,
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
      tell(asks.answer(id, reply, now()))
      return Promise.resolve()
    },
    restart: no("Going on after a stop"),
    async close() {
      if (closed) return
      closed = true
      tell(asks.cancel(now(), true))
      await link?.client.close()
      tell([{ type: "ended", problem: null, at: now() }])
      out.end()
    },
    setMode,
    setModel,
    setEffort: no("The effort"),
    setExtraEffort: no("Extra effort"),
    setThinking: no("Hiding the thinking"),
    rename: no("Renaming"),
    cut: no("Rewind"),
    undoCut: no("Rewind"),
    refresh(list: ListName) {
      if (link && (list === "models" || list === "modes")) tellOptions(link, null)
    },
    tasks: { stop: no("Stopping a task"), background: no("Sending to the background") },
    mcp: { toggle: no("MCP"), reconnect: no("MCP"), login: no("MCP") },
    skills: { toggle: no("Switching skills"), reload: no("Reloading skills") },
    permissions: { remove: no("Removing a rule") },
    settings: {
      rows: () => Promise.reject(new Error(`${profile.name} has no settings here yet`)),
      write: no("Settings"),
    },
    context: () => Promise.reject(new Error(`${profile.name} has no context report here yet`)),
    usage: () => Promise.reject(new Error(`${profile.name} has no usage report here yet`)),
    files: (query) => suggestFiles(query),
    setClientTools: no("Tools of YellowCode"),
    setMcpServers: no("MCP servers"),
  }
}

// The models, read in an empty folder of ours, so nothing of the project is there to run.
async function listModels(profile: Profile, deps: Deps): Promise<ModelGroup[]> {
  await usable(profile, deps)
  const cwd = homePath("acp")
  mkdirSync(cwd, { recursive: true, mode: 0o700 })
  const { client, meta, fail } = await connect(profile, deps, cwd, profile.launch(cwd, ""))
  try {
    const known = modelState(meta["modelState"])
    const session: Opened = known
      ? opened.parse({ models: known })
      : opened.parse(await client.request("session/new", { cwd, mcpServers: [] }))
    await client.close()
    return modelGroups(optionsOf(session))
  } catch (error) {
    if (signedOut(error) && profile.anyAccount) {
      await client.close()
      const { id, name } = profile.anyAccount
      return modelGroups(optionsOf(opened.parse({ models: { availableModels: [{ modelId: id, name }] } })))
    }
    throw await fail(error)
  }
}

export function acpKind(profile: Profile, deps: Partial<Deps> = {}): AgentKind {
  const merged = { ...realDeps(profile), ...deps }
  return {
    id: profile.id,
    name: profile.name,
    shortName: profile.shortName,
    caps: ACP_CAPS,
    detect: () => merged.detect(),
    start: (options) => start(profile, options, merged),
    // Its sessions are kept by the agent, but YellowCode cannot open them again yet.
    sessions: () => Promise.resolve([]),
    history: () => Promise.reject(new Error(`${profile.name} cannot open an earlier session here yet`)),
    listModels: () => listModels(profile, merged),
  }
}
