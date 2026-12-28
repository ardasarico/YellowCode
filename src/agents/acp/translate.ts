// An ACP session's updates as YellowCode's events. A turn is one prompt: it opens as the prompt goes out and ends with
// its reply; an agent can also start one by itself. ACP says where neither a text nor a call left open ends, so the
// next part or the turn's end closes them. The main agent and each of its subagents have a lane of their own: their
// updates come mixed, and a subagent's go under the call that started it.
import type { Prompt } from "../../agent/agent.ts"
import type { AgentEvent, TaskReport, EventDraft } from "../../agent/events.ts"
import type { TaskId, ToolId } from "../../agent/ids.ts"
import type { Todo } from "../../agent/tools.ts"
import { changeAfter, changeAhead } from "./edits.ts"
import type { Told, Profile } from "./profile.ts"
import {
  absolute,
  called,
  type Call,
  changesOf,
  endOf,
  type Facts,
  factsOf,
  type FileDiff,
  givenTo,
  merged,
  type Named,
  namedBy,
  newCall,
  started,
  textOf,
  wasStopped,
} from "./tools.ts"
import {
  type PromptEnd,
  replyUsage,
  type SessionUpdate,
  stringAt,
  type ToolContent,
  type ToolUpdate,
  type Update,
} from "./wire.ts"
import { shellFolder } from "./shell-folder.ts"
import { OWN_SERVERS } from "../../own-tools/names.ts"
import { commandRow } from "../../agent/lists.ts"

type Tool = {
  call: Call
  facts: Facts
  ended: boolean
  created: Set<string>
  allowed: FileDiff[]
  // How many of those it was told to have written.
  wrote: number
  // What the row was last told, so an update that adds nothing to it is left out.
  told: string
  output: string
  refused: boolean
}

// Grok's ids have a line break in them.
export const toolId = (id: string): ToolId => id.replace(/\s+/g, "-")

const STATES: Record<string, Todo["state"]> = { in_progress: "running", completed: "done" }
const ENDS: Record<string, "done" | "error"> = { completed: "done", failed: "error" }

const STOPS: Record<string, string> = {
  max_tokens: "stopped: the answer reached the model's length limit",
  max_turn_requests: "stopped: the turn reached its limit of model requests",
  refusal: "refused to continue with this message",
  // As fx has it.
  refused: "refused to continue with this message",
}

// Every line of the agent gives at least one event.
function stamp(events: EventDraft[], at: number): AgentEvent[] {
  const stamped: AgentEvent[] = []
  for (const event of events.length > 0 ? events : [{ type: "seen" as const }]) stamped.push({ ...event, at })
  return stamped
}

const newFiles = (content: ToolContent[], cwd: string) =>
  content.flatMap((part) => (part.type === "diff" && part.oldText === null ? [absolute(part.path, cwd)] : []))
const DECLINED = { status: "denied" as const, said: "", why: "declined" as const, note: "" }

// `subagent`: the id of the one that asks, null for the main agent.
// `stands`: the folder the shell stands in; null when that is not sure.
export type Asked = {
  call: Call
  facts: Facts
  subagent: TaskId | null
  stands: string | null
  events: AgentEvent[]
}

export type Translator = ReturnType<typeof createTranslator>

const shown = (prompt: Pick<Prompt, "id" | "text" | "images">, history = false): EventDraft => ({
  type: "user",
  prompt: prompt.id,
  text: prompt.text,
  images: prompt.images.map((image, index) => ({
    name: `Image ${index + 1}`,
    mediaType: image.mediaType,
    data: image.base64,
    path: null,
  })),
  to: null,
  history,
  cutPoint: true,
})

// What one agent writes and does, in order. `live`: it runs now, and is not read back. `fresh`: its shell is a new one.
function createLane(
  profile: Profile,
  cwd: string,
  named: (call: Call) => Named,
  parent: ToolId | null,
  name: string,
  live: boolean,
  fresh = true,
) {
  let part: { id: string; type: "text" | "thinking"; message: string | undefined } | null = null
  let parts = 0
  let used = 0
  const tools = new Map<ToolId, Tool>()
  // Calls that ended with their turn; one can still be told of after it was stopped.
  const past = new Set<ToolId>()
  const shell = shellFolder(fresh ? cwd : null)

  function closePart(): EventDraft[] {
    if (part === null) return []
    const { id, type } = part
    part = null
    return [{ type: type === "text" ? "text.end" : "thinking.end", part: id, text: null }]
  }

  function chunk(type: "text" | "thinking", text: string, message: string | undefined): EventDraft[] {
    if (text === "") return []
    const same =
      part?.type === type && (message === undefined || part.message === undefined || part.message === message)
    if (part && same) return [{ type: type === "text" ? "text.delta" : "thinking.delta", part: part.id, text }]
    const closed = closePart()
    part = { id: `${profile.id}-${name}-${++parts}`, type, message }
    const { id } = part
    return [
      ...closed,
      ...(parent === null ? [{ type: "reply" as const }] : []),
      type === "text"
        ? { type: "text.start", part: id, parent, text, local: false, quiet: false }
        : { type: "thinking.start", part: id, parent, text, live: true },
    ]
  }

  function tell(tool: Tool): EventDraft[] {
    const event = called(tool.facts, tool.call)
    const told = JSON.stringify(event)
    if (told === tool.told) return []
    tool.told = told
    return [event]
  }

  const learn = (tool: Tool, call: Call) => Object.assign(tool, { call, facts: factsOf(call, cwd, named(call)) })

  // `tool_call` twice for one call is an update too, and an ask can name a call ahead of its own update. `launched`:
  // the call only started something that goes on by itself.
  function toolUpdate(update: ToolUpdate, launched: (id: ToolId) => EventDraft[] | null): EventDraft[] {
    const id = toolId(update.toolCallId)
    let tool = tools.get(id)
    const events: EventDraft[] = []
    if (tool?.ended || past.has(id)) return []
    if (tool) learn(tool, merged(tool.call, update))
    else {
      const call = newCall(update, id)
      const said = profile.edit?.(call, cwd)
      if (said) call.change = changeAhead(said, live)
      const facts = factsOf(call, cwd, named(call))
      tool = {
        call,
        facts,
        ended: false,
        created: new Set(),
        allowed: [],
        wrote: 0,
        told: "",
        output: "",
        refused: false,
      }
      tools.set(id, tool)
      used += 1
      events.push(...closePart(), started(facts, id, parent))
    }
    if (tool.facts.command !== null)
      shell.saw(id, tool.facts.command, stringAt(update.rawOutput, "current_dir") || null)
    for (const path of newFiles(tool.call.content, cwd)) tool.created.add(path)
    const status = wasStopped(tool.call) ? "stopped" : ENDS[update.status ?? ""]
    // Told again, a subagent's row would start over.
    if (!status || tool.facts.agent === null) events.push(...tell(tool))
    if (status) {
      const runs = status === "done" ? launched(id) : null
      return [...events, ...(runs ?? []), ...endTool(tool, status, runs !== null)]
    }
    return [...events, ...outputOf(tool, update)]
  }

  // What a command wrote so far. An update that also names the command comes before it runs, with what it is for.
  function outputOf(tool: Tool, update: ToolUpdate): EventDraft[] {
    if (tool.facts.kind !== "shell" || update.rawInput !== undefined) return []
    const text = textOf({ content: update.content ?? [], output: update.rawOutput })
    if (text === "" || (text === tool.output && !profile.outputAdds)) return []
    tool.output = profile.outputAdds ? tool.output + text : text
    return [{ type: "tool.output", id: tool.call.id, text: tool.output }]
  }

  function endTool(tool: Tool, status: "done" | "error" | "stopped", background = false): EventDraft[] {
    tool.ended = true
    shell.ended(tool.call.id, status === "done")
    const { change } = tool.call
    const said = live && status === "done" && change ? profile.edit?.(tool.call, cwd) : null
    if (change && said) tool.call.change = changeAfter(said, change)
    const text = textOf(tool.call)
    const outcome = tool.refused ? DECLINED : null
    const end = endOf(tool.call, tool.facts, status, cwd, tool, outcome, profile.shown?.(text, tool.call) ?? text)
    // What the agent tells its model of the start is not the outcome.
    return [background ? { ...end, background, result: "", exitCode: null } : end]
  }

  return {
    parent,
    toolsUsed: () => used,
    closePart,
    writes: () => part !== null,
    chunk,
    tool: toolUpdate,
    // The open call, with what an ask about it tells more.
    asked(id: ToolId, more: Partial<Call>): { tool: Tool; events: EventDraft[] } | null {
      const tool = tools.get(id)
      if (!tool) return null
      learn(tool, { ...tool.call, ...more })
      return { tool, events: tell(tool) }
    },
    refused(id: ToolId): boolean {
      const tool = tools.get(id)
      if (tool) tool.refused = true
      return tool !== undefined
    },
    allowed(id: ToolId, files: readonly FileDiff[]): void {
      tools.get(id)?.allowed.push(...files)
    },
    // What the call was allowed so far, once it goes on after it.
    wrote(id: ToolId): EventDraft[] {
      const tool = tools.get(id)
      const files = tool?.allowed.slice(tool.wrote) ?? []
      if (!tool || files.length === 0) return []
      tool.wrote = tool.allowed.length
      return [{ type: "tool.wrote", id, files: changesOf(files, tool.created) }]
    },
    find: (id: ToolId) => tools.get(id),
    shell,
    open: () => [...tools.values()].filter((tool) => !tool.ended),
    // The call is over as far as the turn goes: what it started runs on.
    launch(id: ToolId): EventDraft[] {
      const tool = tools.get(id)
      return tool && !tool.ended ? endTool(tool, "done", true) : []
    },
    // Closes what is open.
    settle(): EventDraft[] {
      const open = [...tools.values()].filter((tool) => !tool.ended)
      const events = [...closePart(), ...open.flatMap((tool) => endTool(tool, "stopped"))]
      for (const id of tools.keys()) past.add(id)
      tools.clear()
      return events
    },
  }
}

type Lane = ReturnType<typeof createLane>
type Subagent = { id: TaskId; lane: Lane; call: ToolId; startedAt: number; background: boolean }

// `servers`: names a call's title may start with, for a session read back, where nothing else tells. `live`: the session
// runs, and is not read back.
export function createTranslator(
  profile: Profile,
  cwd: string,
  servers: readonly string[] = OWN_SERVERS,
  live = false,
) {
  // The servers' tools behind the calls, as far as the agent told of them apart.
  const tools = new Map<ToolId, { server: string; tool: string }>()
  const named = (call: Call) => namedBy(profile, servers, call, tools.get(call.id))
  // `own`: the agent started it, for no prompt of ours.
  let turn: { startedAt: number; own: boolean } | null = null
  let counted = { input: 0, output: 0, total: 0 }
  const main = createLane(profile, cwd, named, null, "main", live)
  // The subagents that run, by the agent's id for them.
  const subagents = new Map<string, Subagent>()
  // Ones the agent told of before it named the call that started them.
  const nameless = new Map<string, Extract<Told, { type: "subagent.started" }>>()
  const shells = new Map<string, ToolId>()
  // Every subagent there was, by the agent's id for it.
  const seen = new Set<string>()
  // The background tasks that ended since the last turn opened.
  let endedTasks: TaskId[] = []

  const context = { used: 0, window: 0 }
  function size(event: Extract<EventDraft, { type: "context.used" | "context.window" }>): EventDraft {
    if (event.type === "context.used") context.used = event.tokens
    else context.window = event.tokens
    return event
  }

  const laneOf = (id: ToolId): Lane | null =>
    [main, ...[...subagents.values()].map(({ lane }) => lane)].find((lane) => lane.find(id)) ?? null

  // A subagent's call that ends while the subagent runs only started it: it goes on in the background.
  function launched(id: ToolId): EventDraft[] | null {
    const one = [...subagents.values()].find(({ call }) => call === id)
    if (!one) return null
    if (one.background) return []
    one.background = true
    return [{ type: "task.update", id: one.id, error: null, background: true }]
  }

  // The open call for the task that has no subagent yet.
  function unnamed(task: string): ToolId | null {
    const taken = new Set([...subagents.values()].map(({ call }) => call))
    const calls = [main, ...[...subagents.values()].map(({ lane }) => lane)].flatMap((lane) => lane.open())
    return calls.find(({ call, facts }) => facts.agent?.task === task && !taken.has(call.id))?.call.id ?? null
  }

  function startSubagent(one: Extract<Told, { type: "subagent.started" }>, call: ToolId, at: number): EventDraft[] {
    nameless.delete(one.agent)
    if (subagents.has(one.agent)) return []
    const from = laneOf(call)
    const facts = from?.find(call)?.facts
    if (!facts?.agent) return []
    const id = toolId(one.agent)
    // One that goes on has the shell it had.
    const lane = createLane(profile, cwd, named, call, id, live, !seen.has(one.agent))
    seen.add(one.agent)
    const background = one.background ?? false
    subagents.set(one.agent, { id, lane, call, startedAt: at, background })
    const above = [...subagents.values()].find((other) => other.lane === from)
    const model = one.model ?? facts.agent.model
    return [
      {
        type: "task.start",
        id,
        kind: "agent",
        taskType: "agent",
        call,
        parent: above?.id ?? null,
        depth: null,
        background,
        resumed: false,
        description: facts.agent.task || facts.agent.name,
        prompt: facts.agent.prompt,
        workflow: "",
        agentType: one.kind ?? facts.agent.type,
      },
      ...(model ? [{ type: "subagent.model" as const, call, model }] : []),
    ]
  }

  function endSubagent(agent: string, state: "completed" | "failed" | "stopped", at: number, said = ""): EventDraft[] {
    nameless.delete(agent)
    const one = subagents.get(agent)
    if (!one) return []
    // One that ran inside it has nobody to report to.
    const inside = [...subagents].filter(([, { call }]) => one.lane.find(call))
    const under = inside.flatMap(([id]) => endSubagent(id, "stopped", at))
    subagents.delete(agent)
    if (one.background) endedTasks.push(one.id)
    const usage = { toolUses: one.lane.toolsUsed(), durationMs: Math.max(0, at - one.startedAt), tokens: null }
    const report: TaskReport = { summary: said, outputFile: null, usage, stoppedByUser: false, exitCode: null }
    return [...under, ...one.lane.settle(), { type: "task.end", id: one.id, state, report, call: one.call }]
  }

  // The subagents a turn waits for end with it.
  function settle(at: number, all = false): EventDraft[] {
    const bound = [...subagents].filter(([, { background }]) => all || !background)
    return [...bound.flatMap(([id]) => endSubagent(id, "stopped", at)), ...main.settle()]
  }

  function progress(one: Subagent, id: ToolId, at: number): EventDraft[] {
    const facts = one.lane.find(id)?.facts
    if (!facts) return []
    return [
      {
        type: "task.progress",
        id: one.id,
        activity: [facts.title, facts.summary].filter(Boolean).join(" "),
        lastTool: facts.name,
        toolUses: one.lane.toolsUsed(),
        durationMs: Math.max(0, at - one.startedAt),
        tokens: null,
      },
    ]
  }

  function write(update: Update, lane: Lane): EventDraft[] {
    if (update.sessionUpdate === "tool_call" || update.sessionUpdate === "tool_call_update")
      return lane.tool(update, launched)
    if (update.sessionUpdate === "agent_thought_chunk")
      return lane.chunk("thinking", update.content.text ?? "", update.messageId)
    if (update.sessionUpdate !== "agent_message_chunk" || update.content.type !== "text") return []
    const { text = "" } = update.content
    return profile.isAside(text) ? [] : lane.chunk("text", text, update.messageId)
  }

  // What is the session's, not one agent's. The mode and the options are the agent's to keep.
  function session(update: Update): EventDraft[] {
    if (update.sessionUpdate === "plan") {
      const items = (update.entries ?? []).map(({ content, status }, index) => ({
        id: String(index),
        text: content,
        state: STATES[status ?? ""] ?? ("pending" as const),
      }))
      return [{ type: "todos", items }]
    }
    if (update.sessionUpdate === "session_info_update")
      return update.title ? [{ type: "title", title: update.title }] : []
    if (update.sessionUpdate === "usage_update") {
      // A subagent's own count comes without its name.
      if (subagents.size > 0) return []
      return [
        size({ type: "context.used", tokens: update.used }),
        ...(update.size ? [size({ type: "context.window", tokens: update.size })] : []),
      ]
    }
    if (update.sessionUpdate === "available_commands_update") {
      const commands = (update.availableCommands ?? []).map(({ name, description, input }) =>
        commandRow(name, description ?? "", { argumentHint: input?.hint ?? "", builtin: profile.commands.has(name) }),
      )
      return [{ type: "lists", lists: { commands } }]
    }
    return place(write(update, main))
  }

  // Messages taken into the turn wait for the text that streams, which they would cut in two.
  let steers: EventDraft[] = []
  function place(events: EventDraft[]): EventDraft[] {
    const at = events.findIndex((event) => event.type === "text.end" || event.type === "thinking.end")
    if (steers.length === 0 || (at < 0 && main.writes())) return events
    const held = steers
    steers = []
    return [...events.slice(0, at + 1), ...held, ...events.slice(at + 1)]
  }

  function endTurn(
    at: number,
    end: Pick<PromptEnd, "usage">,
    interrupted: boolean,
    error: string | null,
  ): AgentEvent[] {
    const from = turn?.startedAt ?? at
    turn = null
    const { inputTokens: input = 0, outputTokens: output = 0, totalTokens: total = input + output } = end.usage ?? {}
    const before = profile.countsAdd ? counted : { input: 0, output: 0, total: 0 }
    if (end.usage) counted = { input, output, total }
    const less = (now: number, then: number) => (end.usage ? Math.max(0, now - then) : 0)
    return stamp(
      [
        ...place(settle(at)),
        {
          type: "turn.end",
          error,
          interrupted,
          local: false,
          durationMs: Math.max(0, at - from),
          inputTokens: less(input, before.input),
          outputTokens: less(output, before.output),
          tokens: less(total, before.total),
          sessionCostUsd: null,
          prompts: [],
        },
      ],
      at,
    )
  }

  function open(own: boolean, prompts: string[], at: number): EventDraft[] {
    const events = settle(at)
    turn = { startedAt: at, own }
    const ended = endedTasks
    endedTasks = []
    return [...events, { type: "turn.open", prompts, endedTasks: ended }]
  }

  function told(one: Told, at: number): EventDraft[] {
    switch (one.type) {
      case "turn.started":
        return turn === null ? [...open(true, [], at), { type: "turn.step", prompts: [] }] : []
      case "turn.ended": {
        if (!turn?.own) return []
        const end = endTurn(at, one.end, one.end.stopReason === "cancelled", null)
        return end
      }
      case "subagent.started": {
        const call = one.call === undefined ? unnamed(one.task ?? "") : toolId(one.call)
        if (call !== null) return startSubagent(one, call, at)
        nameless.set(one.agent, one)
        return []
      }
      case "subagent.named": {
        const known = nameless.get(one.agent)
        return known ? startSubagent(known, toolId(one.call), at) : []
      }
      case "subagent.ended":
        return endSubagent(one.agent, one.state, at, one.said)
      case "call.named":
        tools.set(toolId(one.call), one.mcp)
        return []
      case "reply.ended":
        return place(main.closePart())
      case "shell.started": {
        const call = toolId(one.call)
        const facts = laneOf(call)?.find(call)?.facts
        shells.set(one.shell, call)
        return [
          {
            type: "task.start",
            id: `shell-${toolId(one.shell)}`,
            kind: "shell",
            taskType: "shell",
            call,
            parent: null,
            depth: null,
            background: true,
            resumed: false,
            description: facts?.detail ?? one.command,
            prompt: "",
            workflow: "",
            agentType: "",
          },
          ...(laneOf(call)?.launch(call) ?? []),
        ]
      }
      case "shell.ended": {
        const call = shells.get(one.shell)
        if (call === undefined) return []
        shells.delete(one.shell)
        const id = `shell-${toolId(one.shell)}`
        endedTasks.push(id)
        const { exitCode, outputFile, output, killed } = one
        const report = { summary: "", outputFile, usage: null, stoppedByUser: killed, exitCode }
        const text = Bun.stripANSI(output)
        return [
          { type: "task.output", id, text, bytes: Buffer.byteLength(text), truncated: false },
          { type: "task.end", id, state: killed ? "stopped" : exitCode === 0 ? "completed" : "failed", report, call },
        ]
      }
      case "event":
        return [one.event.type === "context.used" || one.event.type === "context.window" ? size(one.event) : one.event]
    }
    return []
  }

  return {
    // How full the context is, as last told.
    context: () => ({ ...context }),
    running: () => turn !== null,
    // The turn that runs is one the agent started by itself.
    ownTurn: () => turn?.own === true,
    // The prompt goes out. `late`: it waited behind a turn.
    open(prompt: Prompt, late: boolean, at: number): AgentEvent[] {
      const taken: EventDraft[] = late ? [{ type: "user.taken", prompts: [prompt.id] }] : []
      return stamp([...open(false, [prompt.id], at), shown(prompt), ...taken], at)
    },
    // A turn read back: its prompt, null for one the agent started by itself. `timed`: the agent told when it was.
    past(prompt: Pick<Prompt, "id" | "text" | "images"> | null, at: number): AgentEvent[] {
      return stamp([...open(false, [], at), ...(prompt ? [shown(prompt, true)] : [])], at)
    },
    // One whose times are not known gets no row that tells them.
    pastEnd(at: number, timed: boolean): AgentEvent[] {
      if (turn === null) return []
      const events = endTurn(at, {}, false, null)
      for (const event of events) if (event.type === "turn.end") event.local = !timed
      return events
    },
    // The prompt went into the running turn.
    steered(prompt: Prompt, at: number): AgentEvent[] {
      const { id } = prompt
      const prompts = [id]
      steers.push(shown(prompt), { type: "user.taken", prompts }, { type: "turn.step", prompts })
      return stamp(place([]), at)
    },
    update({ session: from, update, meta }: SessionUpdate, own: string, at: number): AgentEvent[] {
      const agent = profile.subagentOf(meta, from, own)
      if (update === null) return stamp([], at)
      if (agent === null) return stamp(session(update), at)
      // One with no call known, such as the agent's own helpers, has no place in the chat.
      const one = subagents.get(agent)
      if (!one) return stamp([], at)
      const events = write(update, one.lane)
      if (update.sessionUpdate !== "tool_call" && update.sessionUpdate !== "tool_call_update") return stamp(events, at)
      const more = events.length > 0 ? progress(one, toolId(update.toolCallId), at) : []
      return stamp([...events, ...more], at)
    },
    told: (all: Told[], at: number): AgentEvent[] =>
      stamp(
        all.flatMap((one) => told(one, at)),
        at,
      ),
    // The prompt's reply. A no can end the turn as a stop does, but nobody stopped it.
    end(end: PromptEnd, at: number): AgentEvent[] {
      const reason = end.stopReason ?? "end_turn"
      const refused = stringAt(end, "_meta", "cancellationCategory") === "PermissionRejected"
      const stop = STOPS[reason]
      return endTurn(
        at,
        { usage: end.usage ?? replyUsage(end) },
        reason === "cancelled" && !refused,
        stop ? `${profile.shortName} ${stop}` : null,
      )
    },
    // The prompt failed, or (`gone`) the agent went away under it.
    fail(error: string, at: number, gone = false): AgentEvent[] {
      const left = gone ? settle(at, true) : []
      if (gone) main.shell.restart(cwd)
      if (turn === null) return stamp([...left, ...settle(at)], at)
      return [...(left.length > 0 ? stamp(left, at) : []), ...endTurn(at, {}, false, error)]
    },
    // The call an ask is about, which the ask can tell more of than the updates did. `agent`: the subagent the ask
    // names; not every ask says whose it is.
    asked(update: ToolUpdate, agent: string | null, at: number): Asked {
      const id = toolId(update.toolCallId)
      const { status: _, title, ...more } = update
      const from = agent === null ? undefined : subagents.get(agent)
      const lane = laneOf(id) ?? from?.lane ?? (agent === null ? main : null)
      const owner = [...subagents.values()].find((one) => one.lane === lane)
      const subagent = owner?.id ?? (agent === null ? null : toolId(agent))
      if (!lane) {
        const call = { ...newCall(update, id), asked: title }
        return { call, facts: factsOf(call, cwd, named(call)), subagent, stands: null, events: [] }
      }
      // An ask's title can say how it is asked; the row keeps its own.
      const known = lane.find(id)
      // A patch over several files is asked about file by file, each written before the next ask. Its row takes nothing
      // from an ask.
      const part = typeof known?.call.input === "string"
      const events = part ? lane.wrote(id) : lane.tool(known ? more : { ...more, title }, () => null)
      const row = lane.asked(id, { asked: title })
      const whole = row?.tool.call ?? { ...newCall(update, id), asked: title }
      const call = part ? merged(whole, more) : whole
      const facts = row && !part ? row.tool.facts : factsOf(call, cwd, named(call))
      const stands = lane.shell.before(id)
      return { call, facts, subagent, stands, events: stamp([...events, ...(row?.events ?? [])], at) }
    },
    // The agent's own id for a task that runs.
    taskOf(id: TaskId): { type: "shell" | "subagent"; id: string } | null {
      const shell = [...shells.keys()].find((one) => `shell-${toolId(one)}` === id)
      if (shell !== undefined) return { type: "shell", id: shell }
      const agent = [...subagents].find(([, one]) => one.id === id)?.[0]
      return agent === undefined ? null : { type: "subagent", id: agent }
    },
    // The open call of our own ask with this input, and whether a subagent made it. Copilot names the call.
    askedBy(input: unknown, id: string | undefined): { by: "main" | "subagent"; call: ToolId } | null {
      const lanes = [main, ...[...subagents.values()].map(({ lane }) => lane)]
      for (const lane of lanes) {
        const found =
          id === undefined
            ? lane.open().find(({ call, facts }) => facts.own && Bun.deepEquals(givenTo(call.input), input))
            : lane.find(toolId(id))
        if (found) return { by: lane === main ? "main" : "subagent", call: found.call.id }
      }
      return null
    },
    // Whether the chat has a row for the call.
    shows: (id: ToolId) => laneOf(id) !== null,
    refused(id: ToolId): void {
      laneOf(id)?.refused(id)
    },
    // The user said yes to these changes of the call.
    allowed(id: ToolId, files: readonly FileDiff[]): void {
      laneOf(id)?.allowed(id, files)
    },
  }
}
