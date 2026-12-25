// One pi session on a `pi --mode rpc` of its own, spawned in the session's folder. Commands go to stdin as JSON lines
// and are paired with their responses by id; everything else pi writes is a session event or an extension's request.
import { instructionsFor } from "../../agent/yellowcode-prompt.ts"
import { rmSync } from "node:fs"
import { join } from "node:path"
import type { Agent, AgentKind, Detection, Prompt, RestartOptions, StartOptions } from "../../agent/agent.ts"
import type { AgentEvent, SessionInfo } from "../../agent/events.ts"
import type { EffortId, ModelRef, ModeId, Outcome, PromptId } from "../../agent/ids.ts"
import type { CommandRow, ListName, ModeRow } from "../../agent/lists.ts"
import { suggestFiles } from "../../input/files.ts"
import { log } from "../../log/log.ts"
import { homePath } from "../../paths.ts"
import { keptReply } from "../../protocol/outgoing.ts"
import { folderTrusted } from "../../trust/folder.ts"
import { Crashed, crashOf, queue, startFailure, stdioTransport, type Exit, type Transport } from "../codex/transport.ts"
import { searchFiles } from "../find-text.ts"
import { createAsks } from "./asks.ts"
import { PI, PI_CAPS, PI_NAME } from "./caps.ts"
import { extensionData, extensionFile, heldIn, MCP_VAR, piMcp, replaces } from "./mcp.ts"
import { detect } from "./detect.ts"
import { historyPage } from "./history.ts"
import { modelGroups, readModels, type PiModel } from "./models.ts"
import { promptMap, type PromptMap } from "./prompts.ts"
import { findSession, listSessions, readSession, removeSession, saidIn, sessionPaths } from "./sessions.ts"
import { answerOnce } from "./titles.ts"
import { createTranslator, type Via } from "./translate.ts"
import {
  clearedQueue,
  commands,
  event,
  forked,
  forkMessages,
  levels,
  promptReply,
  response,
  stateOf,
  stats,
  type State,
} from "./wire.ts"

const REQUEST_MS = 60_000
const GONE = { text: "Pi stopped responding", detail: [] }
const DOWN = "Pi is not running"
const IDLE = "Pi is not running a turn"

// Pi asks no approval for any tool; the prompt shows this mode in the warning colors.
export const NO_APPROVALS: ModeRow = {
  id: "no-approvals",
  label: "no approvals",
  description: "Pi runs every tool without asking",
  kind: "bypass",
  cycle: false,
  available: true,
  group: null,
}

export type Deps = {
  detect(): Promise<Detection>
  // A new `pi --mode rpc` in `cwd`, with `args` after it and `env` over YellowCode's own.
  spawn(cwd: string, args: string[], env?: Record<string, string>): Transport
  prompts: PromptMap
  // Where the MCP extension's copy is written.
  extensions: string
  // Where pi's folders are found (PI_CODING_AGENT_DIR and the like).
  env: Record<string, string | undefined>
}

const realDeps: Deps = {
  detect: () => detect(),
  prompts: promptMap(homePath("pi-prompts")),
  extensions: homePath("pi-extensions"),
  env: process.env,
  spawn: (cwd, args, env = {}) =>
    stdioTransport({
      command: ["pi", "--mode", "rpc", folderTrusted(cwd) ? "--approve" : "--no-approve", ...args],
      cwd,
      env: {
        ...Object.fromEntries(
          Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined),
        ),
        ...env,
      },
      name: "pi",
    }),
}

const now = () => Date.now()
const notYet = (what: string): Outcome => ({ ok: false, problem: `Pi ${what} is not built yet` })
const later = (what: string) => () => Promise.resolve(notYet(what))
const problemOf = (error: unknown) => (error instanceof Error ? error.message : String(error))

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

// Pi runs /compact over its own RPC command; get_commands does not list it.
const COMPACT: CommandRow = {
  name: "compact",
  description: "Summarize the conversation to free up context",
  argumentHint: "[instructions]",
  aliases: [],
  builtin: true,
  setting: null,
  knob: null,
}

type Client = {
  // `ms`: how long to wait for the answer, null as long as pi runs.
  command(type: string, fields?: Record<string, unknown>, ms?: number | null): Promise<unknown>
  // Answers an extension UI request; pi sends no response to it.
  answer(id: string, reply: Record<string, unknown>): void
  // pi's lines that are not responses, in order. Ends when pi does.
  events: AsyncIterable<unknown>
  exited: Promise<Exit>
  close(): Promise<void>
}

function client(transport: Transport): Client {
  let next = 0
  const waiting = new Map<string, { type: string; resolve(data: unknown): void; reject(error: Error): void }>()
  const lines = queue<unknown>()
  // Nothing answers once pi's output ended, and a write to it reports nothing.
  let done = false
  void (async () => {
    for await (const raw of transport.messages) {
      const reply = response.safeParse(raw)
      if (!reply.success) {
        lines.push(raw)
        continue
      }
      // The answer to a compaction ends its turn, so it is also read in its place among the events.
      if (reply.data.command === "compact") lines.push(raw)
      const id = reply.data.id
      const pending = id === undefined ? undefined : waiting.get(id)
      if (!pending || id === undefined) {
        log.warn("pi: a response to no command", reply.data.command)
        continue
      }
      waiting.delete(id)
      if (reply.data.success) pending.resolve(reply.data.data)
      else pending.reject(new Error(reply.data.error ?? `pi refused ${pending.type}`))
    }
    done = true
    for (const pending of waiting.values()) pending.reject(new Error(DOWN))
    waiting.clear()
    lines.end()
  })()
  return {
    command(type, fields = {}, ms = REQUEST_MS) {
      if (done) return Promise.reject(new Error(DOWN))
      const id = `yc-${++next}`
      return new Promise((resolve, reject) => {
        const late = () => {
          waiting.delete(id)
          reject(new Error(`pi did not answer ${type}`))
        }
        const timer = ms === null ? undefined : setTimeout(late, ms)
        waiting.set(id, {
          type,
          resolve: (data) => {
            clearTimeout(timer)
            resolve(data)
          },
          reject: (error) => {
            clearTimeout(timer)
            reject(error)
          },
        })
        try {
          transport.send({ id, type, ...fields })
        } catch (error) {
          waiting.delete(id)
          clearTimeout(timer)
          reject(error instanceof Error ? error : new Error(String(error)))
        }
      })
    },
    answer(id, reply) {
      transport.send({ type: "extension_ui_response", id, ...reply })
    },
    events: lines.items,
    exited: transport.exited,
    close: () => transport.close(),
  }
}

function commandRows(data: unknown): CommandRow[] {
  const parsed = commands.safeParse(data)
  if (!parsed.success) return []
  return parsed.data.commands.map((row) => ({
    name: row.name,
    description: row.description ?? "",
    argumentHint: "",
    aliases: [],
    builtin: false,
    setting: null,
    knob: null,
  }))
}

async function usable(deps: Deps): Promise<string> {
  const detected = await deps.detect()
  if (!detected.installed) throw new Error("Pi is not installed")
  return detected.version
}

async function open(
  deps: Deps,
  cwd: string,
  args: string[],
  env: Record<string, string> = {},
): Promise<{ pi: Client; state: State }> {
  const pi = client(deps.spawn(cwd, args, env))
  try {
    const state = stateOf(await pi.command("get_state"))
    if (!state) throw new Error("Pi gave a state YellowCode cannot read")
    return { pi, state }
  } catch (error) {
    const failure = await startFailure("Pi", pi.exited, error)
    await pi.close()
    throw failure
  }
}

// What a resume opens with: the session itself, a copy of it, or (with `at`) the session, which a fork then copies
// up to before that prompt.
function sessionArgs(options: StartOptions): string[] {
  const resume = options.resume
  if (options.ephemeral) {
    if (resume) throw new Error("A session Pi does not keep cannot resume")
    return ["--no-session"]
  }
  if (!resume) return []
  if (resume.fork && resume.at === null) return ["--fork", resume.ref.id]
  return ["--session-id", resume.ref.id]
}

// Plain: without the user's extensions (pi's plugins and hooks) and MCP servers.
// YellowCode's instructions go with every start, as pi keeps no system prompt in the session.
const leanArgs = (options: StartOptions) => [
  ...(options.plain ? ["--no-extensions", "--no-mcp"] : []),
  // Pi keeps no skills folder with a session, so every start gives them again.
  ...options.skills.flatMap((folder) => ["--skill", join(folder, "skills")]),
  "--append-system-prompt",
  instructionsFor(options.instructions),
]

export const openArgs = (options: StartOptions) => [...sessionArgs(options), ...leanArgs(options)]

// Pi's built-in extensions besides MCP: local models, and the two tools its MCP tools are called through.
const BUILT_IN = ["builtin:llama.cpp", "builtin:codemode", "builtin:tool-search"]

// Plugins Off: pi finds no extensions by itself. That also drops its built-in ones, so they are named again, MCP
// unless this start turns pi's MCP off. An older pi is not known to take the names.
export function pluginArgs(options: StartOptions, version: string, flags: readonly string[]): string[] {
  if (options.ownPlugins !== false || options.plain || !replaces(version)) return []
  const kept = flags.includes("--no-mcp") ? BUILT_IN : [...BUILT_IN, "builtin:mcp"]
  return ["--no-extensions", ...kept.flatMap((name) => ["-e", name])]
}

// The MCP and plugin part of a start: the flags, our extension with the servers in a file its env variable names, and
// the servers pi cannot take, which are reported. `done` removes the file, once pi is up or did not come up.
function mcpLaunch(
  options: StartOptions,
  version: string,
  deps: Deps,
): { args: string[]; env: Record<string, string>; done: () => void } {
  const mcp = piMcp(options, version, folderTrusted(options.cwd) ? null : options.cwd)
  const { extension, held } = mcp
  const flags = [...mcp.flags, ...pluginArgs(options, version, mcp.flags)]
  for (const { name, problem } of held) {
    log.warn("shared MCP server held", { name, problem })
    options.mcpHeld?.(name, problem)
  }
  if (!extension) return { args: flags, env: {}, done: () => {} }
  const args = [...flags, "-e", extensionFile(deps.extensions)]
  const data = extensionData(deps.extensions, extension)
  return { args, env: { [MCP_VAR]: data }, done: () => rmSync(data, { force: true }) }
}

export type PiAgent = Agent & {
  // Goes back before the first of `hidden`, the prompts a rewind hides, oldest first. Taken before the next message
  // shows, so one that pi refuses leaves the message in the prompt and /redo in place.
  goBack(hidden: readonly PromptId[]): Promise<Outcome>
}

const entryOf = (map: Map<string, PromptId>, prompt: PromptId) =>
  [...map].find(([, known]) => known === prompt)?.[0] ?? null

// Pi answers `off` alone for a model without thinking, which has no level to choose.
const shown = (list: string[]) => (list.length === 1 && list[0] === "off" ? [] : list)

const waitingVia = (prompt: Prompt): Via => (prompt.delivery === "queue" ? "queue" : "steer")

async function start(options: StartOptions, deps: Deps): Promise<PiAgent> {
  const version = await usable(deps)
  const mcp = mcpLaunch(options, version, deps)
  let { pi, state } = await open(deps, options.cwd, [...openArgs(options), ...mcp.args], mcp.env).finally(mcp.done)
  let session = state.sessionId
  const out = queue<AgentEvent>()
  const translator = createTranslator(options.cwd)
  let ended = false
  let closed = false
  let commandList: CommandRow[] = []
  let catalog: PiModel[] = []
  let model: ModelRef | null = state.model ? { provider: state.model.provider, id: state.model.id } : null
  let window = state.model?.contextWindow ?? null
  let thinking = state.thinking
  let used = 0
  // The prompts of user messages told since the session opened here, in order; null for one that is not ours.
  let told: (PromptId | null)[] = []
  // The prompt a rewind goes back to before, taken before the next message goes.
  let pendingCut: PromptId | null = null
  // Prompts pi keeps no entry for: its own commands and /compact.
  const noEntry = new Set<PromptId>()
  // While pi compacts, it takes no prompt, so they wait here; null while it does not compact.
  let compacting: Prompt[] | null = null
  // Whether pi said how the compaction went.
  let compactionTold = false
  // A command has to start its message, so what pi should hear again waits for the next one.
  let heldReplies: string[] = []
  // The session's name; pi's copy of a session has none.
  let named = state.sessionName
  const tell = (...events: AgentEvent[]) => {
    for (const one of events) out.push(one)
  }
  // A run asked for that has not begun: there is none to stop yet, so an Esc waits for it.
  let starting: { stop: boolean } | null = null
  // The close of a pi whose events could not be read; a restart waits for it.
  let closing: Promise<void> = Promise.resolve()
  // Waiting for the translator to see the run end.
  const runEnd: (() => void)[] = []
  const ranOut = () => {
    for (const done of runEnd.splice(0)) done()
  }

  const source = options.resume?.ref.id ?? null
  if (source !== null && source !== session) deps.prompts.add(session, [...deps.prompts.read(source)])

  const asks = createAsks({ respond: (id, fields) => pi.answer(id, fields), tell: (events) => tell(...events) })

  // Status lines, widgets, titles and editor text have no place in YellowCode; they are left out.
  function request(raw: Record<string, unknown>): AgentEvent[] {
    if (raw["method"] === "notify") {
      const level = raw["notifyType"] === "error" ? "error" : raw["notifyType"] === "warning" ? "warning" : "info"
      const text = typeof raw["message"] === "string" ? raw["message"] : ""
      const held = heldIn(text)
      if (held) {
        for (const { name, problem } of held) {
          log.warn("shared MCP server held", { name, problem })
          options.mcpHeld?.(name, problem)
        }
        return [{ type: "seen", at: now() }]
      }
      return [{ type: "notice", level, text, at: now() }]
    }
    const opened = asks.open(raw, now())
    return opened.length > 0 ? opened : [{ type: "seen", at: now() }]
  }

  // The entry ids of the user messages told here, matched from the end of pi's list of them.
  async function learnEntries(): Promise<void> {
    if (told.length === 0) return
    const listed = forkMessages.safeParse(await pi.command("get_fork_messages"))
    if (!listed.success) return
    const ours = listed.data.messages.slice(-told.length)
    const pairs = ours.flatMap((one, index): [string, PromptId][] => {
      const prompt = told[told.length - ours.length + index]
      return prompt ? [[one.entryId, prompt]] : []
    })
    deps.prompts.add(session, pairs)
  }

  // A prompt YellowCode has no id of its own for goes by pi's entry id.
  async function listedEntry(prompt: PromptId): Promise<string | null> {
    const listed = forkMessages.safeParse(await pi.command("get_fork_messages").catch(() => null))
    return listed.success && listed.data.messages.some((one) => one.entryId === prompt) ? prompt : null
  }

  // After a turn: what the session cost so far and how full the context is.
  async function readStats(): Promise<number | null> {
    const read = stats.safeParse(await pi.command("get_session_stats"))
    if (!read.success) return null
    const usage = read.data.contextUsage
    if (usage?.tokens !== undefined && usage.tokens !== null) {
      used = usage.tokens
      tell({ type: "context.used", tokens: used, at: now() })
    }
    if (usage?.contextWindow !== undefined && usage.contextWindow !== window) {
      window = usage.contextWindow
      tell({ type: "context.window", tokens: window, at: now() })
    }
    return read.data.cost ?? null
  }

  async function settled(events: AgentEvent[]): Promise<AgentEvent[]> {
    const end = events.findIndex((one) => one.type === "turn.end")
    if (end < 0) return events
    const cost = await readStats().catch(() => null)
    await learnEntries().catch((error: unknown) => log.warn("pi: could not read the entry ids", problemOf(error)))
    return events.map((one) => (one.type === "turn.end" ? { ...one, sessionCostUsd: cost } : one))
  }

  const turnEnd = (error: string | null): AgentEvent => ({
    type: "turn.end",
    error,
    interrupted: false,
    local: true,
    durationMs: 0,
    inputTokens: 0,
    outputTokens: 0,
    tokens: 0,
    sessionCostUsd: null,
    prompts: [],
    at: now(),
  })

  // The compaction's turn ends, and what waited for it does not go out.
  function lostCompaction(error: string | null): void {
    if (compacting === null) return
    const waiting = compacting
    compacting = null
    tell(turnEnd(error), ...waiting.map((prompt) => ({ type: "user.dropped" as const, prompt: prompt.id, at: now() })))
  }

  // What waited goes out in order; what is sent meanwhile joins the end.
  async function goOn(): Promise<void> {
    let first = true
    while (compacting !== null && compacting.length > 0) {
      const prompt = compacting.shift()
      if (!prompt) break
      if (prompt.command?.name === COMPACT.name) {
        const rest = compacting
        compacting = null
        tell({ type: "user.taken", prompts: [prompt.id], at: now() })
        compact(prompt).push(...rest)
        return
      }
      try {
        // oxlint-disable-next-line no-await-in-loop -- they go out in the order they were sent
        await go(prompt, first ? "start" : waitingVia(prompt), true)
        first = false
      } catch {
        tell({ type: "user.dropped", prompt: prompt.id, at: now() })
      }
    }
    compacting = null
  }

  async function handle(raw: unknown): Promise<void> {
    const answer = response.safeParse(raw)
    if (answer.success) {
      if (compacting === null) return
      const error = answer.data.success || compactionTold ? null : (answer.data.error ?? "Pi did not compact")
      tell(...(await settled([turnEnd(error)])))
      void goOn().catch((failure: unknown) => log.error("pi: cannot send what waited", failure))
      return
    }
    if (isRecord(raw) && raw["type"] === "extension_ui_request") {
      tell(...request(raw))
      return
    }
    const parsed = event.safeParse(raw)
    if (!parsed.success) {
      tell(
        isRecord(raw) && typeof raw["type"] === "string"
          ? { type: "seen", at: now() }
          : { type: "unreadable", what: "pi", at: now() },
      )
      return
    }
    if (parsed.data.type === "thinking_level_changed") {
      thinking = parsed.data.level
      tell({ type: "effort", effort: parsed.data.level, at: now() })
      return
    }
    if (parsed.data.type === "compaction_end") compactionTold = true
    const events = translator.event(parsed.data, now())
    for (const one of events) if (one.type === "user" && !one.history) told.push(one.prompt)
    tell(...(await settled(events)))
    if (!translator.running()) return ranOut()
    if (starting === null) return
    const { stop } = starting
    starting = null
    if (stop) void stopRun()
  }

  async function pump(own: Client): Promise<void> {
    for await (const raw of own.events) {
      try {
        // oxlint-disable-next-line no-await-in-loop -- in the order pi wrote them
        await handle(raw)
      } catch (error) {
        // A run whose end is lost would stay open for good, so that one still ends the session.
        if (isRecord(raw) && raw["type"] === "agent_settled") throw error
        log.error("pi: cannot translate an event", error)
        // pi waits for an answer to what an extension asks.
        if (isRecord(raw) && raw["type"] === "extension_ui_request" && typeof raw["id"] === "string")
          own.answer(raw["id"], { cancelled: true })
        tell({ type: "unreadable", what: "pi", at: now() })
      }
    }
    ranOut()
    if (closed || own !== pi) return
    ended = true
    const problem = await crashOf("Pi", own.exited)
    if (closed) return
    lostCompaction(problem.text)
    tell(...asks.gone(now()), ...translator.gone(now(), problem.text), { type: "ended", problem, at: now() })
  }

  const follow = (own: Client) =>
    void pump(own).catch((error: unknown) => {
      log.error("pi: the event pump failed", error)
      if (closed || ended || own !== pi) return
      ended = true
      closing = own.close()
      ranOut()
      const left = asks.gone(now())
      // The failure may come from the translator itself; the chat still has to hear that the session ended.
      try {
        left.push(...translator.gone(now()))
      } catch (failure) {
        log.error("pi: cannot settle the open steps", failure)
      }
      lostCompaction(GONE.text)
      tell(...left, { type: "ended", problem: GONE, at: now() })
    })

  const info: SessionInfo = {
    id: session,
    model: model ?? { provider: null, id: "" },
    mode: NO_APPROVALS.id,
    cwd: options.cwd,
    version,
    tools: [],
    mcpServers: [],
    skills: [],
    commands: [],
    subagents: [],
    plugins: [],
    authSource: "none",
  }

  async function readCommands(): Promise<void> {
    try {
      const listed = commandRows(await pi.command("get_commands"))
      commandList = [...listed.filter((row) => row.name !== COMPACT.name), COMPACT]
      info.commands = commandList.map((row) => row.name)
      tell({ type: "lists", lists: { commands: commandList }, at: now() })
    } catch (error) {
      log.warn("pi: could not read the commands", problemOf(error))
    }
  }

  // The current model's levels are pi's own answer; the others' are worked out from their level maps.
  async function readModelList(): Promise<void> {
    try {
      catalog = readModels(await pi.command("get_available_models"))
      const current = levels.safeParse(await pi.command("get_available_thinking_levels"))
      if (current.success && model)
        catalog = catalog.map((one) =>
          one.provider === model?.provider && one.id === model.id
            ? { ...one, levels: shown(current.data.levels) }
            : one,
        )
      tell({ type: "lists", lists: { models: modelGroups(catalog) }, at: now() })
    } catch (error) {
      log.warn("pi: could not read the models", problemOf(error))
    }
  }

  // A session opened at a prompt is copied up to before it.
  if (options.resume?.fork && options.resume.at !== null) {
    try {
      const entry = entryOf(deps.prompts.read(session), options.resume.at) ?? (await listedEntry(options.resume.at))
      const copied =
        entry === null ? null : forked.safeParse(await pi.command("fork", { entryId: entry }).catch(() => null))
      const reopened = copied?.success && !copied.data.cancelled ? stateOf(await pi.command("get_state")) : null
      if (!reopened) throw new Error("Pi could not copy the session at that prompt")
      deps.prompts.add(reopened.sessionId, [...deps.prompts.read(session)])
      state = reopened
      session = reopened.sessionId
      info.id = session
    } catch (error) {
      const failure = await startFailure("Pi", pi.exited, error)
      await pi.close()
      throw failure
    }
  }

  tell(
    { type: "ready", at: now() },
    { type: "info", info: { ...info }, at: now() },
    { type: "model", model, at: now() },
    ...(state.thinking === null ? [] : [{ type: "effort" as const, effort: state.thinking, at: now() }]),
    ...(window === null ? [] : [{ type: "context.window" as const, tokens: window, at: now() }]),
    ...(state.sessionName === null ? [] : [{ type: "title" as const, title: state.sessionName, at: now() }]),
    { type: "mode", mode: NO_APPROVALS.id, at: now() },
    { type: "lists", lists: { modes: [NO_APPROVALS] }, at: now() },
  )
  follow(pi)

  async function go(prompt: Prompt, via: Via, late = false): Promise<Outcome> {
    // pi says the prompt back whole, and the translator knows it by that text.
    const ahead = [...(prompt.context === null ? [] : [prompt.context]), ...prompt.kept.map(keptReply)]
    const text = [...ahead, prompt.text].join("\n\n")
    translator.sent(prompt, text, via, late || prompt.waits === true)
    const type = via === "start" ? "prompt" : via === "steer" ? "steer" : "follow_up"
    const images = prompt.images.map((image) => ({ type: "image", data: image.base64, mimeType: image.mediaType }))
    const own = via === "start" && starting === null && !translator.running() ? (starting = { stop: false }) : null
    try {
      const reply = promptReply.safeParse(
        await pi.command(type, { message: text, ...(images.length > 0 ? { images } : {}) }),
      )
      if (reply.success && reply.data.disposition === "handled") {
        if (starting === own) starting = null
        noEntry.add(prompt.id)
        tell(...translator.handled(prompt.id, text, now()))
      }
      return { ok: true, note: null }
    } catch (error) {
      if (own !== null && starting === own) {
        starting = null
        if (own.stop) tell({ type: "interrupt", state: "refused", at: now() })
      }
      translator.forget(prompt.id)
      throw error
    }
  }

  // A rewind's cut: pi copies the session up to before the prompt's entry, and the conversation goes on in the copy.
  // The session left behind stays in /resume.
  async function takeCut(before: PromptId): Promise<void> {
    let entry = entryOf(deps.prompts.read(session), before)
    if (entry === null) {
      await learnEntries().catch(() => undefined)
      entry = entryOf(deps.prompts.read(session), before) ?? (await listedEntry(before))
    }
    if (entry === null) throw new Error("Pi has no record of that prompt to go back to")
    const copied = forked.safeParse(await pi.command("fork", { entryId: entry }))
    if (!copied.success || copied.data.cancelled) throw new Error("Pi did not go back")
    const next = stateOf(await pi.command("get_state"))
    if (!next) throw new Error("Pi gave a state YellowCode cannot read")
    deps.prompts.add(next.sessionId, [...deps.prompts.read(session)])
    session = next.sessionId
    told = []
    heldReplies = []
    pendingCut = null
    if (named !== null) await pi.command("set_session_name", { name: named }).catch(() => undefined)
    info.id = session
    tell({ type: "info", info: { ...info }, at: now() })
  }

  async function goBack(hidden: readonly PromptId[]): Promise<Outcome> {
    await changing
    pendingCut = hidden.find((id) => !noEntry.has(id)) ?? null
    if (pendingCut === null) return { ok: true, note: null }
    if (ended || closed) return { ok: false, problem: DOWN }
    // An extension can start a run while the chat is rewound, and pi forks between runs.
    // oxlint-disable-next-line no-await-in-loop -- another run may have started meanwhile
    while (translator.running()) await new Promise<void>((resolve) => runEnd.push(resolve))
    try {
      await takeCut(pendingCut)
      return { ok: true, note: null }
    } catch (error) {
      return { ok: false, problem: problemOf(error) }
    }
  }

  // The turn it shows is told from here, since pi answers only once the summary is written, which can take minutes.
  // Gives the list of what waits for it.
  function compact(prompt: Prompt): Prompt[] {
    const waiting: Prompt[] = []
    compacting = waiting
    compactionTold = false
    noEntry.add(prompt.id)
    tell({
      type: "user",
      prompt: prompt.id,
      text: prompt.text,
      images: [],
      to: null,
      history: false,
      cutPoint: false,
      at: now(),
    })
    const instructions = prompt.command?.args
    // A pi that goes away ends the turn from the event pump.
    void pi.command("compact", instructions ? { customInstructions: instructions } : {}, null).catch(() => undefined)
    return waiting
  }

  // While a turn runs a prompt is steered into it or queued after it; a turn that ended meanwhile leaves it to start
  // one of its own.
  async function send(sent: Prompt): Promise<Outcome> {
    await changing
    if (ended || closed) return { ok: false, problem: DOWN }
    try {
      if (pendingCut !== null) await takeCut(pendingCut)
      // What a kept run said while the chat was rewound goes with the next message that is not a command.
      const replies = [...heldReplies, ...sent.kept]
      const command = sent.to === null && sent.text.startsWith("/")
      heldReplies = command ? replies : []
      const prompt: Prompt = { ...sent, kept: command ? [] : replies }
      if (compacting !== null) {
        compacting.push(prompt)
        return { ok: true, note: null }
      }
      if (prompt.command?.name === COMPACT.name) {
        if (translator.running() || starting !== null) return { ok: false, problem: "Pi compacts between turns only" }
        compact(prompt)
        return { ok: true, note: null }
      }
      if (!translator.running()) return await go(prompt, "start")
      try {
        return await go(prompt, waitingVia(prompt))
      } catch (error) {
        if (translator.running()) throw error
        return await go(prompt, "start")
      }
    } catch (error) {
      return { ok: false, problem: problemOf(error) }
    }
  }

  // The cut is taken by goBack, or else with the next send.
  function cut(before: PromptId): Promise<Outcome> {
    pendingCut = before
    return Promise.resolve({ ok: true, note: null })
  }

  async function interrupt(): Promise<Outcome> {
    if (ended || closed) return { ok: false, problem: DOWN }
    // The compaction stops, and what waited for it goes out.
    if (compacting !== null) return act("stopping the compaction", () => pi.command("abort"))
    const running = translator.running()
    if (!running && starting === null) {
      tell({ type: "interrupt", state: "refused", at: now() })
      return { ok: false, problem: IDLE }
    }
    tell({ type: "interrupt", state: "asked", at: now() })
    if (running) return stopRun()
    if (starting !== null) starting.stop = true
    return { ok: true, note: null }
  }

  // Esc: pi's queue is taken back before the turn stops, since pi keeps it but runs it only with the next prompt.
  // What waited is sent again in order and runs next, as on the other agents.
  async function stopRun(): Promise<Outcome> {
    let held: Prompt[] = []
    let stopped = false
    try {
      const cleared = clearedQueue.safeParse(await pi.command("clear_queue"))
      if (cleared.success) held = translator.held([...cleared.data.steering, ...cleared.data.followUp])
      await pi.command("abort")
      stopped = true
      tell({ type: "interrupt", state: "answered", at: now() })
      return { ok: true, note: null }
    } catch (error) {
      tell({ type: "interrupt", state: "refused", at: now() })
      return { ok: false, problem: problemOf(error) }
    } finally {
      await sendAgain(held, stopped)
    }
  }

  // `idle`: pi answered the abort, which it does once idle. Its run end may still be on the way to the translator,
  // which would drop what is steered or queued before it.
  async function sendAgain(held: Prompt[], idle: boolean): Promise<void> {
    if (held.length === 0) return
    if (idle && translator.running()) await new Promise<void>((resolve) => runEnd.push(resolve))
    let first = idle
    for (const prompt of held) {
      try {
        if (ended || closed) throw new Error(DOWN)
        // oxlint-disable-next-line no-await-in-loop -- they go out in the order they were sent
        await go(prompt, first ? "start" : waitingVia(prompt), true)
        first = false
      } catch {
        tell({ type: "user.dropped", prompt: prompt.id, at: now() })
      }
    }
  }

  // pi clears its queue whole, so the rest of it is sent again in order.
  async function withdraw(id: PromptId): Promise<boolean> {
    const kept = compacting?.findIndex((prompt) => prompt.id === id) ?? -1
    if (compacting !== null && kept >= 0) {
      compacting.splice(kept, 1)
      tell({ type: "user.withdrawn", prompt: id, at: now() })
      return true
    }
    if (ended || closed || !translator.running()) return false
    const cleared = clearedQueue.safeParse(await pi.command("clear_queue").catch(() => null))
    if (!cleared.success) return false
    const held = translator.held([...cleared.data.steering, ...cleared.data.followUp])
    const gone = held.some((prompt) => prompt.id === id)
    if (gone) tell({ type: "user.withdrawn", prompt: id, at: now() })
    // When the run ended meanwhile, only the first of them can start one.
    await sendAgain(
      held.filter((prompt) => prompt.id !== id),
      !translator.running(),
    )
    return gone
  }

  // What the new pi runs, which need not be what the last one did.
  function resync(): void {
    if (state.model) {
      model = { provider: state.model.provider, id: state.model.id }
      info.model = model
      window = state.model.contextWindow ?? window
      tell({ type: "model", model, at: now() })
      if (window !== null) tell({ type: "context.window", tokens: window, at: now() })
    }
    thinking = state.thinking
    if (thinking !== null) tell({ type: "effort", effort: thinking, at: now() })
  }

  // The same session goes on in a new pi.
  async function restart(saved: RestartOptions): Promise<Outcome> {
    if (!ended || closed) return { ok: false, problem: "Pi is still running" }
    if (options.ephemeral) return { ok: false, problem: "Pi kept no copy of this session to go on with" }
    tell({ type: "starting", at: now() })
    try {
      if (saved.mcpServers) options = { ...options, mcpServers: saved.mcpServers, ownMcp: saved.ownMcp }
      const again = mcpLaunch(options, version, deps)
      await closing
      const next = await open(
        deps,
        options.cwd,
        ["--session-id", session, ...leanArgs(options), ...again.args],
        again.env,
      ).finally(again.done)
      if (closed) {
        await next.pi.close()
        return { ok: false, problem: DOWN }
      }
      pi = next.pi
      state = next.state
      told = []
      starting = null
      ended = false
      tell({ type: "ready", at: now() })
      resync()
      follow(pi)
      return { ok: true, note: null }
    } catch (error) {
      const problem = problemOf(error)
      const end = error instanceof Crashed ? error.end : { text: problem, detail: [] }
      tell({ type: "ended", problem: end, at: now() })
      return { ok: false, problem }
    }
  }

  async function act(what: string, run: () => Promise<unknown>): Promise<Outcome> {
    if (ended || closed) return { ok: false, problem: DOWN }
    try {
      await run()
      return { ok: true, note: null }
    } catch (error) {
      log.warn(`pi: ${what} failed`, problemOf(error))
      return { ok: false, problem: problemOf(error) }
    }
  }

  // A prompt sent right after a model or thinking change waits for it, so it runs with it. One change at a time, so a
  // level picked meanwhile is not undone by a model switch putting the old one back.
  let changing: Promise<unknown> = Promise.resolve()
  function change(what: string, run: () => Promise<unknown>): Promise<Outcome> {
    const done = changing.then(() => act(what, run))
    changing = done
    return done
  }

  const setModel = (choice: ModelRef) =>
    change("the model switch", async () => {
      // pi resets the thinking level on every set_model, even to the model it runs.
      if (model?.provider === choice.provider && model.id === choice.id) return
      const before = thinking
      await pi.command("set_model", { provider: choice.provider, modelId: choice.id })
      model = choice
      info.model = choice
      tell({ type: "model", model: choice, at: now() })
      const picked = catalog.find((one) => one.provider === choice.provider && one.id === choice.id)
      if (picked?.contextWindow) {
        window = picked.contextWindow
        tell({ type: "context.window", tokens: window, at: now() })
      }
      const read = levels.safeParse(await pi.command("get_available_thinking_levels"))
      if (read.success && picked) {
        catalog = catalog.map((one) => (one === picked ? { ...one, levels: shown(read.data.levels) } : one))
        tell({ type: "lists", lists: { models: modelGroups(catalog) }, at: now() })
      }
      // The level the session had goes on with the new model, as it does with the other agents.
      if (before !== null && read.success && read.data.levels.includes(before)) {
        await pi.command("set_thinking_level", { level: before })
        thinking = before
        tell({ type: "effort", effort: before, at: now() })
      }
    })

  const setEffort = (level: EffortId | null) =>
    change("the thinking level", async () => {
      if (level === null) return
      await pi.command("set_thinking_level", { level })
      thinking = level
      tell({ type: "effort", effort: level, at: now() })
    })

  const rename = (title: string) =>
    act("rename", async () => {
      await pi.command("set_session_name", { name: title })
      named = title
    })

  function refresh(list: ListName): void {
    if (list === "commands") void readCommands()
    else if (list === "models") void readModelList()
    else if (list === "modes") tell({ type: "lists", lists: { modes: [NO_APPROVALS] }, at: now() })
  }

  const setMode = (mode: ModeId): Promise<Outcome> =>
    Promise.resolve(
      mode === NO_APPROVALS.id ? { ok: true, note: null } : { ok: false, problem: "Pi has no other modes" },
    )

  return {
    kind: PI,
    get session() {
      return { agent: PI, id: session }
    },
    version,
    caps: replaces(version) ? PI_CAPS : { ...PI_CAPS, ownMcpOff: false, pluginsOff: false },
    events: out.items,
    send,
    interrupt,
    withdraw,
    answer(id, reply) {
      tell(...asks.answer(id, reply, now()))
      return Promise.resolve()
    },
    restart,
    async close() {
      if (closed) return
      closed = true
      await pi.close()
      tell(...asks.gone(now()), { type: "ended", problem: null, at: now() })
      out.end()
    },
    setMode,
    setModel,
    setEffort,
    setExtraEffort: later("extra effort"),
    setThinking: later("thinking on and off"),
    rename,
    cut,
    goBack,
    undoCut() {
      pendingCut = null
      return Promise.resolve({ ok: true, note: null })
    },
    refresh,
    tasks: { stop: later("tasks"), background: later("background now") },
    mcp: { toggle: later("MCP"), reconnect: later("MCP"), login: later("MCP") },
    skills: { toggle: later("skills"), reload: later("skills") },
    permissions: { remove: later("permissions") },
    settings: { rows: () => Promise.reject(new Error("Pi settings are not built yet")), write: later("settings") },
    context: () =>
      Promise.resolve({
        model: model?.id ?? "",
        used,
        window: window ?? 0,
        categories: [],
        files: [],
        tools: [],
      }),
    usage: () => Promise.reject(new Error("Pi usage is not built yet")),
    // Pi has no file search over RPC; its own editor lists the files locally too.
    files: (query) => suggestFiles(query),
    setClientTools: later("client tools"),
    setMcpServers: later("MCP servers"),
  }
}

export function piKind(deps: Partial<Deps> = {}): Omit<AgentKind, "start"> & {
  start(options: StartOptions): Promise<PiAgent>
} {
  const merged = { ...realDeps, ...deps }
  return {
    id: PI,
    name: PI_NAME,
    caps: PI_CAPS,
    detect: () => merged.detect(),
    start: (options) => start(options, merged),
    sessions: (cwd) => listSessions(cwd, merged.env),
    oneShot: answerOnce,
    async listModels(cwd) {
      await usable(merged)
      const pi = client(merged.spawn(cwd, ["--no-session", "--no-mcp"]))
      try {
        return modelGroups(readModels(await pi.command("get_available_models")))
      } finally {
        await pi.close()
      }
    },
    remove: {
      loses: "Pi's file of the conversation goes to the trash, or is deleted for good where there is no trash command.",
      async run(ref) {
        const path = findSession(ref.id, merged.env)
        if (path === null) return { ok: false, problem: "Pi has no such session" }
        try {
          await removeSession(path)
        } catch (error) {
          return { ok: false, problem: problemOf(error) }
        }
        merged.prompts.remove(ref.id)
        return { ok: true, note: null }
      },
      shared(ref, prompts) {
        const others = merged.prompts.others(ref.id)
        return Promise.resolve(new Set([...prompts].filter((prompt) => others.has(prompt))))
      },
    },
    search(query, refs, signal, found) {
      const paths = sessionPaths(merged.env)
      const files = refs.map((ref) => ({ ref, path: paths.get(ref.id) ?? null }))
      return searchFiles(query, files, saidIn, signal, found)
    },
    history(ref) {
      const path = findSession(ref.id, merged.env)
      const file = path === null ? null : readSession(path)
      if (!file) return Promise.reject(new Error("Pi has no such session"))
      return Promise.resolve(historyPage(file.entries, merged.prompts.read(ref.id), file.cwd))
    },
  }
}
