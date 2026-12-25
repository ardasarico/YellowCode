import { join } from "node:path"
import { shellFolder } from "../ask-folder.ts"
import { schemaFields } from "../../shared/elicitation.ts"
import { CLAUDE_PROJECTS, projectFolder } from "../projects.ts"
import { otherFolder } from "../../shared/folder.ts"
import { endSession, feed, openHeldAsk } from "../translate.ts"
import type { LiveProvider } from "../provider.ts"
import { log } from "../../../log/log.ts"
import { commandRows, modelRows } from "../wire/messages.ts"
import { OWN_ASK } from "../../../own-tools/names.ts"
import { allowTool, answerElicitation, initializeRequest } from "../wire/outgoing.ts"
import { parse } from "../wire/parse.ts"
import type { SessionStore } from "../../../session/session.ts"
import type { Accessor } from "solid-js"
import type { ClientTool, McpLaunch, OwnMcp } from "../../../agent/agent.ts"
import type { ModeId } from "../../../agent/ids.ts"
import type { StoredSettings } from "../../../settings/settings-file.ts"
import { type ClaudeSource, createClaudeSource } from "./process.ts"
import { hostEnv, projectArgs } from "./cli.ts"
import { type AskServer, createAskServer } from "./ask-server.ts"
import { claudeArgs, launchOf, type Lean, type Spawn } from "./args.ts"
import { type Controls, createControls, type Knobs } from "./controls.ts"
import { createExtensions, type Extensions } from "./extensions.ts"
import { createCompactWindow } from "./compact-window.ts"
import { createMcpControls, type McpControls } from "./mcp.ts"
import { mods } from "../../../mods/mods.ts"
import { syncModServers } from "./mod-tools.ts"
import { createOwnQuestions, type OwnQuestions } from "./own-questions.ts"
import { OWN_ASK_INIT } from "../../../own-tools/ask-tool.ts"
import { createRequests, refusal, type Requests, RequestTimeout } from "./requests.ts"
import type { Source } from "./source.ts"
import { createTaskControls, type TaskControls } from "./tasks.ts"
import { chromeArgs } from "../chrome.ts"
import { serversOff } from "../own-mcp.ts"
import { describeExit } from "../../shared/stdio.ts"

// claude neither reads nor writes its own memory, and the memory part of its system prompt goes.
const MEMORY_OFF = { CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1" }
const INVALID_LOG_EVERY = 100
const EXIT_WAIT_MS = 3000
const INITIALIZE_TIMEOUT_MS = 60_000
// A closed claude ends within its own idle grace and kill timers; this only bounds a process that will not die.
const CLOSE_WAIT_MS = 8000

export type Connection = {
  session: SessionStore
  source: ClaudeSource
  requests: Requests
  controls: Controls
  mcp: McpControls
  extensions: Extensions
  tasks: TaskControls
  spawn: Spawn
  // Sends initialize and reads claude's lines into the session; called once, when the app is ready for them.
  start(): void
  // Stops claude and leaves the session as it is (another session opens, the app quits); resolves once the claude
  // process has ended, or after CLOSE_WAIT_MS.
  close(): Promise<void>
}

// False once claude has exited or its pipe closed.
export function accepts(live: Connection): boolean {
  const exit = live.source.exitNow()
  return exit.code === null && exit.signal === null && !exit.closed
}

const invalidCounts = new Map<string, number>()

// Feeds a source's lines to the session. Live, claude's own requests that nothing here handles get an error reply.
export async function pump(
  source: Source,
  session: SessionStore,
  live: {
    requests: Requests
    controls: Controls
    asks: AskServer
    questions?: OwnQuestions
    // A Bash call claude asks about.
    asked?: (requestId: string, toolUseId: string) => void
  } | null,
): Promise<void> {
  let yielded = performance.now()
  try {
    for await (const event of source.events) {
      const parsed = parse(event.line)
      if (parsed.kind === "invalid") {
        const count = (invalidCounts.get(parsed.key) ?? 0) + 1
        invalidCounts.set(parsed.key, count)
        if (count === 1) {
          log.warn(`invalid ${parsed.key} message: ${parsed.error}`)
          log.debug(`invalid ${parsed.key} message line`, parsed.raw)
        } else if (count % INVALID_LOG_EVERY === 0) log.warn(`invalid ${parsed.key} messages: ${count} so far`)
      }
      if (parsed.kind === "unknown" && event.dir === "in") log.debug(`unknown message ${parsed.key}`)
      const key = parsed.kind === "message" ? parsed.message.type : parsed.key
      try {
        try {
          const show = () => feed(session, event.dir, parsed, event.at)
          const request = parsed.kind === "message" && parsed.message.type === "control_request" ? parsed.message : null
          const waits =
            event.dir === "in" &&
            request?.request.subtype === "can_use_tool" &&
            live?.questions?.take(request.request_id, request.request, show)
          if (!waits) show()
          if (event.dir === "in" && parsed.kind === "message" && parsed.message.type === "control_cancel_request")
            live?.questions?.cancel(parsed.message.request_id)
        } catch (error) {
          log.error(`cannot apply ${key}`, error)
        }
        if (event.dir === "in" && parsed.kind === "message") {
          live?.controls.onMessage(parsed.message)
          live?.asks.seen(parsed.message)
        }
        if (event.dir === "in" && parsed.kind === "message" && parsed.message.type === "control_response")
          live?.requests.settle(parsed.message.response)
        if (
          live &&
          event.dir === "in" &&
          parsed.kind === "message" &&
          parsed.message.type === "control_request" &&
          parsed.message.request.subtype === "mcp_message"
        )
          live.asks.serve(parsed.message.request_id, parsed.message.request)
        // A form with a secret field is never shown; it is declined here.
        if (
          live &&
          event.dir === "in" &&
          parsed.kind === "message" &&
          parsed.message.type === "control_request" &&
          parsed.message.request.subtype === "elicitation" &&
          parsed.message.request.mode !== "url" &&
          !schemaFields(parsed.message.request.requested_schema)
        )
          source.send(answerElicitation(parsed.message.request_id, { action: "decline" }))
        if (live && event.dir === "in" && parsed.kind !== "message" && parsed.key.startsWith("control_request/")) {
          const subtype = parsed.key.slice("control_request/".length)
          const reply = refusal(
            event.line,
            parsed.kind === "unknown"
              ? `YellowCode does not support ${subtype}`
              : `YellowCode could not read this ${subtype} request`,
          )
          if (reply) {
            log.warn(`answered ${parsed.key} with an error`)
            source.send(reply)
          }
        }
        if (
          live?.asked &&
          event.dir === "in" &&
          parsed.kind === "message" &&
          parsed.message.type === "control_request" &&
          parsed.message.request.subtype === "can_use_tool" &&
          parsed.message.request.tool_name === "Bash"
        )
          live.asked(parsed.message.request_id, parsed.message.request.tool_use_id)
        // A user's settings rule can still ask about our own ask; its tools/call follows and opens it.
        if (
          live &&
          event.dir === "in" &&
          parsed.kind === "message" &&
          parsed.message.type === "control_request" &&
          parsed.message.request.subtype === "can_use_tool" &&
          parsed.message.request.tool_name === OWN_ASK
        )
          source.send(allowTool(parsed.message.request_id, parsed.message.request.input))
      } catch (error) {
        log.error(`cannot handle ${key}`, error)
      }
      // Lines that are already waiting arrive without a macrotask, so a burst would not paint until it ends.
      if (performance.now() - yielded > 8) {
        await new Promise((resolve) => setImmediate(resolve))
        yielded = performance.now()
      }
    }
  } catch (error) {
    log.error("source failed", error)
  }
}

// Spawns claude for the session. Only an exit nobody asked for ends the session.
export function connect(options: {
  cwd: string
  session: SessionStore
  spawn: Spawn
  stored: { thinking: StoredSettings["thinking"]; permissionMode: ModeId }
  provider: LiveProvider
  // The knobs of a conversation claude runs again, sent before anything else.
  carry?: Knobs
  // What claude says it uses, as it says it.
  onKnobs?: (knobs: Partial<Knobs>) => void
  // The mode a restarted session goes on in; the saved one otherwise.
  mode?: ModeId
  // Served as claude's dynamic MCP servers, kept in step from initialize on.
  clientTools: Accessor<readonly ClientTool[]>
  // The shared list's servers, given the same way.
  shared: Accessor<readonly McpLaunch[]>
  ownMcp?: OwnMcp
  // The ids of the installed plugins this claude leaves off; without it they load.
  pluginsOff?: readonly string[]
  // A shared server took the place of one of claude's own.
  replaced?: (name: string, different: boolean | null) => void
  // One of claude's own stays off, and a shared one of its name with it.
  left?: (name: string) => void
  lean?: Lean
}): Connection {
  const { cwd, session, spawn, stored, provider, carry, onKnobs, clientTools, replaced, lean } = options
  const denied = serversOff(cwd)
  if (denied === null) log.warn("claude's own MCP servers cannot be told apart, so all of them are off")
  const ownMcp = denied === null ? { on: false, project: [] } : options.ownMcp
  const off = new Set(ownMcp?.on === false ? [] : denied)
  const shared = () => options.shared().filter((server) => !off.has(server.name))
  for (const name of off) options.left?.(name)
  const { pluginsOff } = options
  const launch = launchOf(stored, options.mode)
  // claude ends on closed input only once its turn and its background tasks are done.
  const busy = () =>
    session.state.status === "running" || Object.values(session.state.tasks).some((task) => task.state === "running")
  const env = hostEnv()
  // The --settings value empties it for claude's settings files; this is the one YellowCode itself was started with.
  if (pluginsOff) delete env.CLAUDE_CODE_PLUGIN_DIRS
  if (lean?.ownMemory === false) Object.assign(env, MEMORY_OFF)
  const source = createClaudeSource(
    cwd,
    busy,
    [
      "claude",
      ...projectArgs(cwd),
      ...claudeArgs(stored, launch, spawn, lean, ownMcp, pluginsOff, [...off]),
      ...chromeArgs(),
    ],
    env,
  )
  const requests = createRequests((line) => source.send(line))
  // A subagent's claude has no meter.
  const compactWindow = lean?.ephemeral ? null : createCompactWindow({ requests, session })
  const controls = createControls({
    requests,
    provider,
    session,
    launch,
    onKnobs(knobs) {
      onKnobs?.(knobs)
      if (knobs.model) compactWindow?.model(knobs.model)
    },
    main: !lean?.ephemeral,
  })
  if (compactWindow) controls.follow(compactWindow)
  const mcp = createMcpControls({ requests, session })
  controls.follow(mcp)
  const extensions = createExtensions({ requests, provider, session, cwd })
  controls.follow(extensions)
  const tasks = createTaskControls({ requests, session })
  const questions = createOwnQuestions((line) => source.send(line), clientTools)
  const asks = createAskServer(
    (line) => source.send(line),
    (toolUseId) => openHeldAsk(session, toolUseId),
    clientTools,
    (params) => questions.mustAsk(params),
  )
  log.info("claude flags", {
    permissionMode: launch.mode,
    thinking: stored.thinking,
    bypass: launch.bypass,
    ...spawn,
    ephemeral: lean?.ephemeral,
    ownMcp: ownMcp?.on,
    pluginsOff: pluginsOff?.length,
  })

  // What claude offers before the first message (system/init only comes with it). The reply also names the account,
  // so only counts are logged.
  const initialized = Promise.withResolvers<unknown>()
  // A claude that stays silent through initialize is closed, and its end says why.
  let silent = false
  let closing = false

  // Nothing of this claude's asks or polls once it is closed or gone; the pump may still apply its last lines.
  let stopModServers: (() => void) | null = null
  const stopWork = () => {
    stopModServers?.()
    tasks.close()
    asks.close()
    questions.close()
    mcp.dispose()
    extensions.dispose()
    compactWindow?.dispose()
  }

  // A `cd` of an earlier call moves claude's shell, which its ask does not say. A claude that keeps no session writes no
  // transcript.
  function tellFolder(requestId: string, toolUseId: string): void {
    const id = session.state.info?.id
    if (!id || lean?.ephemeral) return
    const transcript = join(projectFolder(CLAUDE_PROJECTS, cwd), `${id}.jsonl`)
    void shellFolder(transcript, toolUseId).then((shell) => {
      const folder = otherFolder(shell, cwd)
      if (folder !== null) session.askFolder(requestId, folder)
    })
  }

  function initialize(): void {
    const started = performance.now()
    // With perTaskStopAffordance an interrupt leaves background agents running; x stops one task at a time.
    void requests
      .send((id) => initializeRequest(id, { perTaskStopAffordance: true, ...OWN_ASK_INIT }), INITIALIZE_TIMEOUT_MS)
      .then(
        (reply) => {
          log.info("initialized", {
            commands: commandRows.safeParse(reply).data?.commands.length ?? 0,
            models: modelRows.safeParse(reply).data?.models.length ?? 0,
            ms: Math.round(performance.now() - started),
          })
          initialized.resolve(reply)
        },
        (error: unknown) => {
          log.warn("initialize failed", error instanceof Error ? error.message : error)
          initialized.resolve(null)
          if (!(error instanceof RequestTimeout)) return
          silent = true
          source.close()
        },
      )
  }

  async function run(): Promise<void> {
    initialize()
    void initialized.promise.then((reply) => {
      if (reply) controls.initialized(reply)
      if (reply)
        stopModServers = syncModServers(
          requests,
          mods,
          clientTools,
          shared,
          ownMcp?.on === false || ownMcp?.unsure ? undefined : replaced,
          cwd,
        )
    })
    if (carry) controls.carry(carry)
    tasks.start()
    await pump(source, session, { requests, controls, asks, questions, asked: tellFolder })
    stopWork()
    requests.close("Claude Code exited")
    // A process claude started can keep its stderr open after claude itself has gone.
    const exit = await Promise.race([source.exited, Bun.sleep(EXIT_WAIT_MS).then(() => source.exitNow())])
    if (closing) return
    if (silent)
      endSession(session, {
        text: `Claude Code did not answer in ${INITIALIZE_TIMEOUT_MS / 1000} s`,
        detail: exit.stderr,
      })
    else if (exit.closed) endSession(session)
    else if (exit.code === null && exit.signal === null) {
      log.warn("claude closed its output but still runs")
      source.close()
      endSession(session, { text: "Claude Code stopped responding", detail: exit.stderr })
    } else endSession(session, describeExit("Claude Code", exit))
  }

  return {
    session,
    source,
    requests,
    controls,
    mcp,
    extensions,
    tasks,
    spawn,
    start() {
      void run()
    },
    async close() {
      closing = true
      controls.dispose()
      stopWork()
      source.close()
      await Promise.race([source.ended, Bun.sleep(CLOSE_WAIT_MS)])
    },
  }
}
