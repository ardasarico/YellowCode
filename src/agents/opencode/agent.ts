import { lstat } from "node:fs/promises"
import { join } from "node:path"
import { instructionsFor } from "../../agent/yellowcode-prompt.ts"
import { skillsAsText } from "../../skills/skills.ts"
import { z } from "zod"
import { appVersion } from "../../build-info.ts"
import type {
  Agent,
  AgentKind,
  Detection,
  McpLaunch,
  OneShotOptions,
  Prompt,
  RestartOptions,
  StartOptions,
} from "../../agent/agent.ts"
import type { SessionRef } from "../../agent/sessions.ts"
import type { AskReply } from "../../agent/ask.ts"
import type { AgentEvent } from "../../agent/events.ts"
import type { AskId, EffortId, ModeId, ModelRef, Outcome, PromptId } from "../../agent/ids.ts"
import type { SettingValue } from "../../agent/settings.ts"
import type { ListName, Lists, ModelGroup, ModeRow } from "../../agent/lists.ts"
import { log } from "../../log/log.ts"
import { defaultPeersDir, listPeers } from "../../peers/registry.ts"
import { formReply, permissionReply } from "./asks.ts"
import { OPENCODE, OPENCODE_CAPS, OPENCODE_NAME } from "./caps.ts"
import { createCuts, type Revert } from "./cut.ts"
import { detect, findBinary } from "./detect.ts"
import { historyPage } from "./history.ts"
import {
  DEFAULT_VARIANT,
  findFiles,
  readCommands,
  readMcp,
  readModels,
  readSettledModels,
  readSkills,
  savedRules,
} from "./lists.ts"
import { awaitLoaded, POLL_MS, POLLS, pollModes, readModes, unlisted } from "./modes.ts"
import { NO_OWN_MCP, startOwnMcp } from "./own-mcp.ts"
import { startSharedMcp, type SharedMcp } from "./shared-mcp.ts"
import { commandBody, messageOf, promptBody } from "./prompts.ts"
import { resync, shellOutput } from "./resync.ts"
import { configRules, projectFolder, settingRows, writeSetting } from "./settings.ts"
import { serviceFor } from "./private-service.ts"
import { searchSessions } from "./search.ts"
import { listSessions } from "./sessions.ts"
import { eventStream, realClock, type Clock } from "./sse.ts"
import { answerOnce } from "./titles.ts"
import { childTitle, deleteLeftovers, deleteSession, unused, works } from "./leftovers.ts"
import { COMPACT } from "./lists.ts"
import { createTranslator, type Translator, type WireModel } from "./translate.ts"
import { channel, httpTransport, type Endpoint, type Query, type Reply, type Transport } from "./transport.ts"
import { contextReport, defaultModel, defaultRef, readLimits, readWindows } from "./usage.ts"
import { answerOf, dataOf, rawPage, rowsOf } from "./wire/envelope.ts"
import { createEventReader } from "./wire/events.ts"
import { message } from "./wire/messages.ts"
import { matches, session as sessionSchema, type Rule, type Session } from "./wire/session.ts"

const START_MS = 15_000
// How long a revert request waits for its event.
const REVERT_MS = 15_000
// opencode reads its config again a moment after a write, and says so with config.updated.
const CONFIG_MS = 3000
const GONE = { text: "opencode stopped responding", detail: [] }
const BUSY = "opencode is busy"
// The lists read on request and again on opencode's word that one changed.
type Watched = "commands" | "skills" | "mcp"
const CHANGED: Partial<Record<string, Watched>> = {
  "command.updated": "commands",
  "skill.updated": "skills",
  "mcp.status.changed": "mcp",
}

export type Deps = {
  detect(): Promise<Detection>
  binary(): string | null
  // The service that may see the folder `cwd`, for an opencode of `version`.
  service(binary: string, cwd: string, version: string): Promise<Endpoint>
  transport(endpoint: Endpoint, directory: string): Transport
  clock: Clock
  // What our own MCP server tells opencode it is.
  appVersion: string
  // A plan file's text; null when it cannot be read.
  readFile(path: string): Promise<string | null>
  // Where each YellowCode keeps the record of the MCP servers it handed opencode, and the pids of the YellowCode
  // sessions open now.
  mcpRecords: string
  livePids(): ReadonlySet<number>
}

const realDeps: Deps = {
  detect: () => detect(),
  binary: () => findBinary(),
  service: (binary, cwd, version) => serviceFor(binary, cwd, version),
  transport: (endpoint, directory) => httpTransport(endpoint, directory),
  clock: realClock,
  appVersion: appVersion,
  // A link in the plan folder could lead anywhere, so only a plain file is read.
  readFile: (path) =>
    lstat(path)
      .then((found) => (found.isFile() ? Bun.file(path).text() : null))
      .catch(() => null),
  mcpRecords: join(defaultPeersDir(), "opencode-mcp"),
  livePids: () => new Set(listPeers().map((peer) => peer.pid)),
}

// `connected`, for tests and the recorder: resolves once the stream has connected `count` times and no resync runs.
// `goBack` takes the pending cut now, at `before`, the oldest prompt the chat hides (null: it hides none), so the
// chat shows the next prompt only once the conversation went back. Not ok: the prompt must not go out.
export type OpencodeAgent = Agent & {
  connected(count: number): Promise<void>
  // The model the session runs on, which titles use first; null until opencode said.
  model(): WireModel | null
  goBack(before: PromptId | null): Promise<{ ok: true } | { ok: false; problem: string }>
}

const notYet = (what: string): Outcome => ({ ok: false, problem: `opencode ${what} is not built yet` })
const later = (what: string) => () => Promise.resolve(notYet(what))

const notInstalled = (): never => {
  throw new Error("opencode is not installed")
}

const created = dataOf(sessionSchema)
const accepted = dataOf(z.looseObject({ id: z.string(), time: z.looseObject({ created: z.number() }) }))
// `interrupted: false` when no turn was running.
const interruptReply = z.looseObject({ interrupted: z.boolean() })

// Our own ask stands in for opencode's question tool, which this rule takes off the session's tools while YellowCode
// has the session open.
const QUESTION_DENY: Rule = { action: "question", resource: "*", effect: "deny" }
// How long leaving a session waits for the question rule to come off.
const LEAVE_MS = 3000
// How long the first prompt waits for the shared MCP servers; one that starts slowly joins the session later.
const HAND_MS = 3000
const ASKED = ["edit", "shell"]
// Makes a session ask before every edit and shell command a mode with these `rules` would run. Session rules come
// after the mode's and the config's and win over them, so theirs on the two are said again: an allow as an ask, a deny
// as it is.
const askRules = (rules: Rule[]): Rule[] =>
  ASKED.flatMap((action) => [
    { action, resource: "*", effect: "ask" },
    ...rules
      .filter((rule) => matches(rule.action, action))
      .map(({ resource, effect }) => ({ action, resource, effect: effect === "deny" ? "deny" : "ask" })),
  ])
// The same for a mode with `rules` in `directory`. A folder still loading has not given the config's rules to its modes
// yet, while the config itself is complete at once, so a deny missing there is added.
async function askRulesIn(transport: Transport, directory: string, rules: Rule[]): Promise<Rule[]> {
  const written = (await configRules(transport, directory)) ?? []
  const missing = written.flatMap(({ subject, pattern, effect }): Rule[] => {
    const resource = pattern ?? "*"
    const has = rules.some((rule) => rule.action === subject && rule.resource === resource && rule.effect === effect)
    return effect === "deny" && !has ? [{ action: subject, resource, effect }] : []
  })
  return askRules([...rules, ...missing])
}

// Our skills sit outside the session's folder; a user who has opencode ask before such reads is not asked for them.
const skillsRead = (folder: string): Rule => ({
  action: "external_directory",
  resource: `${folder}/*`,
  effect: "allow",
})
const plain = ({ action, resource, effect }: Rule): Rule => ({ action, resource, effect })
const isQuestionDeny = (rule: Rule) =>
  rule.action === QUESTION_DENY.action &&
  rule.resource === QUESTION_DENY.resource &&
  rule.effect === QUESTION_DENY.effect

// Refuses an agent that is not installed, or one YellowCode cannot speak, before any service call.
async function usable(deps: Deps): Promise<{ version: string; binary: string }> {
  const found = await deps.detect()
  if (!found.installed) return notInstalled()
  if (found.blocked) throw new Error(found.blocked)
  return { version: found.version, binary: deps.binary() ?? notInstalled() }
}

const OFF_WITH_OWN = "off with opencode's own of this name, as you have not trusted this folder"

// The session `start` makes, in `agent` when given and with the `asking` rules, attaches to or forks; it rejects with
// opencode's own words.
async function sessionFor(
  transport: Transport,
  options: StartOptions,
  agent: ModeId | null,
  asking: Rule[] = [],
): Promise<Session> {
  const { resume } = options
  if (options.ephemeral && resume !== null && !resume.fork)
    throw new Error("A session opencode does not keep cannot resume")
  const reply = await transport
    .request(
      resume === null
        ? // The service puts a session where the body says, not where the directory header says.
          {
            method: "POST",
            path: "/api/session",
            body: {
              location: { directory: options.cwd },
              permissions: [QUESTION_DENY, ...asking, ...options.skills.map(skillsRead)],
              ...(agent === null ? {} : { agent }),
              ...(options.ephemeral ? { title: childTitle() } : {}),
            },
          }
        : resume.fork
          ? {
              method: "POST",
              path: `/api/session/${resume.ref.id}/fork`,
              body: resume.at ? { before: messageOf(resume.at) } : {},
            }
          : { method: "GET", path: `/api/session/${resume.ref.id}` },
    )
    .catch(() => null)
  const made = reply ? answerOf(reply, created, "session") : null
  if (made?.kind === "ok") return made.value.data
  throw new Error(made?.kind === "error" && made.message ? made.message : "opencode did not give the session")
}

// A session opened again or copied keeps its rules; the question rule is added where the last word on questions is
// not ours. opencode applies the last rule that matches, and replaces the session's rules with the list sent.
async function denyQuestions(transport: Transport, info: Session): Promise<void> {
  const rules = (info.permissions ?? []).map(plain)
  const last = rules.findLast((rule) => matches(rule.action, QUESTION_DENY.action))
  if (last && isQuestionDeny(last)) return
  const reply = await transport
    .request({ method: "PATCH", path: `/api/session/${info.id}`, body: { permissions: [...rules, QUESTION_DENY] } })
    .catch(() => null)
  if (reply?.status !== 204 && reply?.status !== 200) log.warn("opencode: the question rule did not go on the session")
}

// YellowCode's instructions stay on the session until it is left, so opencode's own screen never gets them.
const instructionsPath = (id: string) => `/api/experimental/session/${id}/instructions/entries/yellowcode`

async function addInstructions(transport: Transport, id: string, options: StartOptions): Promise<void> {
  // opencode takes skills folders only in its service's config, which reaches the user's own opencode too, so ours
  // go in as text.
  const skills = skillsAsText(options.skills)
  const body = { value: instructionsFor([...options.instructions, ...(skills ? [skills] : [])]) }
  const reply = await transport.request({ method: "PUT", path: instructionsPath(id), body }).catch(() => null)
  if (reply?.status !== 204 && reply?.status !== 200) log.warn("opencode: YellowCode's instructions did not go on")
}

async function dropInstructions(transport: Transport, id: string): Promise<void> {
  await transport.request({ method: "DELETE", path: instructionsPath(id) }).catch(() => null)
}

// Leaving the session gives opencode's question tool back to it, keeping the rules as they are now.
async function allowQuestions(transport: Transport, id: string): Promise<void> {
  const reply = await transport.request({ method: "GET", path: `/api/session/${id}` }).catch(() => null)
  const asked = reply ? answerOf(reply, created, "session") : null
  if (asked?.kind !== "ok") return
  const rules = (asked.value.data.permissions ?? []).map(plain)
  const kept = rules.filter((rule) => !isQuestionDeny(rule))
  if (kept.length === rules.length) return
  const done = await transport
    .request({ method: "PATCH", path: `/api/session/${id}`, body: { permissions: kept } })
    .catch(() => null)
  if (done?.status !== 204 && done?.status !== 200) log.warn("opencode: the question rule did not come off the session")
}

// opencode reloads a folder, and drops the MCP servers added there. `created` is when, on this machine's clock.
const shutdown = z.object({ created: z.number().optional(), location: z.object({ directory: z.string() }) })
const originOf = (url: string) => URL.parse(url)?.origin ?? url

function switched(reply: Reply | null): Outcome {
  const answer = reply ? answerOf(reply, z.unknown(), "agent switch") : null
  if (answer?.kind === "ok") return { ok: true, note: null }
  return {
    ok: false,
    problem: answer?.kind === "error" && answer.message ? answer.message : "opencode did not switch the agent",
  }
}

// Whether the models listed hold any of the wanted one's provider, or without one the model itself.
const listsProvider = (groups: ModelGroup[] | null, { provider, id }: ModelRef) =>
  groups?.some((group) =>
    group.models.some((row) => (provider === null ? row.ref.id === id : row.ref.provider === provider)),
  ) ?? false

// One session on opencode's shared service. Events of other sessions are seen and dropped.
// `side`: a copy made for one side question, which leaves the folder's servers to the session the user sees.
async function connect(options: StartOptions, deps: Deps, side = false): Promise<OpencodeAgent> {
  const found = await usable(deps)
  const binary = found.binary

  const out = channel<AgentEvent>()
  const translator: Translator = createTranslator({ lasting: !options.ephemeral })
  let endpoint = await deps.service(binary, options.cwd, found.version)
  let transport = deps.transport(endpoint, options.cwd)
  let stream = new AbortController()
  let session: string | null = null
  // The user sent or renamed something here; opencode may not show it yet.
  let written = false
  // The saved rules are read once something asks for them, and kept fresh from then on.
  let rulesAsked = false
  let rulesRead = 0
  // Each watched list once something asked for it: whether a read runs, whether another is due after it, and the list
  // as last told.
  const watched = new Map<Watched, { reading: boolean; again: boolean; told: string }>()
  // The project's folder, read once a list needs it.
  let projectDir: Promise<string> | null = null
  // Settings writes waiting for opencode to read the config of the session's folder again.
  const configWaiters = new Set<() => void>()
  let here = options.cwd
  let readyTold = false
  let ended = false
  // The session itself is gone, so a restart has nothing to connect to.
  let deleted: string | null = null
  let closed = false
  let renamed = false
  let connects = 0
  let resyncing = false
  // While a session opened again is read, each event waits for that and is then deduplicated as after a reconnect.
  let holding: Promise<unknown> | null = null
  let lastAt = 0
  let waiters: { count: number; resolve: () => void }[] = []
  // Copies the service has finished, by session id, and the one `start` waits for.
  const forked = new Set<string>()
  let forking: { id: string; resolve: () => void } | null = null
  // The last mode switch; a prompt sent right after it waits, so it runs in the new mode.
  let switching: Promise<unknown> = Promise.resolve()
  // The models as last read, once something asked for them. Model and effort picks go out one at a time, and a prompt
  // waits for them as for a mode switch.
  let models: ModelGroup[] | null = null
  let picking: Promise<unknown> = Promise.resolve()
  // The agents and models are read again when opencode says they changed, which the first folder it loads does late.
  // The reads wait for the start's own, so an older one never lands on a newer.
  const started = Promise.withResolvers<void>()
  let rereading: Promise<unknown> = started.promise
  let toldModes = ""
  const cuts = createCuts((id) => translator.forget(id))
  // Cuts, their undos and commits go out one at a time.
  let reverting: Promise<unknown> = Promise.resolve()
  let queuedReverts = 0
  // The shared MCP servers, once handed.
  let sharing: SharedMcp | null = null

  const settle = () => {
    const ready = waiters.filter((waiter) => connects >= waiter.count && !resyncing)
    waiters = waiters.filter((waiter) => !ready.includes(waiter))
    for (const waiter of ready) waiter.resolve()
  }

  // Tells `events`; when they end the session (deleted from another client) nothing more comes for it. Says if so.
  function tell(events: AgentEvent[]): boolean {
    out.push(...events)
    if (events.some((event) => event.type === "turn.end")) tellLimits()
    const end = events.find((event) => event.type === "ended")
    if (!end) return false
    ended = true
    deleted = end.problem?.text ?? ""
    stream.abort()
    return true
  }

  async function catchUp(at: number): Promise<boolean> {
    if (session === null) return false
    resyncing = true
    try {
      if (tell(await withPlans(await resync(transport, session, translator, cuts, at, subagent)))) return true
      // A rule saved while the stream was down.
      if (rulesAsked) await tellRules()
      return false
    } finally {
      resyncing = false
    }
  }

  // A plan's text is its file as it is now.
  async function withPlans(events: AgentEvent[]): Promise<AgentEvent[]> {
    if (!events.some((event) => event.type === "plan")) return events
    return Promise.all(
      events.map(async (event) =>
        event.type === "plan" && event.path !== null ? { ...event, text: await deps.readFile(event.path) } : event,
      ),
    )
  }

  // An answer that a newer read overtook is dropped.
  async function tellRules(): Promise<void> {
    const read = ++rulesRead
    const saved = await savedRules(transport, here)
    if (saved && read === rulesRead && !ended && !closed)
      out.push({ type: "lists", lists: { rules: saved }, at: lastAt })
  }

  const projectOf = () => (projectDir ??= projectFolder(transport, here))

  async function readList(list: Watched): Promise<Partial<Lists> | null> {
    switch (list) {
      case "commands": {
        const rows = await readCommands(transport)
        return rows && { commands: rows }
      }
      case "skills": {
        const rows = await readSkills(transport, await projectOf())
        return rows && { skills: rows }
      }
      case "mcp": {
        const rows = await readMcp(transport, sharing?.marks())
        return rows && { mcp: rows }
      }
      default:
        return null
    }
  }

  // One read of a list at a time; a word that it changed during a read reads it once more after. A list as it was last
  // told is not told again.
  function tellList(list: Watched): void {
    const known = watched.get(list) ?? { reading: false, again: false, told: "" }
    watched.set(list, known)
    if (known.reading) {
      known.again = true
      return
    }
    known.reading = true
    void readList(list)
      .then((read) => {
        const text = read ? JSON.stringify(read) : known.told
        if (!read || text === known.told || ended || closed) return
        known.told = text
        out.push({ type: "lists", lists: read, at: lastAt })
      })
      .catch((error: unknown) => log.warn(`opencode: could not read the ${list}`, String(error)))
      .finally(() => {
        known.reading = false
        if (!known.again) return
        known.again = false
        tellList(list)
      })
  }

  // A turn spends from the allowance, so it is read again after each.
  function tellLimits(): void {
    void readLimits(transport).then((event) => {
      if (event && !ended && !closed) out.push({ ...event, at: lastAt })
    })
  }

  // Reads one connection's stream until it ends. `first` settles once the stream answers, or fails.
  async function pump(signal: AbortSignal, restarted: boolean, first: PromiseWithResolvers<void>): Promise<void> {
    const read = createEventReader()
    let seq: number | null = null
    let opened = false
    for await (const item of eventStream(transport, signal, deps.clock)) {
      if (holding) await holding
      if (item.type === "gone") {
        first.reject(new Error("opencode's service does not answer"))
        if (!opened || closed) return
        ended = true
        out.push(...translator.gone(lastAt), { type: "ended", problem: GONE, at: lastAt })
        return
      }
      const frame = read(item.frame)
      lastAt = frame.at
      // Every durable event of our session counts, the types we do not read too; a skipped number means the stream
      // missed one.
      const durable = frame.durable?.aggregateID === session ? frame.durable.seq : null
      if (durable !== null) {
        if (seq !== null && durable > seq + 1 && (await catchUp(frame.at))) return
        seq = Math.max(seq ?? durable, durable)
      }
      if (frame.kind === "unknown" && frame.type === "location.shutdown") {
        const reloaded = shutdown.safeParse(item.frame).data
        const folder = reloaded?.location.directory
        if (folder === options.cwd || folder === here) sharing?.check("reloaded", reloaded?.created)
      }
      if (frame.kind !== "event") {
        out.push(
          frame.kind === "unknown"
            ? { type: "seen", at: frame.at }
            : { type: "unreadable", what: frame.what, at: frame.at },
        )
        continue
      }
      const event = frame.event
      if (event.type === "server.connected") {
        connects += 1
        if (!readyTold || (restarted && !opened)) out.push({ type: "ready", at: frame.at })
        readyTold = true
        // The stream of a new connection starts now; what it missed comes from the resync.
        if (opened || restarted) own.wake()
        if (opened || restarted) sharing?.check("connected")
        const over = (opened || restarted) && (await catchUp(frame.at))
        // A list's word that it changed is no session event, so a gap in them does not show; a new stream reads them.
        if (!over && (opened || restarted)) for (const list of watched.keys()) tellList(list)
        opened = true
        seq = null
        first.resolve()
        settle()
        if (over) return
        continue
      }
      // opencode reads the config of each folder it has open, and says so for each.
      const folder = event.location?.directory
      const ours = folder === options.cwd || folder === here
      if (event.type === "config.updated" && ours) {
        for (const done of configWaiters) done()
        if (rulesAsked) void tellRules()
      }
      if (folder && ours && (event.type === "agent.updated" || event.type === "model.updated"))
        reread(event.type, folder)
      const changed = CHANGED[event.type]
      if (changed && ours && watched.has(changed)) tellList(changed)
      if (changed === "mcp" && ours) sharing?.check("changed")
      if (event.type === "session.forked") {
        forked.add(event.data.sessionID)
        if (forking?.id === event.data.sessionID) forking.resolve()
      }
      if (session === null || !translator.belongs(event, session)) {
        out.push({ type: "seen", at: frame.at })
        continue
      }
      const { told, passed } = cuts.read(event, session, frame.at)
      const events: AgentEvent[] = told
      try {
        for (const one of passed) events.push(...translator.event(one, frame.at))
      } catch (error) {
        log.error(`opencode: cannot translate ${event.type}`, error)
      }
      if (tell(events.length > 0 ? await withPlans(events) : [{ type: "seen" as const, at: frame.at }])) return
      if (rulesAsked && event.type === "permission.replied" && event.data.reply === "always") await tellRules()
      // A background shell's output stays readable once it exited; a stopped one's is gone.
      if (event.type === "shell.exited" && event.data.status !== "killed" && translator.readable(event.data.id))
        out.push(...(await shellOutput(transport, event.data.id, frame.at)))
    }
  }

  function reread(type: "agent.updated" | "model.updated", folder: string): void {
    const place = { "location[directory]": folder }
    rereading = rereading
      .then(async () => {
        if (ended || closed) return
        if (type === "agent.updated") return tellModes(place)
        const windows = await readWindows(transport, place)
        if (windows.size > 0) translator.windows(windows)
        if (models !== null) await tellModels(place)
      })
      .catch((error: unknown) => log.warn(`opencode: could not read again after ${type}`, String(error)))
  }

  async function open(restarted: boolean): Promise<void> {
    const first = Promise.withResolvers<void>()
    const timer = setTimeout(() => first.reject(new Error("opencode's event stream did not connect")), START_MS)
    void pump(stream.signal, restarted, first)
      .catch((error: unknown) => {
        log.error("opencode: the event pump failed", error)
        first.reject(error)
        if (ended || closed) return
        ended = true
        out.push(...translator.gone(lastAt), { type: "ended", problem: GONE, at: lastAt })
      })
      .finally(() => {
        // A stream closed before it connected settles nothing by itself.
        first.reject(new Error("opencode was closed"))
        settle()
      })
    try {
      await first.promise
    } finally {
      clearTimeout(timer)
    }
  }

  // Opened first, so opencode has the tools by the first prompt.
  const own = side
    ? NO_OWN_MCP
    : startOwnMcp({
        transport: () => transport,
        clock: deps.clock,
        session: () => session,
        subagent,
        relay: (call, signal) => options.relay?.(call, signal) ?? Promise.resolve(null),
        down: () => ended,
        version: deps.appVersion,
        tell: (events) => out.push(...events),
        late: (said, ask) => options.followUp?.(said, ask),
        at: () => lastAt,
      })
  own.setTools(options.clientTools)
  await open(false).catch((error: unknown) => {
    stream.abort()
    own.close()
    throw error
  })
  const allowed = (servers: readonly McpLaunch[]) => servers.filter((one) => !endpoint.off?.includes(one.name))
  for (const name of endpoint.off ?? []) {
    options.mcpHeld?.(name, OFF_WITH_OWN)
    options.mcpOff?.(name)
  }
  // A prompt waits for the shared MCP servers a while, not the start.
  sharing = side
    ? null
    : startSharedMcp(
        {
          transport: () => transport,
          folder: options.cwd,
          service: () => originOf(endpoint.url),
          held: (name, problem) => options.mcpHeld?.(name, problem),
          replaced: (name) => options.mcpReplaced?.(name, null),
          records: deps.mcpRecords,
          live: () => deps.livePids(),
        },
        allowed(options.mcpServers),
        options.ownMcp,
      )
  let handing = sharing !== null
  void sharing?.ready.then(() => (handing = false))
  let ref: { agent: typeof OPENCODE; id: string }
  try {
    // Read first, so a new session can start in the mode asked for. opencode takes any agent name, so only a listed
    // one goes out.
    const chosen = options.mode ?? (options.resume ? null : options.defaultMode)
    let modes = await readModes(transport)
    if (unlisted(modes, chosen)) modes = await pollModes(transport, chosen, deps.clock)
    // So the session is told its model and windows from the whole list.
    await awaitLoaded(transport, deps.clock)
    translator.windows(await readWindows(transport))
    tellLimits()
    const wanted = chosen !== null && modes?.rows.some((row) => row.id === chosen) ? chosen : null
    const ruled = modes?.permissions.get(wanted ?? modes.rows[0]?.id ?? "") ?? []
    const asking = options.asks ? await askRulesIn(transport, options.cwd, ruled) : []
    const made = await sessionFor(transport, options, options.resume ? null : wanted, asking)
    if (options.resume?.fork) await copied(made.id)
    session = made.id
    // A cut staged earlier: the history tells the chat, and it goes for good with the next send.
    if (made.revert) cuts.open(made.revert.messageID)
    translator.within(made.location.directory)
    here = made.location.directory
    ref = { agent: OPENCODE, id: made.id }
    // A new session without an agent of its own runs opencode's default, which it lists first.
    if (modes) out.push(...translator.modes(modes, made.agent ?? wanted ?? modes.rows[0]?.id ?? null, lastAt))
    toldModes = JSON.stringify(modes?.rows ?? [])
    const model = translator.model()
    out.push({
      type: "info",
      info: {
        id: made.id,
        model: { provider: model?.providerID ?? null, id: model?.id ?? "" },
        mode: made.agent ?? wanted ?? modes?.rows[0]?.id ?? "",
        cwd: made.location.directory,
        version: found.version,
        tools: [],
        mcpServers: [],
        skills: [],
        commands: [],
        subagents: [],
        plugins: [],
        // opencode names no sign-in.
        authSource: "",
      },
      at: lastAt,
    })
    await addInstructions(transport, made.id, options)
    if (options.resume) await denyQuestions(transport, made)
    // A session opened again may be mid-turn or wait on an ask, which only a catch-up reads; a new copy is neither.
    if (options.resume) {
      const fork = options.resume.fork
      const read = attach(made).then(() => !fork && catchUp(lastAt))
      holding = read.catch(() => null)
      try {
        if (await read) throw new Error(deleted || "opencode did not give the session")
      } finally {
        holding = null
      }
    }
    // A mode the user saved that is not the one running is said, as this one may allow more.
    const set = options.resume && wanted !== null && wanted !== made.agent ? await setMode(wanted) : null
    if (chosen !== null && (wanted === null || set?.ok === false)) {
      const runs = made.agent ?? modes?.rows[0]?.id ?? "its default agent"
      const text = modes
        ? `opencode has no ${chosen} agent here, so this session runs ${runs}`
        : `opencode did not list its agents, so this session does not run in ${chosen}`
      out.push({ type: "notice", level: "warning", text: set?.ok === false ? set.problem : text, at: lastAt })
    }
  } catch (error) {
    stream.abort()
    own.close()
    void sharing?.close()
    out.end()
    throw error
  }
  started.resolve()

  // A subagent of our session, or of one of its subagents.
  async function subagent(id: string): Promise<boolean> {
    const reply = await transport.request({ method: "GET", path: `/api/session/${id}` }).catch(() => null)
    const asked = reply ? answerOf(reply, created, "session") : null
    const parent = asked?.kind === "ok" ? asked.value.data.parentID : undefined
    return parent !== undefined && (parent === session || translator.child(parent))
  }

  // A fork settles once the service says the copy is done.
  async function copied(id: string): Promise<void> {
    if (forked.has(id)) return
    const done = Promise.withResolvers<void>()
    forking = { id, resolve: done.resolve }
    const timer = setTimeout(() => {
      log.warn("opencode: no word that the fork is done")
      done.resolve()
    }, START_MS)
    await done.promise
    clearTimeout(timer)
    forking = null
  }

  // The history shows what the session stored; the translator learns it, so a resync does not tell it again.
  async function attach(info: Session): Promise<void> {
    const reply = await transport
      .request({ method: "GET", path: `/api/session/${info.id}/message`, query: { order: "desc", limit: "20" } })
      .catch(() => null)
    const page = reply ? answerOf(reply, rawPage, "messages") : null
    const messages = page?.kind === "ok" ? rowsOf(page.value.data, message, "message").toReversed() : []
    out.push(
      ...translator.attached({ title: info.title ?? null, model: info.model, cost: info.cost, messages }, lastAt),
    )
  }

  async function setMode(mode: ModeId, asks?: boolean): Promise<Outcome> {
    if (ended || session === null) return { ok: false, problem: "opencode is not connected" }
    if (!translator.listed(mode)) return { ok: false, problem: `opencode has no agent ${mode}` }
    const done = switchSession(session, mode, asks)
    switching = done
    return done
  }

  async function switchSession(id: string, mode: ModeId, asks: boolean | undefined): Promise<Outcome> {
    const done = asks === undefined ? switched(await switchAgent(id, mode)) : await switchAsking(id, mode, asks)
    // A subagent's session can send more work to the sessions its own subagents ran in, which keep their rules.
    return done.ok && options.ephemeral ? ruleNested(id, mode, asks ?? false) : done
  }

  // A session opened again in a mode of its own switches before the rest here is set up.
  function switchAgent(id: string, mode: ModeId) {
    return transport
      .request({ method: "POST", path: `/api/session/${id}/agent`, body: { agent: mode } })
      .catch(() => null)
  }

  // The asks go on before the agent switches and come off after it, so no moment between allows more than both ends.
  async function switchAsking(id: string, mode: ModeId, asks: boolean): Promise<Outcome> {
    if (asks) {
      const set = await setAskRules(id, await askRulesIn(transport, here, translator.modeRules(mode)))
      return set.ok ? switched(await switchAgent(id, mode)) : set
    }
    const done = switched(await switchAgent(id, mode))
    return done.ok ? setAskRules(id, []) : done
  }

  async function ruleNested(id: string, mode: ModeId, asks: boolean): Promise<Outcome> {
    const nested = await nestedIn(id)
    if (!nested) return { ok: false, problem: "opencode did not list the sessions of its subagents" }
    if (nested.length === 0) return { ok: true, note: null }
    const rules = translator.modeRules(mode)
    // Without asks only what the mode refuses or asks about goes on them, so none gets more than it had.
    const wanted = asks
      ? await askRulesIn(transport, here, rules)
      : ASKED.flatMap((action) =>
          rules
            .filter((rule) => matches(rule.action, action) && rule.effect !== "allow")
            .map(({ resource, effect }) => ({ action, resource, effect })),
        )
    for (const each of nested) {
      // oxlint-disable-next-line no-await-in-loop -- one at a time on a shared service
      const set = await setAskRules(each, wanted)
      if (!set.ok) return set
    }
    return { ok: true, note: null }
  }

  // The sessions made under `id` for subagents, theirs included; null when opencode did not list them.
  async function nestedIn(id: string): Promise<string[] | null> {
    const reply = await transport
      .request({ method: "GET", path: "/api/session", query: { parentID: id, limit: "200" } })
      .catch(() => null)
    const listed = reply ? answerOf(reply, dataOf(z.array(z.looseObject({ id: z.string() }))), "sessions") : null
    if (listed?.kind !== "ok") return null
    const under = await Promise.all(listed.value.data.map((row) => nestedIn(row.id)))
    if (!under.every((ids) => ids !== null)) return null
    return [...listed.value.data.map((row) => row.id), ...under.flat()]
  }

  async function rulesOf(id: string): Promise<Rule[] | null> {
    const reply = await transport.request({ method: "GET", path: `/api/session/${id}` }).catch(() => null)
    const asked = reply ? answerOf(reply, created, "session") : null
    return asked?.kind === "ok" ? (asked.value.data.permissions ?? []).map(plain) : null
  }

  // Puts `asking` in place of the session's rules on edits and commands, which on a subagent's session are all
  // YellowCode's, and reads them back.
  async function setAskRules(id: string, asking: Rule[]): Promise<Outcome> {
    const refused = { ok: false as const, problem: "opencode did not change what the session asks about" }
    const rules = await rulesOf(id)
    if (!rules) return refused
    const next = [...rules.filter((rule) => !ASKED.includes(rule.action)), ...asking]
    const reply = await transport
      .request({ method: "PATCH", path: `/api/session/${id}`, body: { permissions: next } })
      .catch(() => null)
    if (reply?.status !== 204 && reply?.status !== 200) return refused
    return JSON.stringify(await rulesOf(id)) === JSON.stringify(next) ? { ok: true, note: null } : refused
  }

  async function send(prompt: Prompt): Promise<Outcome> {
    if (ended || session === null) return { ok: false, problem: "opencode is not connected" }
    written = true
    if (cuts.staged() !== null || queuedReverts > 0) {
      const back = await goBack(null)
      if (!back.ok) return { ok: false, problem: back.problem }
    }
    await switching
    await picking
    await own.attached()
    if (handing) {
      const late = new AbortController()
      await Promise.race([sharing?.ready, deps.clock.sleep(HAND_MS, late.signal)])
      late.abort()
    }
    if (prompt.command?.name === COMPACT.name) return compact(prompt)
    if (prompt.command) return sendCommand(prompt, prompt.command)
    translator.sending(prompt.id)
    const sent = await transport
      .request({ method: "POST", path: `/api/session/${session}/prompt`, body: promptBody(prompt) })
      .catch(() => null)
    const answer = sent ? answerOf(sent, accepted, "prompt") : null
    if (answer?.kind !== "ok") {
      translator.unsent(prompt.id)
      return {
        ok: false,
        problem: answer?.kind === "error" && answer.message ? answer.message : "opencode did not take the message",
      }
    }
    const { id, time } = answer.value.data
    if (id !== messageOf(prompt.id) && !renamed) {
      renamed = true
      log.warn("opencode: the service gave a prompt another id than the one sent")
    }
    out.push(...translator.sent(prompt, id, time.created))
    return { ok: true, note: null }
  }

  // opencode summarizes the session as a turn of its own, which the stream tells; the prompt shows as typed.
  async function compact(prompt: Prompt): Promise<Outcome> {
    if (session === null) return { ok: false, problem: "opencode is not connected" }
    if (translator.running()) return { ok: false, problem: "opencode compacts between turns only" }
    if (prompt.command?.args) return { ok: false, problem: "opencode's /compact takes no instructions" }
    const sent = await transport
      .request({ method: "POST", path: `/api/session/${session}/compact`, body: { delivery: prompt.delivery } })
      .catch(() => null)
    const answer = sent ? answerOf(sent, z.unknown(), "compact") : null
    if (answer?.kind !== "ok")
      return {
        ok: false,
        problem: answer?.kind === "error" && answer.message ? answer.message : "opencode did not compact the session",
      }
    out.push({
      type: "user",
      prompt: prompt.id,
      text: prompt.text,
      images: [],
      to: null,
      history: false,
      cutPoint: false,
      at: lastAt,
    })
    return { ok: true, note: null }
  }

  // opencode answers a command with no message id; the message it makes of the command's template shows as typed.
  async function sendCommand(prompt: Prompt, command: { name: string; args: string }): Promise<Outcome> {
    if (session === null) return { ok: false, problem: "opencode is not connected" }
    translator.commanding(prompt)
    const sent = await transport
      .request({ method: "POST", path: `/api/session/${session}/command`, body: commandBody(prompt, command) })
      .catch(() => null)
    const answer = sent ? answerOf(sent, z.unknown(), "command") : null
    if (answer?.kind === "ok") return { ok: true, note: null }
    translator.unsent(prompt.id)
    return {
      ok: false,
      problem: answer?.kind === "error" && answer.message ? answer.message : "opencode did not run the command",
    }
  }

  // A prompt still in opencode's inbox comes back out; one it took in meanwhile stays.
  async function withdraw(prompt: PromptId): Promise<boolean> {
    if (ended || session === null) return false
    const inbox = encodeURIComponent(translator.messageFor(prompt))
    const reply = await transport
      .request({ method: "DELETE", path: `/api/session/${session}/inbox/${inbox}` })
      .catch(() => null)
    const answer = reply ? answerOf(reply, z.unknown(), "inbox cancel") : null
    if (answer?.kind !== "ok") return false
    translator.withdrawn(prompt)
    out.push({ type: "user.withdrawn", prompt, at: lastAt })
    return true
  }

  // One revert request, settled once its event came; a lost event stops the wait after REVERT_MS.
  async function revert(want: Revert, refused: string): Promise<Outcome> {
    if (ended || session === null) return { ok: false, problem: "opencode is not connected" }
    const base = `/api/session/${session}/revert`
    const watch = cuts.watch(want)
    const reply = await transport
      .request(
        want.type === "staged"
          ? { method: "POST", path: `${base}/stage`, body: { messageID: want.message, files: false } }
          : want.type === "cleared"
            ? { method: "DELETE", path: base }
            : { method: "POST", path: `${base}/commit` },
      )
      .catch(() => null)
    const answer = reply ? answerOf(reply, z.unknown(), "revert") : null
    if (answer?.kind !== "ok") {
      watch.drop()
      if (answer?.kind === "error" && answer.message) log.warn(`opencode: revert ${want.type} refused`, answer.message)
      return { ok: false, problem: answer?.kind === "error" && answer.tag === "SessionBusyError" ? BUSY : refused }
    }
    cuts.applied(want)
    let timer: ReturnType<typeof setTimeout> | undefined
    const late = new Promise<"late">((resolve) => (timer = setTimeout(() => resolve("late"), REVERT_MS)))
    const settled = await Promise.race([watch.settled, late]).finally(() => clearTimeout(timer))
    if (settled === "late") {
      watch.drop()
      log.warn(`opencode: no word that the revert was ${want.type}`)
    }
    return { ok: true, note: null }
  }

  function queueRevert<T>(work: () => Promise<T>): Promise<T> {
    queuedReverts += 1
    const done = reverting.then(work).finally(() => (queuedReverts -= 1))
    reverting = done.catch(() => {})
    return done
  }

  const cut = (before: PromptId) =>
    queueRevert(() =>
      revert({ type: "staged", message: translator.messageFor(before) }, "opencode did not cut the conversation"),
    )

  const undoCut = () =>
    queueRevert(() =>
      cuts.staged() === null
        ? Promise.resolve({ ok: true as const, note: null })
        : revert({ type: "cleared" }, "opencode did not bring the conversation back"),
    )

  // The cut goes in at `before`, staged again if opencode does not hold it (it refused it, or the stage was cleared
  // since), and the conversation loses it for good. opencode would commit any stage with the next prompt, so one
  // the chat does not hide is cleared, unless the session was opened with it.
  function goBack(before: PromptId | null): Promise<{ ok: true } | { ok: false; problem: string }> {
    return queueRevert(async () => {
      const staged = cuts.staged()
      if (before === null && staged !== null && cuts.opened() === null) {
        const cleared = await revert({ type: "cleared" }, "opencode did not bring the conversation back")
        return cleared.ok ? { ok: true } : cleared
      }
      const target = before === null ? staged : translator.messageFor(before)
      // Another client may have committed it already.
      if (target === null || cuts.deleted(target)) return { ok: true }
      const refused = "Cannot rewind the conversation to this prompt"
      if (staged !== target) {
        const done = await revert({ type: "staged", message: target }, refused)
        if (!done.ok) return done
      }
      const done = await revert({ type: "committed", message: target }, refused)
      return done.ok ? { ok: true } : done
    })
  }

  // The turn's end comes as its own event, with the text streamed so far. A prompt steered into the turn runs next,
  // as on Claude; without `resume` opencode would keep it until the next send.
  async function interrupt(): Promise<Outcome> {
    if (ended || session === null) return { ok: false, problem: "opencode is not connected" }
    out.push({ type: "interrupt", state: "asked", at: lastAt })
    const reply = await transport
      .request({ method: "POST", path: `/api/session/${session}/interrupt`, query: { resume: "true" } })
      .catch(() => null)
    const answer = reply ? answerOf(reply, interruptReply, "interrupt") : null
    const done = answer?.kind === "ok" && answer.value.interrupted
    out.push({ type: "interrupt", state: done ? "answered" : "refused", at: lastAt })
    if (done) return { ok: true, note: null }
    if (answer?.kind === "ok") return { ok: false, problem: "opencode was not running a turn" }
    return {
      ok: false,
      problem: answer?.kind === "error" && answer.message ? answer.message : "opencode did not interrupt the turn",
    }
  }

  // A shell is removed, a subagent's session interrupted.
  async function stop(id: string): Promise<Outcome> {
    if (ended || session === null) return { ok: false, problem: "opencode is not connected" }
    if (!translator.has(id)) return { ok: false, problem: "opencode does not know this task" }
    out.push(...translator.stopping(id, lastAt))
    const reply = await transport
      .request(
        translator.isShell(id)
          ? { method: "DELETE", path: `/api/shell/${id}` }
          : { method: "POST", path: `/api/session/${id}/interrupt` },
      )
      .catch(() => null)
    const answer = reply ? answerOf(reply, z.unknown(), "stop") : null
    if (answer?.kind === "ok") return { ok: true, note: null }
    translator.refused(id)
    const problem = answer?.kind === "error" && answer.message ? answer.message : "opencode did not stop the task"
    return { ok: false, problem }
  }

  async function replyTo(id: AskId, given: AskReply): Promise<void> {
    if (ended || own.answer(id, given)) return
    const known = translator.askOf(id)
    if (!known) return log.warn("opencode: an answer to an ask that is not open")
    if (known.form) return replyToForm(id, known.session, known.request, formReply(known.form, given))
    const body = permissionReply(given)
    if (!body) return log.warn(`opencode: a permission takes no ${given.type} reply`)
    translator.answering(id, body.message ?? "")
    const sent = await transport
      .request({ method: "POST", path: `/api/session/${known.session}/permission/${known.request}/reply`, body })
      .catch(() => null)
    const answer = sent ? answerOf(sent, z.unknown(), "permission reply") : null
    if (answer?.kind === "ok") return
    translator.answering(id, "")
    log.warn(
      `opencode: the permission reply did not go through (${answer?.kind === "error" ? answer.tag || answer.status : "no answer"})`,
    )
    await askAgain(id, `/api/session/${known.session}/permission`, known.request)
  }

  // A dismissed form ends the turn, as opencode's own TUI does.
  async function replyToForm(
    id: AskId,
    of: string,
    request: string,
    reply: ReturnType<typeof formReply>,
  ): Promise<void> {
    const path = `/api/session/${of}/form/${request}`
    const sent = await transport
      .request(
        reply === "dismiss"
          ? { method: "DELETE", path }
          : { method: "POST", path: `${path}/reply`, body: { answer: reply.answer } },
      )
      .catch(() => null)
    const answer = sent ? answerOf(sent, z.unknown(), "form reply") : null
    if (answer?.kind === "ok") return
    log.warn(
      `opencode: the form reply did not go through (${answer?.kind === "error" ? answer.tag || answer.status : "no answer"})`,
    )
    await askAgain(id, `/api/session/${of}/form`, request)
  }

  // A reply that did not go through leaves opencode waiting, so the chat asks again. Not when opencode no longer waits:
  // another client answered first, and its reply closes the ask.
  async function askAgain(id: AskId, path: string, request: string): Promise<void> {
    const reply = await transport.request({ method: "GET", path }).catch(() => null)
    const waiting = reply ? answerOf(reply, dataOf(z.array(z.looseObject({ id: z.string() }))), path) : null
    if (waiting?.kind === "ok" && !waiting.value.data.some((row) => row.id === request)) return
    const events = translator.askAgain(id, lastAt)
    if (events.length === 0) return
    const text = "opencode did not take the answer, so it asks again"
    out.push(...events, { type: "notice", level: "warning", text, at: lastAt })
  }

  async function removeRule(id: string): Promise<Outcome> {
    if (ended) return { ok: false, problem: "opencode is not connected" }
    const reply = await transport.request({ method: "DELETE", path: `/api/permission/saved/${id}` }).catch(() => null)
    const answer = reply ? answerOf(reply, z.unknown(), "saved permission") : null
    if (answer?.kind !== "ok")
      return {
        ok: false,
        problem: answer?.kind === "error" && answer.message ? answer.message : "opencode did not remove the rule",
      }
    rulesAsked = true
    await tellRules()
    return { ok: true, note: null }
  }

  function refresh(list: ListName): void {
    if (ended) return
    if (list === "modes") return void tellModes()
    if (list === "models") return void tellModels()
    if (list === "commands" || list === "skills" || list === "mcp") return tellList(list)
    if (list !== "rules") return
    rulesAsked = true
    void tellRules()
  }

  // opencode turns a server on or off in the running service, for every client of the folder, and writes no config.
  // Connecting a connected server starts it again. The list follows on opencode's word that the server changed.
  async function mcpRequest(name: string, action: "connect" | "disconnect", refused: string): Promise<Outcome> {
    if (ended) return { ok: false, problem: "opencode is not connected" }
    const reply = await transport
      .request({ method: "POST", path: `/api/experimental/mcp/${encodeURIComponent(name)}/${action}` })
      .catch(() => null)
    const answer = reply ? answerOf(reply, z.unknown(), "MCP server") : null
    if (answer?.kind === "ok") return { ok: true, note: null }
    return { ok: false, problem: answer?.kind === "error" && answer.message ? answer.message : refused }
  }

  // With the list, the model the session runs: its pick, else its mode's, else opencode's default.
  // `changed`: the folder opencode said changed, whose list is told only when it differs.
  async function tellModels(changed?: Query): Promise<void> {
    const read = await readModels(transport, changed)
    if (!read || ended || closed) return
    if (changed && JSON.stringify(read) === JSON.stringify(models)) return
    models = read
    out.push({ type: "lists", lists: { models: read }, at: lastAt })
    const fallback = await defaultRef(transport, changed)
    if (!ended && !closed) out.push(...translator.listedModels(read, fallback, lastAt))
  }

  const listedModel = (choice: ModelRef) =>
    models
      ?.flatMap((group) => group.models)
      .find((row) => row.ref.id === choice.id && (choice.provider === null || row.ref.provider === choice.provider))

  // A folder opencode is still loading lists no models, or not yet every provider, as with its agents. So a provider
  // that is not listed is looked for again for a while.
  async function awaitProvider(wanted: ModelRef): Promise<void> {
    if (models === null) await tellModels()
    if (listsProvider(models, wanted)) return
    for (let poll = 0; poll < POLLS; poll++) {
      if (ended || closed) return
      // oxlint-disable-next-line no-await-in-loop -- polls a folder that is loading
      await deps.clock.sleep(POLL_MS, new AbortController().signal)
      // oxlint-disable-next-line no-await-in-loop -- polls a folder that is loading
      if (listsProvider(await readModels(transport), wanted)) return tellModels()
    }
  }

  // One switch at a time, each made from what the last one left; `make` gives the model, or why there is none. The
  // models are read inside the turn, so a prompt sent right after the pick waits for the switch.
  function pick(wanted: () => ModelRef | null, make: () => WireModel | string, refused: string): Promise<Outcome> {
    const done = picking.then(async (): Promise<Outcome> => {
      if (ended || session === null) return { ok: false, problem: "opencode is not connected" }
      const looked = wanted()
      if (looked) await awaitProvider(looked)
      const model = make()
      if (typeof model === "string") return { ok: false, problem: model }
      const reply = await transport
        .request({ method: "POST", path: `/api/session/${session}/model`, body: { model } })
        .catch(() => null)
      const answer = reply ? answerOf(reply, z.unknown(), "model switch") : null
      if (answer?.kind !== "ok")
        return { ok: false, problem: answer?.kind === "error" && answer.message ? answer.message : refused }
      // Told now, so a pick right after this one starts from it.
      out.push(...translator.chosen(model, lastAt))
      return { ok: true, note: null }
    })
    picking = done.catch(() => {})
    return done
  }

  const runningModel = (): ModelRef | null => {
    const now = translator.model()
    return now ? { provider: now.providerID, id: now.id } : null
  }

  // opencode takes any model and variant and fails the next turn on one it lacks, so only listed ones go out. The variant
  // goes with the model when the new one has it too.
  async function setModel(choice: ModelRef): Promise<Outcome> {
    return pick(
      () => choice,
      () => {
        const row = listedModel(choice)
        const provider = row?.ref.provider
        if (!row || !provider) return `opencode has no model ${choice.id}`
        const variant = translator.model()?.variant
        const keeps = variant !== undefined && row.efforts.some(({ id }) => id === variant)
        return { providerID: provider, id: row.ref.id, ...(keeps ? { variant } : {}) }
      },
      "opencode did not switch the model",
    )
  }

  // The default, or null, is no variant.
  async function setEffort(effort: EffortId | null): Promise<Outcome> {
    return pick(
      runningModel,
      () => {
        const now = translator.model()
        if (!now) return "opencode did not say which model the session runs"
        const row = listedModel({ provider: now.providerID, id: now.id })
        if (effort !== null && !row?.efforts.some(({ id }) => id === effort))
          return `opencode has no effort ${effort} for this model`
        const variant = effort === null || effort === DEFAULT_VARIANT ? {} : { variant: effort }
        return { providerID: now.providerID, id: now.id, ...variant }
      },
      "opencode did not change the effort",
    )
  }

  async function tellModes(changed?: Query): Promise<void> {
    const read = await readModes(transport, changed)
    // A folder loading again lists none for a moment.
    if (!read || read.rows.length === 0 || ended || closed) return
    const events = translator.modes(read, null, lastAt)
    const rows = JSON.stringify(read.rows)
    if (!changed || rows !== toldModes) out.push(...events)
    toldModes = rows
  }

  // opencode tells the new title as session.renamed, like the ones it makes. A title it already has is not written again.
  async function rename(named: string): Promise<Outcome> {
    if (ended || session === null) return { ok: false, problem: "opencode is not connected" }
    written = true
    const title = options.ephemeral ? childTitle(named) : named
    if (translator.title() === title) return { ok: true, note: null }
    const reply = await transport
      .request({ method: "PATCH", path: `/api/session/${session}`, body: { title } })
      .catch(() => null)
    const answer = reply ? answerOf(reply, z.unknown(), "rename") : null
    if (answer?.kind === "ok") return { ok: true, note: null }
    const problem = answer?.kind === "error" && answer.message ? answer.message : "opencode did not rename the session"
    log.warn("opencode: rename failed", problem)
    return { ok: false, problem }
  }

  async function readSettings() {
    const rows = await settingRows(transport, options.cwd)
    if (!rows) throw new Error("opencode did not give its config")
    return rows
  }

  // True once opencode read the session's config again, false after `ms`.
  function configRead(ms: number): { read: Promise<boolean>; drop(): void } {
    const { promise, resolve } = Promise.withResolvers<boolean>()
    const done = () => resolve(true)
    const timer = setTimeout(() => resolve(false), ms)
    const drop = () => {
      clearTimeout(timer)
      configWaiters.delete(done)
    }
    configWaiters.add(done)
    return { read: promise.finally(drop), drop }
  }

  // Resolves once opencode has the new value, so the next read shows it.
  async function writeSettingNow(id: string, value: SettingValue): Promise<Outcome> {
    if (ended) return { ok: false, problem: "opencode is not connected" }
    const wait = configRead(CONFIG_MS)
    const done = await writeSetting(transport, id, value)
    if (!done.ok) {
      wait.drop()
      return done
    }
    if (!(await wait.read)) log.warn("opencode: no word that the config was read again")
    return done
  }

  // Ctrl+B: opencode moves the calls that block the turn to the background.
  async function background(): Promise<Outcome> {
    if (ended || session === null) return { ok: false, problem: "opencode is not connected" }
    const reply = await transport
      .request({ method: "POST", path: `/api/session/${session}/background` })
      .catch(() => null)
    const answer = reply ? answerOf(reply, z.unknown(), "background") : null
    if (answer?.kind === "ok") return { ok: true, note: null }
    const problem =
      answer?.kind === "error" && answer.message ? answer.message : "opencode did not send it to the background"
    return { ok: false, problem }
  }

  // Before the first step, the session runs opencode's default model.
  async function context() {
    const known = translator.context()
    if (known) return contextReport(known.model, known.used, known.window)
    const fallback = await defaultModel(transport)
    if (!fallback) throw new Error("opencode did not say which model the session runs")
    return contextReport(fallback.model, 0, fallback.window)
  }

  async function restart(saved: RestartOptions): Promise<Outcome> {
    if (!ended || closed) return { ok: false, problem: "opencode is still connected" }
    if (deleted !== null) return { ok: false, problem: deleted }
    out.push({ type: "starting", at: lastAt })
    try {
      endpoint = await deps.service(binary, options.cwd, found.version)
      // The service can take a while, and a close meanwhile must leave no stream behind.
      if (closed) return { ok: false, problem: "opencode was closed" }
      transport = deps.transport(endpoint, options.cwd)
      stream = new AbortController()
      ended = false
      await open(true)
      if (closed) return { ok: false, problem: "opencode was closed" }
      if (saved.mcpServers) void sharing?.set(allowed(saved.mcpServers), saved.ownMcp)
      // The last pick, as a session opened again gets it.
      const set = saved.mode === null ? null : await setMode(saved.mode)
      if (set?.ok === false) out.push({ type: "notice", level: "warning", text: set.problem, at: lastAt })
      return { ok: true, note: null }
    } catch (error) {
      stream.abort()
      ended = true
      const problem = error instanceof Error ? error.message : "opencode did not start"
      out.push({ type: "ended", problem: { text: problem, detail: [] }, at: lastAt })
      return { ok: false, problem }
    }
  }

  const agent: OpencodeAgent = {
    kind: OPENCODE,
    session: ref,
    version: found.version,
    caps: OPENCODE_CAPS,
    events: out,
    send,
    withdraw,
    model: () => translator.model(),
    interrupt,
    answer: replyTo,
    restart,
    async close() {
      if (closed) return
      closed = true
      stream.abort()
      own.close()
      out.push({ type: "ended", problem: null, at: lastAt })
      out.end()
      const undo = sharing?.close()
      // A session not kept goes, mid-turn too; opencode stops the turn itself.
      // A session we made and nobody used would stay in opencode's list as "Untitled session", so it goes.
      const drop = async (id: string) => {
        const ours = options.resume === null && !written && translator.title() === null
        if (ours && (await unused(transport, id))) return deleteSession(transport, id)
        return Promise.all([allowQuestions(transport, id), dropInstructions(transport, id)])
      }
      // Also after a lost connection: the service may be back, with our question rule still on the session.
      const leave =
        session === null || deleted !== null
          ? Promise.resolve()
          : options.ephemeral
            ? deleteSession(transport, session)
            : drop(session)
      let timer: ReturnType<typeof setTimeout> | undefined
      const late = new Promise<void>((resolve) => (timer = setTimeout(resolve, LEAVE_MS)))
      await Promise.race([Promise.all([leave, undo]), late]).finally(() => clearTimeout(timer))
    },
    setMode,
    setModel,
    setEffort,
    setExtraEffort: later("extra effort"),
    setThinking: later("thinking"),
    rename,
    cut,
    undoCut,
    refresh,
    tasks: { stop, background },
    mcp: {
      toggle(name, on) {
        sharing?.toggled(name, on)
        return mcpRequest(
          name,
          on ? "connect" : "disconnect",
          on ? "opencode did not turn the server on" : "opencode did not turn the server off",
        )
      },
      reconnect: (name) => mcpRequest(name, "connect", "opencode did not reconnect the server"),
      login: later("MCP login"),
    },
    skills: { toggle: later("skills"), reload: later("skills") },
    permissions: { remove: removeRule },
    settings: { rows: readSettings, write: writeSettingNow },
    context,
    usage: () => Promise.reject(new Error("opencode usage is not built yet")),
    files: (query) => findFiles(transport, query),
    setClientTools(tools) {
      if (closed) return Promise.resolve({ ok: false, problem: "opencode was closed" })
      own.setTools(tools)
      return Promise.resolve({ ok: true, note: null })
    },
    setMcpServers: (servers) =>
      sharing?.set(allowed(servers)) ?? Promise.resolve({ ok: false, problem: "opencode is not connected" }),
    take: (call, signal, claim) => own.take(call, signal, claim),
    goBack,
    connected(count) {
      const done = Promise.withResolvers<void>()
      waiters.push({ count, resolve: done.resolve })
      settle()
      return done.promise
    },
  }
  return agent
}

// A side question: a copy of the session with every tool denied, asked once and deleted. Marked as not kept, so a
// copy a crash left behind goes with the leftovers.
async function sideAnswer(
  prompt: string,
  cwd: string,
  options: OneShotOptions & { from: SessionRef },
  deps: Deps,
  transport: Transport,
): Promise<string | null> {
  const agent = await connect(
    {
      cwd,
      resume: { ref: options.from, fork: true, at: null },
      mode: null,
      defaultMode: null,
      model: null,
      effort: null,
      extraEffort: false,
      thinking: false,
      instructions: [],
      skills: [],
      clientTools: [],
      mcpServers: [],
      ephemeral: true,
      plain: true,
    },
    deps,
    true,
  )
  try {
    // The copy runs the model the session runs on screen.
    const picked = options.model ? await agent.setModel(options.model) : null
    if (picked && !picked.ok) log.warn("opencode: the side question kept the copy's model", picked.problem)
    const marked = await agent.rename("YellowCode side question")
    const denied = marked.ok && (await denyTools(transport, agent.session.id))
    if (!denied) return null
    const id = crypto.randomUUID()
    const answered = (async () => {
      let asked = false
      const said: string[] = []
      for await (const event of agent.events) {
        if (event.type === "user" && event.prompt === id) asked = true
        else if (!asked) continue
        else if (event.type === "text.end" && event.text) said.push(event.text)
        else if (event.type === "turn.end")
          return event.error === null && !event.interrupted ? said.join("\n\n") || null : null
        else if (event.type === "ended") return null
      }
      return null
    })()
    const prompted: Prompt = {
      id,
      text: prompt,
      images: [],
      command: null,
      to: null,
      delivery: "queue",
      kept: [],
      context: null,
      shells: [],
    }
    const sent = await agent.send(prompted)
    if (!sent.ok) return null
    let timer: ReturnType<typeof setTimeout> | undefined
    const late = new Promise<null>((resolve) => (timer = setTimeout(() => resolve(null), options.timeoutMs ?? SIDE_MS)))
    return await Promise.race([answered, late]).finally(() => clearTimeout(timer))
  } finally {
    await agent.close()
  }
}

const SIDE_MS = 120_000
const DENY_ALL: Rule = { action: "*", resource: "*", effect: "deny" }

async function denyTools(transport: Transport, id: string): Promise<boolean> {
  const reply = await transport.request({ method: "GET", path: `/api/session/${id}` }).catch(() => null)
  const asked = reply ? answerOf(reply, created, "session") : null
  if (asked?.kind !== "ok") return false
  const rules = (asked.value.data.permissions ?? []).map(plain)
  const done = await transport
    .request({ method: "PATCH", path: `/api/session/${id}`, body: { permissions: [...rules, DENY_ALL] } })
    .catch(() => null)
  return done?.status === 204 || done?.status === 200
}

export function startOpencode(options: StartOptions, deps: Partial<Deps> = {}): Promise<OpencodeAgent> {
  return connect(options, { ...realDeps, ...deps })
}

export function opencodeKind(deps: Partial<Deps> = {}): Omit<AgentKind, "start"> & {
  start(options: StartOptions): Promise<OpencodeAgent>
  // The modes a new session can start in, for a subagent's.
  listModes(cwd: string): Promise<ModeRow[]>
} {
  const merged = { ...realDeps, ...deps }
  // The session last started, whose model makes the titles.
  let latest: OpencodeAgent | null = null
  let checked: ReturnType<typeof usable> | null = null
  // The lists share one look for the service while it runs, and a failed one holds until the next detection or start,
  // so each list does not start the service again.
  let finding: Promise<Endpoint> | null = null
  let failed: Error | null = null
  // Once per kind: sessions not kept that a YellowCode which is gone left behind.
  let leftovers: Promise<void> | null = null
  function endpoint(binary: string, cwd: string, version: string): Promise<Endpoint> {
    if (failed !== null) return Promise.reject(failed)
    finding ??= merged
      .service(binary, cwd, version)
      .catch((error: unknown) => {
        failed = error instanceof Error ? error : new Error(String(error))
        throw failed
      })
      .finally(() => (finding = null))
    return finding
  }
  // The lists read the service a session in `cwd` would, and start it as `start` would. The agent is checked once per kind.
  async function service(cwd: string): Promise<Transport> {
    checked ??= usable(merged)
    const { binary, version } = await checked.catch((error: unknown) => {
      checked = null
      throw error
    })
    return merged.transport(await endpoint(binary, cwd, version), cwd)
  }
  return {
    id: OPENCODE,
    name: OPENCODE_NAME,
    caps: OPENCODE_CAPS,
    detect: () => {
      failed = null
      return merged.detect()
    },
    start: (options) => {
      failed = null
      leftovers ??= service(options.cwd)
        .then(deleteLeftovers)
        .catch((error: unknown) =>
          log.warn("opencode: leftover sessions not read", error instanceof Error ? error.message : String(error)),
        )
      return connect(options, merged).then((agent) => {
        latest = agent
        return agent
      })
    },
    sessions: async (cwd) => listSessions(await service(cwd), cwd),
    remove: {
      loses: "opencode deletes the conversation for good, with its subagents.",
      async run(ref) {
        const transport = await service(process.cwd())
        if (await works(transport, ref.id)) return { ok: false, problem: "opencode is working in this session" }
        const gone = await deleteSession(transport, ref.id)
        return gone ? { ok: true, note: null } : { ok: false, problem: "opencode did not delete the session" }
      },
    },
    search: async (query, refs, signal, found) =>
      searchSessions(await service(process.cwd()), query, refs, signal, found),
    // Any folder will do for reading a session by its id.
    history: async (ref, cursor) => historyPage(await service(process.cwd()), ref.id, cursor),
    async listModels(cwd) {
      const transport = await service(cwd)
      await awaitLoaded(transport, merged.clock)
      const groups = await readSettledModels(transport)
      if (!groups) throw new Error("opencode listed no models")
      return groups
    },
    async limits(cwd) {
      const event = await readLimits(await service(cwd))
      return { plan: event ? "OpenCode Go" : null, windows: event?.type === "limits" ? event.windows : [] }
    },
    async listModes(cwd) {
      const transport = await service(cwd)
      let modes = await readModes(transport)
      if (unlisted(modes, null)) modes = await pollModes(transport, null, merged.clock)
      return modes?.rows ?? []
    },
    oneShot: (prompt, cwd, options = {}) => {
      const { from } = options
      if (from)
        return service(cwd)
          .then((transport) => sideAnswer(prompt, cwd, { ...options, from }, merged, transport))
          .catch((error: unknown) => {
            log.warn("opencode: side question failed", error instanceof Error ? error.message : String(error))
            return null
          })
      return service(cwd).then(
        (transport) => {
          const asked = options.model?.provider ? { providerID: options.model.provider, id: options.model.id } : null
          return answerOnce(transport, prompt, asked ?? latest?.model() ?? null, options.timeoutMs)
        },
        (error: unknown) => {
          log.warn("opencode: session title failed", error instanceof Error ? error.message : String(error))
          return null
        },
      )
    },
  }
}
