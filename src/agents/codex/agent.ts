// One Codex thread on a `codex app-server` of its own, spawned in the session's folder. The kind's lists read a
// short-lived app-server each.
import { join } from "node:path"
import { instructionsFor } from "../../agent/yellowcode-prompt.ts"
import { appVersion } from "../../build-info.ts"
import {
  SignInNeeded,
  type Agent,
  type AgentKind,
  type Detection,
  type Prompt,
  type RestartOptions,
  type StartOptions,
} from "../../agent/agent.ts"
import type { AgentEvent, SessionInfo } from "../../agent/events.ts"
import type { EffortId, ModeId, ModelRef, Outcome, PromptId, TaskId } from "../../agent/ids.ts"
import type { ListName, McpServerRow, ModeRow, SkillRow } from "../../agent/lists.ts"
import { log } from "../../log/log.ts"
import { MOD_SERVER_PREFIX } from "../../mods/host.ts"
import { defaultProvider } from "./allow.ts"
import { createAsks } from "./asks.ts"
import { CODEX, CODEX_CAPS, CODEX_NAME } from "./caps.ts"
import { dynamicTools } from "./client-tools.ts"
import { needsOwn, ownServers, threadMcp } from "./mcp-config.ts"
import { createCuts } from "./cut.ts"
import { detect, findBinary } from "./detect.ts"
import { historyPage, turnOf } from "./history.ts"
import { commandRows, findFiles, readMcp, readSkills, STARTUP } from "./lists.ts"
import {
  accessAfter,
  accessFields,
  accessOf,
  accessOfSettings,
  collaboration,
  fixedMode,
  modeRows,
  PLAN,
  READ_ONLY,
  sameAccess,
  startFields,
  withAccess,
  type Access,
} from "./modes.ts"
import { readModels } from "./models.ts"
import { cachedWindows, withWindows } from "./models-cache.ts"
import { removeThread, searchThreads, sharedPrompts } from "./saved.ts"
import { listSessions } from "./sessions.ts"
import { createSettings } from "./settings.ts"
import { createDelivery } from "./steer.ts"
import { accountLimits, allLimits, limitsOf } from "./usage.ts"
import { answerOnce } from "./titles.ts"
import { createTranslator } from "./translate.ts"
import { folderTrusted } from "../../trust/folder.ts"
import { trustArgs } from "./trust.ts"
import { rpcClient, type Incoming, type Rpc } from "./transport.ts"
import { RpcError } from "../shared/json-rpc.ts"
import { Crashed, crashOf, startFailure, stdioTransport, type Transport } from "../shared/stdio.ts"
import { mcpStartup, oauthDone, oauthLogin, skillsWriteResult } from "./wire/lists.ts"
import { createNotificationReader, type Notification } from "./wire/notifications.ts"
import { collaborationModes, permissionProfiles, type CodexModel, type ThreadSettings } from "./wire/settings.ts"
import {
  accountResult,
  initializeResult,
  rateLimitsResult,
  resultOf,
  terminalsPage,
  terminateResult,
  threadStartResult,
} from "./wire/thread.ts"
import { errorText } from "../../errors.ts"
import { createQueue } from "../shared/queue.ts"
import { notBuilt } from "../shared/not-built.ts"
import { contextTotal } from "../shared/calls.ts"

const START_MS = 15_000
const GONE = { text: "Codex stopped responding", detail: [] }
const SIGN_IN = "Sign in with `codex login`"
const HELD = "Codex has this session open in another program"
const DOWN = "Codex is not connected"
const NEXT_TURN = "Codex takes it from the next turn"
const IDLE = "Codex is not running a turn"
// app-server's words when another app-server writes the thread.
const WRITER = /already has an active writer/
const TITLE_MS = 30_000

export { CODEX_COMMANDS } from "./lists.ts"

// `goBack` takes the pending cut now, at `before`, the oldest prompt the chat hides (null: the pending one), so the
// chat shows the next prompt only once the conversation went back.
export type CodexAgent = Agent & { goBack(before: PromptId | null): Promise<Outcome> }

export type Deps = {
  detect(): Promise<Detection>
  // A new app-server in `cwd`.
  spawn(cwd: string): Transport
  // What YellowCode tells app-server it is.
  appVersion: string
  // Whether the folder has the user's yes; without it Codex's own MCP servers start outside of it.
  trusted(cwd: string): boolean
  // Opens an MCP server's login page in the browser; false when it could not.
  openUrl(url: string): Promise<boolean>
}

function spawnServer(cwd: string): Transport {
  const binary = findBinary()
  if (!binary) throw new Error("Codex is not installed")
  // stderr is Codex's own log; it is left unread.
  return stdioTransport({
    command: [binary, "app-server", ...trustArgs(cwd)],
    cwd,
    env: process.env,
    name: "codex app-server",
  })
}

const OPENER = process.platform === "darwin" ? "open" : "xdg-open"

async function openUrl(url: string): Promise<boolean> {
  try {
    return (await Bun.spawn([OPENER, url], { env: process.env, stdout: "ignore", stderr: "ignore" }).exited) === 0
  } catch {
    return false
  }
}

// The address comes from the MCP server, so only a web page goes to the system opener.
function webPage(url: string): boolean {
  try {
    const protocol = new URL(url).protocol
    return protocol === "https:" || protocol === "http:"
  } catch {
    return false
  }
}

const realDeps: Deps = {
  detect: () => detect(),
  spawn: spawnServer,
  appVersion: appVersion,
  trusted: (cwd) => folderTrusted(cwd),
  openUrl,
}

const later = notBuilt("Codex")

function within<T>(promise: Promise<T>, what: string, ms = START_MS): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${what} did not answer`)), ms)
  })
  return Promise.race([promise, late]).finally(() => clearTimeout(timer))
}

// "yellowcode/0.165.0 (Mac OS 15.0; arm64) ..." gives "0.165.0".
const versionOf = (userAgent: string) => /\/(\d+\.\d+\.\d+\S*)/.exec(userAgent)?.[1] ?? null

async function usable(deps: Deps): Promise<string> {
  const found = await deps.detect()
  if (!found.installed) throw new Error("Codex is not installed")
  if (found.blocked) throw new Error(found.blocked)
  return found.version
}

// The skills folders hold for the whole app-server and are not kept with a thread, so each one gets them again.
async function addSkills(rpc: Rpc, skills: readonly string[]): Promise<void> {
  if (skills.length === 0) return
  const extraRoots = skills.map((folder) => join(folder, "skills"))
  await within(rpc.request("skills/extraRoots/set", { extraRoots }), "Codex").catch((error: unknown) =>
    log.warn("codex: the skills folders did not go on", { code: error instanceof RpcError ? error.code : null }),
  )
}

// A spawned app-server after the handshake. With `signIn`, one nobody is signed in to is closed again: YellowCode
// never signs in itself. `limited`: the sign-in has usage limits to read.
async function connect(
  deps: Deps,
  cwd: string,
  signIn: boolean,
  skills: readonly string[] = [],
): Promise<{ rpc: Rpc; version: string | null; limited: boolean }> {
  const rpc = rpcClient(deps.spawn(cwd))
  try {
    const init = resultOf(
      await within(
        rpc.request("initialize", {
          clientInfo: { name: "yellowcode", title: "YellowCode", version: deps.appVersion },
          capabilities: { experimentalApi: true, requestAttestation: false },
        }),
        "Codex",
      ),
      initializeResult,
      "initialize",
    )
    if (init.kind !== "ok") throw new Error("Codex did not say what it is")
    rpc.notify("initialized")
    await addSkills(rpc, skills)
    let limited = false
    if (signIn) {
      const account = resultOf(await within(rpc.request("account/read", {}), "Codex"), accountResult, "account/read")
      if (account.kind === "ok" && !account.value.signedIn) throw new SignInNeeded(SIGN_IN, "codex login")
      limited = account.kind === "ok" && account.value.limited
    }
    return { rpc, version: versionOf(init.value.userAgent), limited }
  } catch (error) {
    const failure = error instanceof SignInNeeded ? error : await startFailure("Codex", rpc.exited, error)
    await rpc.close()
    throw failure
  }
}

// The user's plugins, hooks and apps stay off. The MCP servers of the user's config go off only with ownMcp.
const PLAIN = { "features.plugins": false, "features.hooks": false, "features.apps": false }

// Only the plugins: the user's hooks and apps stay.
const NO_PLUGINS = { "features.plugins": false }
// Codex's own memory neither reads nor writes here, and no other Codex later draws memories from this thread.
const MEMORY_OFF = { "features.memories": false, "memories.generate_memories": false }

function withConfig(...parts: Record<string, unknown>[]) {
  const config: Record<string, unknown> = {}
  for (const part of parts) Object.assign(config, part)
  return Object.keys(config).length === 0 ? {} : { config }
}

const UNREAD = (name: string) => `Codex did not say which MCP servers it has, so ${name} is off here.`

// The thread's MCP overrides: ours over Codex's own servers, which are read for it first.
async function mcpConfig(rpc: Rpc, options: StartOptions, untrusted: boolean): Promise<Record<string, unknown>> {
  const { mcpServers, ownMcp, cwd } = options
  if (!untrusted && !needsOwn(mcpServers, ownMcp)) return {}
  const reply = await rpc.request("config/read", { cwd, includeLayers: true }).then(
    (read) => ({ read }),
    (error: unknown) => {
      // The error can quote the config, so only its code goes to the log.
      log.warn("codex: config/read failed", { code: error instanceof RpcError ? error.code : null })
      return null
    },
  )
  // They would run in the folder as Codex has them.
  if (!reply && untrusted) throw new Error("Codex did not say which MCP servers it has")
  // Without Codex's own servers a shared one cannot be made safe against a namesake. A mod's has a name of its own.
  const mods = mcpServers.filter((server) => server.name.startsWith(MOD_SERVER_PREFIX))
  const {
    config,
    held,
    replaced,
    left = [],
  } = reply
    ? threadMcp(mcpServers, ownServers(reply.read), ownMcp, cwd, untrusted)
    : {
        ...threadMcp(mods, new Map(), undefined, cwd),
        held: mcpServers
          .filter((server) => !mods.includes(server))
          .map(({ name }) => ({ name, problem: UNREAD(name) })),
      }
  for (const { name, problem } of held) {
    log.warn("shared MCP server held", { name, problem })
    options.mcpHeld?.(name, problem)
  }
  for (const { name, different } of replaced) options.mcpReplaced?.(name, different)
  for (const name of left) options.mcpOff?.(name)
  return config
}

// The thread `start` makes, resumes or copies, with Codex's reply. A new one starts in `mode` and on the model asked
// for, when they are given.
async function openThread(rpc: Rpc, options: StartOptions, deps: Deps, mode: ModeId | null = null) {
  const { resume, model } = options
  if (options.ephemeral && resume !== null) throw new Error("A session Codex does not keep cannot resume")
  const mcp = await mcpConfig(rpc, options, !deps.trusted(options.cwd))
  const off = options.ownPlugins === false ? NO_PLUGINS : {}
  const developerInstructions = instructionsFor(options.instructions)
  const memory = options.ownMemory === false ? MEMORY_OFF : {}
  // What a resumed thread and every later copy of it are opened with.
  const carried = withConfig(mcp, off, memory)
  const sent =
    resume === null
      ? rpc.request("thread/start", {
          cwd: options.cwd,
          historyMode: "paginated",
          developerInstructions,
          dynamicTools: dynamicTools(options.clientTools),
          ...(options.ephemeral ? { ephemeral: true } : {}),
          ...withConfig(mcp, off, options.plain ? PLAIN : {}, memory),
          ...(mode === null ? {} : startFields(mode)),
          ...(model === null ? {} : { model: model.id }),
          ...(model?.provider ? { modelProvider: model.provider } : {}),
        })
      : resume.fork
        ? rpc.request("thread/fork", {
            threadId: resume.ref.id,
            excludeTurns: true,
            developerInstructions,
            ...carried,
            ...(resume.at === null ? {} : { beforeTurnId: await turnOf(rpc, resume.ref.id, resume.at) }),
          })
        : rpc.request("thread/resume", {
            threadId: resume.ref.id,
            excludeTurns: true,
            developerInstructions,
            ...carried,
          })
  const reply = await sent.catch((error: unknown) => {
    throw error instanceof RpcError && WRITER.test(error.message) ? new Error(HELD) : error
  })
  const opened = resultOf(reply, threadStartResult, "thread")
  if (opened.kind !== "ok") throw new Error("Codex did not give the session")
  if (resume !== null && options.ownMemory === false) await markMemoryOff(rpc, opened.value.thread.id)
  return { ...opened.value, carried }
}

// A thread keeps the mark it was made with, so one from before is marked by hand.
async function markMemoryOff(rpc: Rpc, threadId: string): Promise<void> {
  await rpc
    .request("thread/memoryMode/set", { threadId, mode: "disabled" })
    .catch((error: unknown) => log.warn("codex: thread/memoryMode/set failed", error))
}

// What a thread runs with, as the reply that opened it says. `effort` null is the model's own default.
function runsWith(opened: Awaited<ReturnType<typeof openThread>>): {
  access: Access
  collaboration: string
  provider: string
  model: string
  effort: string | null
} {
  return {
    access: {
      approval: opened.approvalPolicy,
      sandbox: opened.sandbox,
      profile: opened.activePermissionProfile?.id ?? null,
    },
    collaboration: opened.collaborationMode?.mode ?? "default",
    provider: opened.modelProvider,
    model: opened.model,
    effort: opened.reasoningEffort ?? null,
  }
}

// Images go as `data:` urls, which the echo of the prompt gives back.
function inputOf(prompt: Prompt): unknown[] {
  const images = prompt.images.map((image) => ({
    type: "image",
    url: `data:${image.mediaType};base64,${image.base64}`,
  }))
  const alone = images.length === 0 && prompt.context === null
  const text = prompt.text !== "" || alone ? [{ type: "text", text: prompt.text, text_elements: [] }] : []
  const context = prompt.context === null ? [] : [{ type: "text", text: prompt.context, text_elements: [] }]
  return [...context, ...text, ...images]
}

async function start(options: StartOptions, deps: Deps): Promise<CodexAgent> {
  const detected = await usable(deps)
  const connected = await connect(deps, options.cwd, true, options.skills)
  let { rpc, version } = connected
  const chosen = options.mode ?? (options.resume ? null : options.defaultMode)
  const opened = await openThread(rpc, options, deps, chosen === PLAN ? null : chosen).catch(async (error: unknown) => {
    const failure = await startFailure("Codex", rpc.exited, error)
    await rpc.close()
    throw failure
  })
  // A cut in a legacy thread moves the session to a copy.
  let session = opened.thread.id
  let legacy = opened.thread.historyMode === "legacy"
  let carried = opened.carried
  const out = createQueue<AgentEvent>()
  // What the thread runs with, as Codex last said.
  const now = runsWith(opened)
  const access = () => accessOf(now.access.approval, now.access.sandbox, now.access.profile)
  const planning = () => now.collaboration === PLAN
  const mode = () => (planning() ? PLAN : access())
  // The access Plan gives back when it ends; the thread itself is read-only until then.
  let held: { mode: ModeId; fields: Record<string, unknown> } | null = null
  const beneath = () => held?.mode ?? access()
  // A finished plan goes on in the access the user had before it.
  const translator = createTranslator(session, { cwd: opened.cwd, provider: opened.modelProvider, afterPlan: beneath })
  const read = createNotificationReader()
  let lastAt = opened.thread.updatedAt * 1000
  let ended = false
  let closed = false
  let closing: Promise<void> = Promise.resolve()
  let thinking = options.thinking
  // The thread's name as YellowCode last set it.
  let named = opened.thread.name ?? null
  // The lists as last read, once something asked for them.
  let catalog: CodexModel[] | null = null
  let modes: ModeRow[] | null = null
  let skills: SkillRow[] | null = null
  let servers: McpServerRow[] | null = null
  // Each read of a list is numbered; an answer that a newer read overtook is not told.
  const reads = { skills: 0, mcp: 0 }
  // Servers' startup states told while the servers were being read, which the read may not have seen yet.
  const startups = new Map<string, McpServerRow["state"]>()
  const config = createSettings(() => rpc, opened.cwd)
  // A prompt sent right after a settings change waits for it, so it runs with the new settings.
  let settling: Promise<unknown> = Promise.resolve()
  // Taken at once, so a change that reads a list first is waited for too.
  function changing<T>(change: Promise<T>): Promise<T> {
    settling = Promise.allSettled([settling, change])
    return change
  }
  // Until Codex refuses one, a change made during a turn goes to that turn too.
  let turnUpdates = true
  const tell = (...events: AgentEvent[]) => {
    for (const event of events) out.push(event)
  }
  const asks = createAsks({
    get thread() {
      return session
    },
    cwd: opened.cwd,
    lookup: translator,
    tools: () => options.clientTools,
    tell: (events) => tell(...events),
    at: () => lastAt,
  })

  const effort = () => now.effort ?? catalog?.find((model) => model.id === now.model)?.defaultReasoningEffort ?? null
  // What was told last; `effort` is not told until it is known.
  const told = { mode: mode(), model: now.model, provider: now.provider, effort: effort() }

  // What changed since it was last told.
  function changes(): AgentEvent[] {
    const events: AgentEvent[] = []
    if (mode() !== told.mode) {
      const rows = modes && withAccess(modes, now.access)
      if (rows !== modes && rows) events.push({ type: "lists", lists: { modes: rows }, at: lastAt })
      events.push({ type: "mode", mode: mode(), at: lastAt })
    }
    if (now.model !== told.model || now.provider !== told.provider)
      events.push({ type: "model", model: { provider: now.provider, id: now.model }, at: lastAt })
    if (effort() !== told.effort && effort() !== null) events.push({ type: "effort", effort: effort(), at: lastAt })
    Object.assign(told, { mode: mode(), model: now.model, provider: now.provider, effort: effort() })
    return events
  }

  function settled(settings: ThreadSettings): AgentEvent[] {
    const planned = planning()
    Object.assign(now, {
      access: accessOfSettings(settings),
      collaboration: settings.collaborationMode?.mode ?? now.collaboration,
      provider: settings.modelProvider,
      model: settings.model,
      effort: settings.effort ?? null,
    })
    if (planned && !planning()) held = null
    return changes()
  }

  // The main thread's notifications that need a request of ours: a turn's end (which of its commands run on, what
  // happens to the prompts that waited), the queue, and a cut. Each awaits its reply here, so what follows comes after.
  async function turnEvents(notification: Notification): Promise<AgentEvent[]> {
    const params: object = notification.params
    const main = "threadId" in params && params.threadId === session
    if (main && notification.method === "turn/completed") {
      starting = null
      const ours = interrupting === notification.params.turn.id
      if (ours) interrupting = null
      const shells = await background()
      const events = delivery.told(translator.notification(notification, lastAt))
      return [...shells, ...events, ...(await delivery.turnEnded(ours, lastAt))]
    }
    if (main && notification.method === "thread/queue/changed") await delivery.queueChanged()
    if (main && notification.method === "thread/reverted") {
      const before = await cuts.reverted()
      if (before !== null) return [{ type: "cut", before, at: lastAt }]
    }
    return delivery.told(translator.notification(notification, lastAt))
  }

  // Commands still running as the turn ends go on in the background when Codex lists them.
  async function background(): Promise<AgentEvent[]> {
    if (translator.lingering().length === 0) return []
    const listed = resultOf(
      await within(rpc.request("thread/backgroundTerminals/list", { threadId: session }), "Codex").catch(() => null),
      terminalsPage,
      "thread/backgroundTerminals/list",
    )
    return translator.backgrounded(listed.kind === "ok" ? listed.value.data : [], lastAt)
  }

  async function handle(own: Rpc, message: Incoming): Promise<void> {
    if (message.type === "request") {
      asks.request(own, message.id, message.method, message.params)
      tell({ type: "seen", at: lastAt })
      return
    }
    if (message.type === "unreadable") {
      tell({ type: "unreadable", what: "codex", at: lastAt })
      return
    }
    lastAt = message.at ?? lastAt
    if (listChanged(message.method, message.params)) {
      tell({ type: "seen", at: lastAt })
      return
    }
    const found = read(message.method, message.params, message.at)
    if (
      found.kind === "notification" &&
      found.notification.method === "thread/settings/updated" &&
      found.notification.params.threadId === session
    ) {
      const events = settled(found.notification.params.threadSettings)
      tell(...(events.length > 0 ? events : [{ type: "seen" as const, at: lastAt }]))
      return
    }
    if (found.kind === "notification" && found.notification.method === "serverRequest/resolved")
      asks.resolved(own, found.notification.params.requestId)
    if (found.kind === "notification") {
      tell(...(await turnEvents(found.notification)))
      stopStarted()
    } else if (found.kind === "unreadable") tell({ type: "unreadable", what: found.what, at: lastAt })
    else tell({ type: "seen", at: lastAt })
  }

  async function pump(own: Rpc): Promise<void> {
    for await (const message of own.incoming) {
      try {
        // oxlint-disable-next-line no-await-in-loop -- in the order Codex sent them
        await handle(own, message)
      } catch (error) {
        // A turn whose end is lost would stay open for good, so that one still ends the session.
        if (message.type === "notification" && message.method === "turn/completed") throw error
        log.error("codex: cannot translate a message", error)
        // Codex waits for an answer to what it asks.
        if (message.type === "request") own.fail(message.id, -32603, "YellowCode could not read the request")
        tell({ type: "unreadable", what: "codex", at: lastAt })
      }
    }
    if (closed || own !== rpc) return
    ended = true
    const problem = await crashOf("Codex", own.exited)
    if (closed) return
    asks.gone()
    delivery.gone()
    tell(...translator.gone(lastAt), { type: "ended", problem, at: lastAt })
  }

  const follow = (own: Rpc) =>
    void pump(own).catch((error: unknown) => {
      log.error("codex: the message pump failed", error)
      if (closed || ended || own !== rpc) return
      ended = true
      asks.gone()
      delivery.gone()
      closing = own.close()
      // The failure may come from the translator itself; the chat still has to hear that the session ended.
      let left: AgentEvent[] = []
      try {
        left = translator.gone(lastAt)
      } catch (failure) {
        log.error("codex: cannot settle the open steps", failure)
      }
      tell(...left, { type: "ended", problem: GONE, at: lastAt })
    })

  const info: SessionInfo = {
    id: session,
    model: { provider: opened.modelProvider, id: opened.model },
    mode: mode(),
    cwd: opened.cwd,
    version: version ?? detected,
    tools: [],
    mcpServers: [],
    skills: [],
    commands: [],
    subagents: [],
    plugins: [],
    authSource: "none",
  }
  // Codex's turn our interrupt stops.
  let interrupting: string | null = null
  // A turn asked for that has not begun: there is none to interrupt yet, so an Esc waits for it.
  let starting: { stop: boolean } | null = null
  const delivery = createDelivery({ rpc: () => rpc, thread: () => session, running: () => translator.running() })
  const cuts = createCuts({
    developerInstructions: instructionsFor(options.instructions),
    rpc: () => rpc,
    thread: () => session,
    legacy: () => legacy,
    config: () => carried,
    lookup: translator,
    forked(copy) {
      session = copy.thread.id
      legacy = copy.thread.historyMode === "legacy"
      translator.moved(session)
      if (planning()) void changing(update(collaboration(PLAN, now.model, now.effort)))
      if (options.ownMemory === false) void markMemoryOff(rpc, session)
      info.id = session
      tell({ type: "info", info: { ...info }, at: lastAt })
    },
  })

  tell(
    { type: "ready", at: lastAt },
    { type: "info", info: { ...info }, at: lastAt },
    { type: "model", model: { provider: opened.modelProvider, id: opened.model }, at: lastAt },
    ...(told.effort === null ? [] : [{ type: "effort" as const, effort: told.effort, at: lastAt }]),
  )
  follow(rpc)
  if (connected.limited) void readLimits()

  // Every limit the account has; Codex's later updates come one limit at a time.
  async function readLimits(): Promise<void> {
    const reply = resultOf(
      await within(rpc.request("account/rateLimits/read", {}), "Codex").catch(() => null),
      rateLimitsResult,
      "account/rateLimits/read",
    )
    if (reply.kind !== "ok" || ended || closed) return
    for (const limits of allLimits(reply.value)) {
      const event = limitsOf(limits)
      if (event) tell({ ...event, at: lastAt })
    }
  }

  // A settings change for the turns to come; `live` ones also go to the turn that runs, where Codex takes them (its
  // feature step_model_switching), else from the next turn.
  async function update(fields: Record<string, unknown>, live = false): Promise<Outcome> {
    if (ended || closed) return { ok: false, problem: DOWN }
    const turn = live && turnUpdates ? translator.running() : null
    const sent = rpc.request("thread/settings/update", { threadId: session, ...fields })
    const inTurn =
      turn === null ? null : rpc.request("turn/settings/update", { threadId: session, turnId: turn, ...fields })
    void changing(Promise.allSettled([sent, inTurn]))
    try {
      await sent
    } catch (error) {
      return { ok: false, problem: errorText(error) }
    }
    const took = await inTurn?.then(
      () => true,
      () => false,
    )
    if (took === false) turnUpdates = false
    return { ok: true, note: live && translator.running() !== null && took !== true ? NEXT_TURN : null }
  }

  async function readModes(): Promise<ModeRow[]> {
    const listed = resultOf(
      await rpc.request("collaborationMode/list", {}).catch(() => null),
      collaborationModes,
      "collaborationMode/list",
    )
    const plan = listed.kind === "ok" && listed.value.data.some((row) => row.mode === PLAN)
    const profiles = resultOf(
      await rpc.request("permissionProfile/list", { cwd: opened.cwd }).catch(() => null),
      permissionProfiles,
      "permissionProfile/list",
    )
    modes = modeRows(plan, profiles.kind === "ok" ? profiles.value.data : [])
    return modes
  }

  async function tellModes(): Promise<void> {
    const rows = await readModes()
    if (ended || closed) return
    const known = withAccess(rows, now.access)
    tell({ type: "lists", lists: { modes: known }, at: lastAt }, { type: "mode", mode: mode(), at: lastAt })
  }

  async function tellModels(): Promise<void> {
    const listed = await readModels(rpc, opened.cwd, now.provider).catch(() => null)
    if (!listed || ended || closed) return
    catalog = listed.catalog
    tell({ type: "lists", lists: { models: listed.groups }, at: lastAt }, ...changes())
  }

  // Skills come with the commands they add.
  async function tellSkills(forceReload = false): Promise<boolean> {
    const asked = ++reads.skills
    const listed = await readSkills(rpc, opened.cwd, forceReload)
    if (!listed || asked !== reads.skills || ended || closed) return listed !== null
    // Codex lists skills for the folder, not the thread, so a thread with plugins off still gets their skills here.
    const rows = options.ownPlugins === false ? listed.filter((row) => row.plugin === null) : listed
    skills = rows
    tell({ type: "lists", lists: { skills: rows, commands: commandRows(rows) }, at: lastAt })
    return true
  }

  async function tellServers(): Promise<void> {
    const asked = ++reads.mcp
    startups.clear()
    const rows = await readMcp(rpc, session)
    if (!rows || asked !== reads.mcp || ended || closed) return
    for (const row of rows) row.state = startups.get(row.name) ?? row.state
    if (JSON.stringify(rows) === JSON.stringify(servers)) return
    servers = rows
    tell({ type: "lists", lists: { mcp: servers }, at: lastAt })
  }

  // The notifications that change a list, which the translator does not read; false for any other.
  function listChanged(method: string, params: unknown): boolean {
    if (method === "skills/changed") void tellSkills()
    else if (method === "mcpServer/startupStatus/updated") {
      const started = mcpStartup.safeParse(params)
      const state = started.success ? STARTUP[started.data.status] : undefined
      if (!started.success || state === undefined || (started.data.threadId ?? session) !== session) return true
      startups.set(started.data.name, state)
      const known = servers?.find((row) => row.name === started.data.name)
      if (!servers || !known || known.state === state) return true
      servers = servers.map((row) => (row === known ? { ...row, state, status: started.data.status } : row))
      tell({ type: "lists", lists: { mcp: servers }, at: lastAt })
    } else if (method === "mcpServer/oauthLogin/completed") {
      const done = oauthDone.safeParse(params)
      if (done.success && !done.data.success)
        tell({ type: "notice", level: "warning", text: `Codex couldn't log in to ${done.data.name}`, at: lastAt })
      void tellServers()
    } else return false
    return true
  }

  function refresh(list: ListName): void {
    if (ended || closed) return
    if (list === "modes") void tellModes()
    if (list === "models") void tellModels()
    if (list === "commands" || list === "skills") void tellSkills()
    if (list === "mcp") void tellServers()
  }

  async function toggleSkill(id: string, on: boolean): Promise<Outcome> {
    if (ended || closed) return { ok: false, problem: DOWN }
    const reply = resultOf(
      await rpc.request("skills/config/write", { path: id, enabled: on }).catch(() => null),
      skillsWriteResult,
      "skills/config/write",
    )
    if (reply.kind !== "ok") return { ok: false, problem: `Codex did not turn the skill ${on ? "on" : "off"}` }
    await tellSkills()
    if (reply.value.effectiveEnabled !== on)
      return { ok: false, problem: `Codex keeps this skill ${on ? "off" : "on"}` }
    return { ok: true, note: null }
  }

  async function reloadSkills(): Promise<Outcome> {
    if (ended || closed) return { ok: false, problem: DOWN }
    return (await tellSkills(true)) ? { ok: true, note: null } : { ok: false, problem: "Codex did not list its skills" }
  }

  // Codex reloads every server's config at once; the thread's servers start again from it.
  async function reloadServers(): Promise<Outcome> {
    if (ended || closed) return { ok: false, problem: DOWN }
    try {
      await within(rpc.request("config/mcpServer/reload", {}), "Codex")
    } catch (error) {
      return { ok: false, problem: errorText(error) }
    }
    await tellServers()
    return { ok: true, note: null }
  }

  // Codex waits for the browser's answer on a port of its own and says when the login is done.
  async function loginServer(name: string): Promise<Outcome> {
    if (ended || closed) return { ok: false, problem: DOWN }
    let reply
    try {
      reply = resultOf(
        await within(rpc.request("mcpServer/oauth/login", { name, threadId: session }), "Codex"),
        oauthLogin,
        "mcpServer/oauth/login",
      )
    } catch (error) {
      return { ok: false, problem: errorText(error) }
    }
    if (reply.kind !== "ok") return { ok: false, problem: `Codex did not start a login for ${name}` }
    if (!webPage(reply.value.authorizationUrl))
      return { ok: false, problem: "Codex gave a login address that is not a web page" }
    if (!(await deps.openUrl(reply.value.authorizationUrl)))
      return { ok: false, problem: "The login page did not open in the browser" }
    return { ok: true, note: "Finish the login in the browser" }
  }

  // Codex keeps the access with the thread, so it is held here while the thread plans; one lost with a crash leaves the
  // thread read-only. `under`: the access to give back in place of the one the thread has.
  async function startPlan(under?: ModeId): Promise<Outcome> {
    const profiled = now.access.profile !== null
    const picked = under === undefined || under === beneath() ? null : accessFields(under, profiled)
    const before = held
    if (under !== undefined && picked !== null) held = { mode: under, fields: picked }
    else held ??= { mode: access(), fields: sameAccess(now.access) }
    if (planning() && access() === READ_ONLY) return { ok: true, note: null }
    const done = await switchTo(PLAN, accessFields(READ_ONLY, profiled) ?? {})
    if (!done.ok) held = before
    return done
  }

  // Codex says what changed only after its reply, and the next switch may come before that.
  async function switchTo(kind: string, fields: Record<string, unknown>): Promise<Outcome> {
    const changed = kind === now.collaboration ? {} : collaboration(kind, now.model, now.effort)
    const done = await update({ ...fields, ...changed })
    if (done.ok) Object.assign(now, { collaboration: kind, access: accessAfter(now.access, fields) })
    return done
  }

  // For a thread that opened in Plan.
  async function goOnPlanning(): Promise<void> {
    const done = await setMode(PLAN)
    if (done.ok) return
    const text = `Plan mode is not read-only here: ${done.problem}`
    tell({ type: "notice", level: "warning", text, at: lastAt })
  }

  // An access switch leaves Plan. The mode itself is told when Codex says it changed.
  async function switchMode(id: ModeId, under?: ModeId): Promise<Outcome> {
    if (ended || closed) return { ok: false, problem: DOWN }
    const listed = fixedMode(id) || (modes ?? (await readModes())).some((row) => row.id === id && row.available)
    if (listed && id === PLAN) return startPlan(under)
    const fields =
      id === beneath() ? (held?.fields ?? {}) : listed ? accessFields(id, now.access.profile !== null) : null
    if (fields === null) return { ok: false, problem: `Codex has no mode ${id}` }
    if (!planning() && Object.keys(fields).length === 0) return { ok: true, note: null }
    const done = await switchTo("default", fields)
    if (done.ok) held = null
    return done
  }

  async function switchModel(choice: ModelRef): Promise<Outcome> {
    if (ended || closed) return { ok: false, problem: DOWN }
    if (choice.provider !== null && choice.provider !== now.provider)
      return { ok: false, problem: `Codex runs another provider's models in a new session only` }
    if (catalog === null) await tellModels()
    if (!catalog?.some((model) => model.id === choice.id))
      return { ok: false, problem: `Codex has no model ${choice.id}` }
    return choice.id === now.model ? { ok: true, note: null } : update({ model: choice.id }, true)
  }

  // No level is the model's own default.
  async function switchEffort(level: EffortId | null): Promise<Outcome> {
    if (ended || closed) return { ok: false, problem: DOWN }
    if (catalog === null) await tellModels()
    const model = catalog?.find((row) => row.id === now.model)
    const wanted = level ?? model?.defaultReasoningEffort ?? null
    if (wanted === null || wanted === effort()) return { ok: true, note: null }
    if (model && !model.supportedReasoningEfforts.some((row) => row.reasoningEffort === wanted))
      return { ok: false, problem: `Codex has no effort ${wanted} for this model` }
    return update({ effort: wanted }, true)
  }

  // One switch at a time: each goes by what the one before left.
  let switching: Promise<unknown> = Promise.resolve()
  let leaving = false
  function setMode(id: ModeId, _asks?: boolean, under?: ModeId): Promise<Outcome> {
    const next = switching.then(() => switchMode(id, under))
    switching = Promise.allSettled([next])
    return changing(next)
  }
  const setModel = (choice: ModelRef) => changing(switchModel(choice))
  const setEffort = (level: EffortId | null) => changing(switchEffort(level))

  // Shown thinking is Codex's reasoning summary, for this session only.
  async function setThinking(shown: boolean): Promise<Outcome> {
    if (shown === thinking) return { ok: true, note: null }
    const outcome = await update({ summary: shown ? "auto" : "none" }, true)
    if (outcome.ok) thinking = shown
    return outcome
  }

  if (chosen === PLAN || (chosen !== null && options.resume && chosen !== mode())) await setMode(chosen)
  else if (planning()) await goOnPlanning()

  async function send(prompt: Prompt): Promise<Outcome> {
    if (ended || closed) return { ok: false, problem: DOWN }
    const own = translator.running() === null && starting === null ? (starting = { stop: false }) : null
    const sent = await deliver(prompt)
    if (!sent.ok && own !== null && starting === own) {
      starting = null
      if (own.stop) tell({ type: "interrupt", state: "refused", at: lastAt })
    }
    return sent
  }

  // Text and images; commands and kept text wait for their caps. Thinking shows as Codex's reasoning summary. During
  // a turn the prompt is steered into it, or queued.
  async function deliver(prompt: Prompt): Promise<Outcome> {
    if (cuts.pending() !== null) {
      const back = await cuts.goBack(null)
      if (!back.ok) return back
    }
    await settling
    if (prompt.command?.name === "compact") return compact(prompt)
    // A /compact whose turn never came must not show in this prompt's turn.
    translator.compacting(null)
    try {
      await delivery.send(prompt, [...inputOf(prompt), ...skillOf(prompt)], thinking ? "auto" : "none")
      return { ok: true, note: null }
    } catch (error) {
      return { ok: false, problem: errorText(error) }
    }
  }

  // A skill typed as a command goes along with the text, which keeps the command as typed.
  function skillOf(prompt: Prompt): unknown[] {
    const name = prompt.command?.name
    const skill = name ? skills?.find((row) => row.enabled && row.command === name) : undefined
    return skill ? [{ type: "skill", name: skill.name, path: skill.id }] : []
  }

  // Codex runs the compaction as a turn of its own, which shows the prompt.
  async function compact(prompt: Prompt): Promise<Outcome> {
    if (translator.running() !== null) return { ok: false, problem: "Codex compacts between turns only" }
    if (prompt.command?.args) return { ok: false, problem: "Codex's /compact takes no instructions" }
    translator.compacting({ id: prompt.id, text: prompt.text })
    try {
      await within(rpc.request("thread/compact/start", { threadId: session }), "Codex")
      return { ok: true, note: null }
    } catch (error) {
      translator.compacting(null)
      return { ok: false, problem: errorText(error) }
    }
  }

  // Codex says the new name back, which the chat takes as the title.
  async function rename(title: string): Promise<Outcome> {
    if (ended || closed) return { ok: false, problem: DOWN }
    if (title === named) return { ok: true, note: null }
    try {
      await within(rpc.request("thread/name/set", { threadId: session, name: title }), "Codex")
      named = title
      return { ok: true, note: null }
    } catch (error) {
      log.warn("codex: rename failed", errorText(error))
      return { ok: false, problem: errorText(error) }
    }
  }

  async function interrupt(): Promise<Outcome> {
    if (ended || closed) return { ok: false, problem: DOWN }
    const turn = translator.running()
    if (turn === null && starting === null) {
      tell({ type: "interrupt", state: "refused", at: lastAt })
      return { ok: false, problem: IDLE }
    }
    tell({ type: "interrupt", state: "asked", at: lastAt })
    if (turn !== null) return stopTurn(turn)
    if (starting !== null) starting.stop = true
    return { ok: true, note: null }
  }

  function stopStarted(): void {
    const turn = translator.running()
    if (turn === null || starting === null) return
    const { stop } = starting
    starting = null
    if (stop) void stopTurn(turn)
  }

  // The turn's end comes as its own notification.
  async function stopTurn(turn: string): Promise<Outcome> {
    interrupting = turn
    try {
      await within(rpc.request("turn/interrupt", { threadId: session, turnId: turn }), "Codex")
      tell({ type: "interrupt", state: "answered", at: lastAt })
      return { ok: true, note: null }
    } catch (error) {
      if (interrupting === turn) interrupting = null
      tell({ type: "interrupt", state: "refused", at: lastAt })
      return { ok: false, problem: errorText(error) }
    }
  }

  // A background shell is terminated, a subagent's turn interrupted.
  async function stopTask(id: TaskId): Promise<Outcome> {
    if (ended || closed) return { ok: false, problem: DOWN }
    const process = translator.shell(id)
    const turn = process === null ? translator.childTurn(id) : null
    if (process === null && turn === null) return { ok: false, problem: "Codex is not running this task" }
    tell(...translator.stopping(id, lastAt))
    try {
      if (process === null) {
        await within(rpc.request("turn/interrupt", { threadId: id, turnId: turn }), "Codex")
        return { ok: true, note: null }
      }
      const reply = resultOf(
        await within(
          rpc.request("thread/backgroundTerminals/terminate", { threadId: session, processId: process }),
          "Codex",
        ),
        terminateResult,
        "thread/backgroundTerminals/terminate",
      )
      if (reply.kind === "ok" && reply.value.terminated) return { ok: true, note: null }
      translator.refused(id)
      return { ok: false, problem: "Codex did not stop the task" }
    } catch (error) {
      translator.refused(id)
      return { ok: false, problem: errorText(error) }
    }
  }

  // The same thread goes on in a new app-server, in the mode it showed.
  async function restart(saved: RestartOptions): Promise<Outcome> {
    if (!ended || closed) return { ok: false, problem: "Codex is still running" }
    tell({ type: "starting", at: lastAt })
    const wanted = mode()
    try {
      await closing
      const next = await connect(deps, options.cwd, true, options.skills)
      let reopened
      try {
        if (saved.mcpServers) options = { ...options, mcpServers: saved.mcpServers, ownMcp: saved.ownMcp }
        reopened = await openThread(
          next.rpc,
          {
            ...options,
            resume: { ref: { agent: CODEX, id: session }, fork: false, at: null },
          },
          deps,
        )
      } catch (error) {
        const failure = await startFailure("Codex", next.rpc.exited, error)
        await next.rpc.close()
        throw failure
      }
      if (closed) {
        await next.rpc.close()
        return { ok: false, problem: DOWN }
      }
      rpc = next.rpc
      version = next.version ?? version
      ended = false
      starting = null
      carried = reopened.carried
      thinking = saved.thinking
      Object.assign(now, runsWith(reopened))
      tell({ type: "ready", at: lastAt }, ...changes())
      follow(rpc)
      if (wanted !== mode()) await setMode(wanted)
      else if (planning()) await goOnPlanning()
      return { ok: true, note: null }
    } catch (error) {
      const problem = errorText(error)
      const end = error instanceof Crashed ? error.end : { text: problem, detail: [] }
      tell({ type: "ended", problem: end, at: lastAt })
      return { ok: false, problem }
    }
  }

  return {
    kind: CODEX,
    get session() {
      return { agent: CODEX, id: session }
    },
    version: version ?? detected,
    caps: CODEX_CAPS,
    events: out,
    send,
    interrupt,
    async withdraw(prompt) {
      const gone = await delivery.withdraw(prompt)
      if (gone) tell({ type: "user.withdrawn", prompt, at: Date.now() })
      return gone
    },
    answer(id, reply) {
      asks.answer(id, reply)
      return Promise.resolve()
    },
    restart,
    async close() {
      if (leaving) return
      leaving = true
      // A switch on its way decides what access is given back; with no answer in time the thread stays as it is.
      const settledMode = await within(switching, "Codex", 1000).then(
        () => true,
        () => false,
      )
      closed = true
      if (settledMode && held !== null && !ended && planning())
        await within(rpc.request("thread/settings/update", { threadId: session, ...held.fields }), "Codex", 1000).catch(
          (error: unknown) => log.warn("codex: the plan's thread stays read-only", errorText(error)),
        )
      await rpc.close()
      asks.gone()
      tell({ type: "ended", problem: null, at: lastAt })
      out.end()
    },
    setMode,
    modeBeneath: beneath,
    setModel,
    setEffort,
    setExtraEffort: later("extra effort"),
    setThinking,
    rename,
    cut(before) {
      cuts.cut(before)
      return Promise.resolve({ ok: true, note: null })
    },
    undoCut() {
      cuts.undo()
      return Promise.resolve({ ok: true, note: null })
    },
    goBack: (before) => cuts.goBack(before),
    refresh,
    tasks: { stop: stopTask, background: later("background now") },
    mcp: { toggle: later("MCP on and off"), reconnect: () => reloadServers(), login: loginServer },
    skills: { toggle: toggleSkill, reload: reloadSkills },
    permissions: { remove: later("permissions") },
    settings: {
      rows: () => (ended || closed ? Promise.reject(new Error(DOWN)) : config.rows()),
      write: (id, value) => (ended || closed ? Promise.resolve({ ok: false, problem: DOWN }) : config.write(id, value)),
    },
    context: () => Promise.resolve(contextTotal(now.model, translator.meter.used(), translator.meter.window())),
    usage: () => Promise.reject(new Error("Codex usage is not built yet")),
    files: (query) => (ended || closed ? Promise.resolve([]) : findFiles(rpc, opened.cwd, query)),
    setClientTools: later("client tools"),
    setMcpServers: later("MCP servers"),
  }
}

export function startCodex(options: StartOptions, deps: Partial<Deps> = {}): Promise<CodexAgent> {
  return start(options, { ...realDeps, ...deps })
}

export function codexKind(deps: Partial<Deps> = {}): Omit<AgentKind, "start"> & {
  start(options: StartOptions): Promise<CodexAgent>
} {
  const merged = { ...realDeps, ...deps }
  // Checked once per kind, until it fails.
  let checked: Promise<string> | null = null
  // A short-lived app-server for one read; nobody needs to be signed in to read what is on disk.
  async function reading<T>(cwd: string, use: (rpc: Rpc) => Promise<T>): Promise<T> {
    checked ??= usable(merged)
    await checked.catch((error: unknown) => {
      checked = null
      throw error
    })
    const { rpc } = await connect(merged, cwd, false)
    try {
      return await use(rpc)
    } finally {
      await rpc.close()
    }
  }
  return {
    id: CODEX,
    name: CODEX_NAME,
    caps: CODEX_CAPS,
    detect: () => {
      checked = null
      return merged.detect()
    },
    start: (options) => start(options, merged),
    sessions: (cwd) => reading(cwd, (rpc) => listSessions(rpc, cwd)),
    remove: {
      loses: "Codex deletes the chat for good.",
      run: (ref) => reading(process.cwd(), (rpc) => removeThread(rpc, ref.id)),
      shared: (ref, prompts) => reading(process.cwd(), (rpc) => sharedPrompts(rpc, ref.id, prompts)),
    },
    search: (query, refs, signal, found) =>
      reading(process.cwd(), (rpc) => searchThreads(rpc, query, refs, signal, found)),
    // Any folder will do for reading a thread by its id.
    history: (ref, cursor) => reading(process.cwd(), (rpc) => historyPage(rpc, ref.id, cursor)),
    // No thread is opened, so nothing is kept.
    listModels: (cwd) =>
      reading(cwd, async (rpc) => {
        const { groups } = await readModels(rpc, cwd, await defaultProvider(rpc, cwd))
        return withWindows(groups, cachedWindows())
      }),
    async limits(cwd) {
      const { rpc, limited } = await connect(merged, cwd, true)
      try {
        if (!limited) return { plan: null, windows: [] }
        const asked = await within(rpc.request("account/rateLimits/read", {}), "Codex").catch((error: unknown) => {
          log.warn("codex: the limits were not read", errorText(error))
          throw new Error("Codex did not answer")
        })
        const reply = resultOf(asked, rateLimitsResult, "account/rateLimits/read")
        if (reply.kind !== "ok") throw new Error("unexpected reply")
        return accountLimits(reply.value)
      } finally {
        await rpc.close()
      }
    },
    async oneShot(prompt, cwd, options = {}) {
      try {
        checked ??= usable(merged)
        await checked.catch((error: unknown) => {
          checked = null
          throw error
        })
        const { rpc } = await connect(merged, cwd, true)
        try {
          return await within(
            answerOnce(rpc, prompt, cwd, options.model, options.from),
            "Codex",
            options.timeoutMs ?? TITLE_MS,
          )
        } finally {
          await rpc.close()
        }
      } catch (error) {
        log.warn("codex: one-shot failed", errorText(error))
        options.failed?.(errorText(error))
        return null
      }
    },
  }
}
