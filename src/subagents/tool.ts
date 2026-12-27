import type { SessionStore } from "../session/session.ts"
import { OWN_AGENTS_SERVER } from "../own-tools/names.ts"
import { z } from "zod"
import type { Agent, ClientTool, StartOptions } from "../agent/agent.ts"
import type { Ask, AskReply } from "../agent/ask.ts"
import type { AgentEvent } from "../agent/events.ts"
import type { AgentKindId, AskId } from "../agent/ids.ts"
import type { ModeKind, ModelRow, ModeRow } from "../agent/lists.ts"
import { subagentMessage } from "../peers/envelope.ts"
import {
  childAsks,
  confirmAsk,
  modelAsk,
  type ModelChoice,
  ownAskId,
  ownAskOf,
  pickedOf,
  ranOf,
  type TurnedDown,
} from "./asks.ts"
import {
  type Child,
  type ChildrenOptions,
  type ChildResult,
  createChildren,
  type Launcher,
  modelText,
  nameOf,
  UNDONE,
} from "./children.ts"
import type { Definition } from "./definitions.ts"
import { resolveName, resolveOwnFirst } from "./mentions.ts"
import { rowNamed } from "../models/named.ts"
import { childMode, FREE } from "./mode.ts"
import { nameSubagent } from "./names.ts"
import { invalidInput } from "../own-tools/invalid-input.ts"

// The tools reach the user's own session as client tools of this server; children get none.
const AGENTS_SERVER = OWN_AGENTS_SERVER

export type Provider = { id: AgentKindId; name: string }

export type SubagentDeps = {
  cwd: string
  // For a child whose service gives it its parent's tool calls (StartOptions.relay).
  relay?: StartOptions["relay"]
  skills?: string[]
  // The parent session's shared MCP servers, for a child that keeps the user's own servers.
  mcp?: ChildrenOptions["mcp"]
  plugins?: ChildrenOptions["plugins"]
  // The parent's chat, where the asks open.
  parent: { event(event: AgentEvent): void }
  // The parent session's own provider.
  provider: AgentKindId
  // The added providers.
  providers(): Provider[]
  launcher(provider: AgentKindId): Launcher | null
  // Empty when the provider's modes are not known.
  modes(provider: AgentKindId): Promise<ModeRow[]>
  parentMode(): ModeKind
  // The provider's catalog rows, listed first when the catalog has none.
  models(provider: AgentKindId): Promise<ModelRow[]>
  // False while the provider's models are not listed yet.
  listed(provider: AgentKindId): boolean
  definitions(): Definition[]
  // The @ names in the user's own messages of the session.
  mentioned(): string[]
  limit(): number
  // A message for the parent's model, sent as a prompt. `about`: the chat item of the turn that asked for the work.
  tell(text: string, about?: string): void
  // The chat item of the turn the session is on.
  turn?(): string | undefined
  close(agent: Agent): Promise<void>
  // When a narrower mode of the session counts for the work that runs (ChildrenOptions.held).
  held?: ChildrenOptions["held"]
  // A child started, changed state or closed.
  onChange?(): void
  // A child was made, before it runs. `about` gives the chat item of the turn that last asked for its work.
  started?(child: SessionStore, about: () => string | undefined): void
}

export type ToolResult = { text: string; error: boolean }

const ID = { type: "string", description: "The subagent's id, as run returned it, such as c1; not an agent name." }
const TAKES_ID = "Takes `id`, the subagent's id that `run` returned (such as c1), not the agent's name."

const AGENT_TOOLS = [
  {
    name: "agents",
    description:
      "List the agents `run` can start (name, description, model and provider) and the providers whose models " +
      "`run` can start by name.",
    inputSchema: { type: "object", additionalProperties: false, properties: {} },
  },
  {
    name: "run",
    description:
      "Start a subagent: a session of its own, often another provider's model, that works on `task` while you go " +
      "on. Give `agent` to run one of the agents listed by `agents`, or `model` (a model id or name) to run that " +
      "model with no agent, only your task. A @name in the user's message that names a model or an agent means " +
      "that one; pass the name as `model` or `agent`. A model your own provider has too runs there; put another " +
      "provider's id in front, as in `<provider>/<model>`, only when the user asked for that provider. It works in " +
      "the same folder as you, so split the work so that you and your subagents never edit the same files. Write the task so it stands alone: the subagent has none of your " +
      "context. This returns at once with the subagent's id, or says the user is asked first. The result (its last " +
      "message, the files it edited and how long it took) arrives later as a message; do not wait or poll for it. " +
      "A finished subagent stays open for `send` until you `close` it.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["task"],
      properties: {
        agent: { type: "string", description: "An agent's name from `agents`." },
        model: { type: "string", description: "A model id or name, used when no agent is given." },
        task: { type: "string" },
      },
    },
  },
  {
    name: "send",
    description:
      "Give an open subagent more work; one still running takes it when its current task ends. Its result arrives " +
      "later as a message; do not wait or poll for it. " +
      TAKES_ID,
    inputSchema: {
      type: "object",
      additionalProperties: false,
      required: ["id", "message"],
      properties: { id: ID, message: { type: "string" } },
    },
  },
  {
    name: "stop",
    description:
      "Stop a subagent's current task; it stays open. One still waiting for a free slot does not start. " + TAKES_ID,
    inputSchema: { type: "object", additionalProperties: false, required: ["id"], properties: { id: ID } },
  },
  {
    name: "close",
    description: "Close a subagent you no longer need. A finished subagent stays open until you close it. " + TAKES_ID,
    inputSchema: { type: "object", additionalProperties: false, required: ["id"], properties: { id: ID } },
  },
]

// An agent that loads its tools late, as Claude Code does, knows them by name alone and would look for `@reviewer` among
// its own agent types.
export const SUBAGENTS_NOTE =
  "YellowCode runs subagents on any provider the user has, through the `run` tool of the `yellowcode-agents` MCP server; " +
  "its `agents` tool lists the agents the user made and the models. When the user writes `@` with the name of an agent " +
  "or a model, as in `@reviewer` or `@gpt-6-luna`, or asks for an agent you do not have, they mean one of these: call " +
  "`run`, loading it first if you have to, not your own agent tool. An `@` with a path is a file."

// The tool set is fixed, so an agent that takes tools only at start (Codex) needs no new one for a new agent.
// `asks`: whether a run with this input starts nothing before the user answered a question of ours (createSubagents).
export const agentClientTools = (
  call: (name: string, input: unknown, mustAsk?: boolean) => Promise<ToolResult>,
  asks: (input: unknown) => Promise<boolean>,
): ClientTool[] =>
  AGENT_TOOLS.map((tool) => ({
    server: AGENTS_SERVER,
    name: tool.name,
    description: tool.description,
    inputSchema: tool.inputSchema,
    annotations: { readOnly: tool.name === "agents", destructive: false },
    asks: tool.name === "run" ? asks : undefined,
    run: (input, mustAsk) => call(tool.name, input, mustAsk),
  }))

const RUN = z.object({
  agent: z.string().min(1).optional(),
  model: z.string().min(1).optional(),
  task: z.string().min(1),
})
const SEND = z.object({ id: z.string().min(1), message: z.string().min(1) })

const error = (text: string): ToolResult => ({ text, error: true })
const done = (text: string): ToolResult => ({ text, error: false })

const LATER = "The result arrives later as a message; do not wait or poll for it."

function duration(ms: number): string {
  const seconds = Math.round(ms / 1000)
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`
}

const AGAIN = "Do not give its work to another subagent, or to it again, unless the user asks for that."

// Why it was stopped, and what can come of it now.
function stoppedText(child: Child, { stopped, durationMs, by }: ChildResult): string {
  const asked = by === "user" ? ` ${AGAIN}` : ""
  if (child.state === "stopped") return `Stopped before it started: ${stopped}.${asked}`
  // No time for one whose background work alone was stopped.
  const after = durationMs > 0 ? ` after ${duration(durationMs)}` : ""
  const mode = by || stopped === UNDONE ? "" : " in the new mode"
  return `Stopped${after}: ${stopped}.${asked} It stays open: send goes on with it${mode}, close ends it.`
}

const TOLD_CHARS = 2000
// The subagent has all of it; whole, a pasted log would fill the agent's context too.
function toldOf(message: string): string {
  if (message.length <= TOLD_CHARS) return message
  const start = message.slice(0, TOLD_CHARS).replace(/[\uD800-\uDBFF]$/, "")
  return `${start}…\n(cut here; the subagent got all ${message.length.toLocaleString("en-US")} characters)`
}

const listed = (title: string, lines: string[]) => (lines.length > 0 ? [title, ...lines.map((one) => `- ${one}`)] : [])

function resultText(child: Child, result: ChildResult, down: TurnedDown): string {
  const took = duration(result.durationMs)
  const how =
    child.state === "failed"
      ? `Failed after ${took}: ${result.error}`
      : result.stopped
        ? stoppedText(child, result)
        : `${result.error === null ? "Finished" : `Ended with an error (${result.error})`} after ${took}. It stays open: ` +
          `send gives it more work, close ends it.`
  return [
    result.text || "(no reply)",
    "",
    `Files edited: ${result.files.length > 0 ? result.files.join(", ") : "none"}`,
    ...listed("The user said no when it asked to:", down.user),
    ...listed("YellowCode refused this, as it is read-only:", down.readOnly),
    ...listed("Its background work was stopped:", result.ended ?? []),
    how,
    ...(result.goesOn
      ? ["It goes on with a message the user themselves wrote to it. That answer arrives later; close it only then."]
      : []),
    // Last, as the chat folds a long message and shows its start.
    ...(result.wrote
      ? [
          "",
          `This is about a message the user themselves sent it, from YellowCode's agent panel:\n${toldOf(result.wrote.join("\n\n"))}`,
        ]
      : []),
  ].join("\n")
}

type Target = {
  definition: Definition | null
  provider: Provider
  row: ModelRow
  task: string
  about: string | undefined
  // The id the model was already told.
  id?: string
  mustAsk?: boolean
}
// What a run comes to: a child that starts, with a question first only when its mode is too wide; a question which of the
// models runs; or neither.
type Meant =
  | { kind: "start"; definition: Definition | null; provider: Provider; row: ModelRow; task: string }
  | { kind: "choose"; model: string; choices: ModelChoice[]; task: string }
  | { kind: "none"; problem: string }
const none = (problem: string): Meant => ({ kind: "none", problem })
type Begun = { kind: "started"; child: Child } | { kind: "waiting"; id: string } | { kind: "failed"; problem: string }

function begunText(begun: Begun, provider: Provider): ToolResult {
  if (begun.kind === "failed") return error(`Did not run: ${begun.problem}.`)
  if (begun.kind === "waiting")
    return done(
      `The user is asked first whether it may run on ${provider.name}. If so it runs as ${begun.id}, which send and ` +
        `stop take from then on; if not, that arrives as a message. ${LATER}`,
    )
  const { child } = begun
  const state = child.state === "queued" ? "is queued until a running subagent finishes" : "is running"
  return done(`${child.id}: ${nameOf(child)} on ${provider.name} ${state}. ${LATER}`)
}

// The subagents of one session of the user's: its tools, the asks they open in its chat, and its children.
export function createSubagents(deps: SubagentDeps) {
  const asks = childAsks(deps.parent, () => FREE.has(deps.parentMode()), deps.cwd)
  const waiting = new Map<string, (reply: AskReply | null) => void>()
  let closed = false

  // The turn each child's work was last asked for in.
  const asked = new Map<string, string | undefined>()

  const tell = (id: string, name: string, provider: string, text: string, about = asked.get(id)) => {
    const shown = provider ? (deps.launcher(provider)?.name ?? provider) : ""
    if (!closed) deps.tell(subagentMessage({ id, name, provider: shown, text }), about)
  }

  function ask(make: (id: string) => Ask): Promise<AskReply | null> {
    const id = crypto.randomUUID()
    deps.parent.event({ type: "ask.open", ask: make(id), at: Date.now() })
    return new Promise((resolve) => waiting.set(id, resolve))
  }

  const children = createChildren({
    limit: () => deps.limit(),
    parentMode: () => deps.parentMode(),
    confirm: (text, task) => ask((id) => confirmAsk(id, text, task)).then((reply) => reply !== null && ranOf(reply)),
    onResult: (child, result) =>
      tell(child.id, nameOf(child), child.provider, resultText(child, result, asks.turnedDown(child.id))),
    held: deps.held,
    onChange: (child) => {
      nameSubagent(child.id, nameOf(child))
      if (child.state === "failed" || child.state === "stopped" || child.state === "closed") asks.end(child.id)
      deps.onChange?.()
    },
    halted: (child) => asks.end(child.id),
    take: (child, event, launcher) =>
      asks.take(
        {
          id: child.id,
          name: nameOf(child),
          provider: launcher.name,
          readOnly: child.permissions === "read-only",
          agent: { answer: (id, reply) => child.agent?.answer(id, reply) ?? Promise.resolve() },
        },
        event,
      ) && !launcher.keepsAsks,
    close: (agent) => deps.close(agent),
    relay: deps.relay,
    skills: deps.skills,
    mcp: deps.mcp,
    plugins: deps.plugins,
  })

  async function begin({ definition, provider, row, task, about, id, mustAsk }: Target): Promise<Begun> {
    const launcher = deps.launcher(provider.id)
    if (!launcher) return { kind: "failed", problem: `${provider.name} can't run a subagent` }
    const modes = await deps.modes(provider.id)
    if (closed) return { kind: "failed", problem: "the session closed" }
    if (modes.length === 0)
      return { kind: "failed", problem: `${provider.name} did not say which modes it has, so none can be picked` }
    const name = definition?.name ?? modelText(row.ref)
    return new Promise((resolve) => {
      let deferred = false
      void children
        .spawn({
          launcher,
          definition,
          model: row.ref,
          task,
          prompt: task,
          cwd: deps.cwd,
          modes,
          id,
          mustAsk,
          asking: (reserved) => {
            deferred = true
            resolve({ kind: "waiting", id: reserved })
          },
        })
        .then((spawned) => {
          if (spawned.ok) {
            const { id: childId, store } = spawned.child
            asked.set(childId, about)
            deps.started?.(store, () => asked.get(childId))
          }
          if (!deferred)
            resolve(
              spawned.ok ? { kind: "started", child: spawned.child } : { kind: "failed", problem: spawned.problem },
            )
          else if (!spawned.ok) tell("", name, provider.id, `Did not run: ${spawned.problem}.`, about)
        })
    })
  }

  async function allChoices(): Promise<ModelChoice[]> {
    const providers = deps.providers()
    const lists = await Promise.all(providers.map((provider) => deps.models(provider.id)))
    return providers.flatMap((provider, index) => (lists[index] ?? []).map((row) => ({ provider, row })))
  }

  async function meantBy(input: unknown): Promise<Meant> {
    const parsed = RUN.safeParse(input)
    if (!parsed.success) return none(invalidInput(parsed.error))
    const { agent, model, task } = parsed.data
    if (agent !== undefined) {
      const named = () => deps.definitions().find((one) => one.name === agent)
      const first = named()
      if (!first) return none(`There is no agent named ${agent}; agents lists them.`)
      // An agent on a provider whose models are still listed is known once they are.
      if (!first.active && first.provider !== null && !deps.listed(first.provider)) await deps.models(first.provider)
      const definition = named() ?? first
      if (definition.problem !== null)
        return none(
          `The file of the agent ${agent} can't be used: ${definition.problem}. The user can fix it from /agents.`,
        )
      const provider = deps.providers().find((one) => one.id === definition.provider)
      if (!provider && definition.provider !== null) {
        const known = deps.launcher(definition.provider)
        return none(
          known
            ? `${agent} runs on ${known.name}, which the user has not added; /providers adds it.`
            : `${agent}'s file names the provider ${definition.provider}, which YellowCode does not know.`,
        )
      }
      if (!provider || definition.model === null)
        return none(`${agent} has no model on an added provider yet; the user assigns one.`)
      if (!definition.active)
        return none(
          `${provider.name} lists no model ${definition.model}, which ${agent}'s file names; the user assigns one in /agents.`,
        )
      const row = rowNamed(await deps.models(provider.id), definition.model)
      if (!row) return none(`${provider.name} no longer lists ${definition.model}.`)
      return { kind: "start", definition, provider, row, task }
    }
    if (model === undefined) return none("Give agent or model.")
    const all = await allChoices()
    const found = resolveName(model, all)
    if (found.length === 0) return none(`No added provider lists a model named ${model}.`)
    // A model the user's own message named alone runs without asking.
    const mentioned = new Set(
      deps.mentioned().flatMap((name) => {
        const rows = resolveName(name, all)
        const meant = rows.length === 1 ? rows : resolveOwnFirst(name, all, deps.provider)
        return meant.length === 1 ? meant : []
      }),
    )
    const named = found.filter((choice) => mentioned.has(choice))
    if (named.length === 1 && named[0]) return { kind: "start", definition: null, ...named[0], task }
    return { kind: "choose", model, choices: resolveOwnFirst(model, all, deps.provider), task }
  }

  // Whether a run with this input starts nothing before a question of ours. A child that starts is asked about only when
  // its mode is too wide.
  async function asksFirst(input: unknown): Promise<boolean> {
    const meant = await meantBy(input)
    if (meant.kind !== "start") return true
    const launcher = deps.launcher(meant.provider.id)
    if (!launcher) return true
    const modes = await deps.modes(meant.provider.id)
    const permissions = meant.definition?.permissions ?? "inherit"
    return childMode(deps.parentMode(), permissions, modes, launcher.asking).fit !== "ok"
  }

  // `mustAsk`: the agent left its own ask out for ours, so what no question of ours comes for does not start.
  async function run(input: unknown, mustAsk: boolean): Promise<ToolResult> {
    // Read now: the user may be asked first, and answer in a later turn.
    const about = deps.turn?.()
    const meant = await meantBy(input)
    if (meant.kind === "none") return error(meant.problem)
    if (meant.kind === "start") return begunText(await begin({ ...meant, about, mustAsk }), meant.provider)
    const { model, choices, task } = meant
    // The user's pick both confirms the run and chooses among same-named models.
    const id = children.reserve()
    void ask((askId) => modelAsk(askId, model, task, choices)).then(async (reply) => {
      const index = reply === null ? null : pickedOf(reply)
      const choice = index === null ? undefined : choices[index]
      if (!choice) {
        const providers = new Set(choices.map((one) => one.provider.id))
        const [only = ""] = providers.size === 1 ? providers : []
        return tell("", model, only, "Did not run: the user chose not to run it.", about)
      }
      const begun = await begin({ definition: null, provider: choice.provider, row: choice.row, task, about, id })
      if (begun.kind === "failed") tell("", model, choice.provider.id, `Did not run: ${begun.problem}.`, about)
    })
    return done(
      `The user is asked which ${model} runs, if any. If one does it is ${id}, which send and stop take from then on. ${LATER}`,
    )
  }

  function agentsText(): string {
    const providers = deps.providers()
    // The list does not wait for a provider whose models are still being listed.
    const loading = providers.filter((provider) => !deps.listed(provider.id))
    for (const provider of loading) void deps.models(provider.id)
    const definitions = deps.definitions()
    const providerName = (id: string | null) => providers.find((one) => one.id === id)?.name ?? id
    const active = definitions.filter((one) => one.active)
    const waits = (one: Definition) => one.model !== null && loading.some((provider) => provider.id === one.provider)
    const pending = definitions.filter((one) => !one.active && waits(one))
    const broken = definitions.filter((one) => one.problem !== null)
    const inactive = definitions
      .filter((one) => !one.active && !waits(one) && one.problem === null)
      .map((one) => one.name)
    return [
      "Agents:",
      ...(active.length > 0
        ? active.map((one) => `- ${one.name}: ${one.description} · ${one.model} · ${providerName(one.provider)}`)
        : pending.length > 0
          ? []
          : ["none"]),
      ...pending.map(
        (one) =>
          `- ${one.name}: ${one.description} · ${one.model} · ${providerName(one.provider)} · assigned (model list still loading)`,
      ),
      ...(inactive.length > 0 ? ["", `Without a model until the user assigns one: ${inactive.join(", ")}`] : []),
      ...listed(
        "Agents whose file has an error, so they can't run:",
        broken.map((one) => `${one.name}: ${one.problem}`),
      ),
      "",
      `Providers whose models run takes by name: ${providers.map((one) => `${one.name} (${one.id})`).join(", ")}`,
      ...(loading.length > 0
        ? ["", `Still listing the models of ${loading.map((one) => one.name).join(", ")}; run waits for the list.`]
        : []),
    ].join("\n")
  }

  async function call(name: string, input: unknown, mustAsk = false): Promise<ToolResult> {
    if (closed) return error("This session is closing.")
    if (name === "agents") return done(agentsText())
    if (name === "run") return run(input, mustAsk)
    const parsed = SEND.partial({ message: true }).safeParse(input)
    if (!parsed.success)
      return error(`${name} takes id, the subagent's id from run, such as c1${name === "send" ? ", and message" : ""}.`)
    const { id, message } = parsed.data
    if (!children.get(id)) return error(`There is no subagent ${id}; give the id run returned, such as c1.`)
    if (name === "send") {
      if (message === undefined) return error("Give the message.")
      const sent = send(id, message)
      return sent.ok ? done(`Sent to ${id}. ${LATER}`) : error(sent.problem)
    }
    if (name === "stop") {
      const stopped = await children.stop(id)
      return stopped.ok ? done(`Stopped ${id}.`) : error(stopped.problem)
    }
    if (name === "close") {
      const child = children.get(id)
      const unanswered = children.unanswered(id)
      if (child && unanswered.length > 0) {
        const text = `${nameOf(child)} was closed before it answered your message:\n${unanswered.join("\n\n")}`
        deps.parent.event({ type: "notice", level: "warning", text, at: Date.now() })
      }
      await children.close(id)
      return done(`Closed ${id}.`)
    }
    return error(`Unknown tool ${name}.`)
  }

  // More work for an open child; its result then belongs to this turn.
  function send(id: string, message: string, by?: "user") {
    const sent = children.send(id, message, by)
    if (sent.ok) asked.set(id, deps.turn?.())
    return sent
  }

  // The user rewound the chat past `undone`: the subagents whose work those turns asked for stop. Their names.
  async function rewound(undone: ReadonlySet<string>): Promise<string[]> {
    const theirs = children.list().filter((child) => undone.has(asked.get(child.id) ?? ""))
    const stopped = await Promise.all(
      theirs.map((child) => children.undo(child.id).then((ran) => (ran ? nameOf(child) : null))),
    )
    return stopped.filter((name) => name !== null)
  }

  // True when the ask was a subagent's or one of ours about a subagent.
  function answer(requestId: AskId, reply: AskReply): boolean {
    const own = ownAskOf(requestId)
    if (own === null) return asks.answer(requestId, reply)
    const yes = ranOf(reply)
    deps.parent.event({
      type: "ask.close",
      id: requestId,
      outcome: yes ? { status: "allowed" } : { status: "denied", said: "", why: "declined", note: "" },
      at: Date.now(),
    })
    waiting.get(own)?.(reply)
    waiting.delete(own)
    return true
  }

  // The session is replaced, cleared or quit: its subagents and our asks about them go with it.
  function closeAll(): Promise<void> {
    closed = true
    for (const [id, resolve] of waiting) {
      deps.parent.event({ type: "ask.close", id: ownAskId(id), outcome: { status: "cancelled" }, at: Date.now() })
      resolve(null)
    }
    waiting.clear()
    return children.closeAll()
  }

  return {
    call,
    asksFirst,
    answer,
    closeAll,
    rewound,
    modeChanged: children.modeChanged,
    limitChanged: children.limitChanged,
    list: children.list,
    // The user's own, from the agent panel.
    send: (id: string, message: string) => send(id, message, "user"),
    stop: (id: string) => children.stop(id, "user"),
    close: children.close,
  }
}

export type Subagents = ReturnType<typeof createSubagents>
