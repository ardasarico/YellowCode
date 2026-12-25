// An ACP session's updates as YellowCode's events. A turn is one prompt: it opens as the prompt goes out and ends with
// its reply. ACP says where neither a text nor a call left open ends, so the next part or the turn's end closes them. A
// subagent's updates come mixed in and are left out: the chat has no place for them yet.
import type { Prompt } from "../../agent/agent.ts"
import type { AgentEvent } from "../../agent/events.ts"
import type { ToolId } from "../../agent/ids.ts"
import type { Todo } from "../../agent/tools.ts"
import type { Profile } from "./profile.ts"
import { called, type Call, endOf, type Facts, factsOf, merged, newCall, started, textOf } from "./tools.ts"
import {
  type PromptEnd,
  replyUsage,
  type SessionUpdate,
  stringAt,
  type ToolContent,
  type ToolUpdate,
  type Update,
} from "./wire.ts"

// Events without their time; the translator stamps them.
type Bare = AgentEvent extends infer E ? (E extends AgentEvent ? Omit<E, "at"> : never) : never

type Tool = {
  call: Call
  facts: Facts
  ended: boolean
  created: boolean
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
  refusal: "refused to go on with this message",
}

// Every line of the agent gives at least one event.
function stamp(events: Bare[], at: number): AgentEvent[] {
  const stamped: AgentEvent[] = []
  for (const event of events.length > 0 ? events : [{ type: "seen" as const }]) stamped.push({ ...event, at })
  return stamped
}

const isNew = (part: ToolContent) => part.type === "diff" && part.oldText === null

export type Asked = { call: Call; facts: Facts; subagent: boolean; events: AgentEvent[] }

export type Translator = ReturnType<typeof createTranslator>

export function createTranslator(profile: Profile, cwd: string) {
  let turn: { startedAt: number } | null = null
  let part: { id: string; type: "text" | "thinking"; message: string | undefined } | null = null
  let parts = 0
  let counted = { input: 0, output: 0, total: 0 }
  const tools = new Map<ToolId, Tool>()
  // Calls of turns that ended; one can still be told of after it was stopped.
  const past = new Set<ToolId>()
  // The subagents' open calls. They are not shown, but one can ask, and not every ask says whose it is.
  const theirs = new Map<ToolId, Call>()

  function closePart(): Bare[] {
    if (part === null) return []
    const { id, type } = part
    part = null
    return [{ type: type === "text" ? "text.end" : "thinking.end", part: id, text: null }]
  }

  function chunk(type: "text" | "thinking", text: string, message: string | undefined): Bare[] {
    if (text === "") return []
    const same =
      part?.type === type && (message === undefined || part.message === undefined || part.message === message)
    if (part && same) return [{ type: type === "text" ? "text.delta" : "thinking.delta", part: part.id, text }]
    const closed = closePart()
    part = { id: `${profile.id}-${++parts}`, type, message }
    const { id } = part
    return [
      ...closed,
      { type: "reply" },
      type === "text"
        ? { type: "text.start", part: id, parent: null, text, local: false, quiet: false }
        : { type: "thinking.start", part: id, parent: null, text, live: true },
    ]
  }

  function tell(tool: Tool): Bare[] {
    const event = called(tool.facts, tool.call)
    const told = JSON.stringify(event)
    if (told === tool.told) return []
    tool.told = told
    return [event]
  }

  // `tool_call` twice for one call is an update too, and an ask can name a call ahead of its own update.
  function toolUpdate(update: ToolUpdate): Bare[] {
    const id = toolId(update.toolCallId)
    let tool = tools.get(id)
    const events: Bare[] = []
    if (tool?.ended || past.has(id)) return []
    if (tool) {
      tool.call = merged(tool.call, update)
      tool.facts = factsOf(tool.call, cwd, profile.tool(tool.call))
    } else {
      const call = newCall(update, id)
      const facts = factsOf(call, cwd, profile.tool(call))
      tool = { call, facts, ended: false, created: false, told: "", output: "", refused: false }
      tools.set(id, tool)
      events.push(...closePart(), started(facts, id))
    }
    tool.created ||= tool.call.content.some(isNew)
    events.push(...tell(tool))
    const status = ENDS[update.status ?? ""]
    if (status) return [...events, ...endTool(tool, status)]
    return [...events, ...outputOf(tool, update)]
  }

  // What a command wrote so far. An update that also names the command comes before it runs, with what it is for.
  function outputOf(tool: Tool, update: ToolUpdate): Bare[] {
    if (tool.facts.kind !== "shell" || update.rawInput !== undefined) return []
    const text = textOf({ content: update.content ?? [], output: update.rawOutput })
    if (text === "" || text === tool.output) return []
    tool.output = text
    return [{ type: "tool.output", id: tool.call.id, text }]
  }

  function endTool(tool: Tool, status: "done" | "error" | "stopped"): Bare[] {
    tool.ended = true
    const outcome = tool.refused ? { status: "denied" as const, said: "", why: "declined" as const, note: "" } : null
    return [endOf(tool.call, tool.facts, status, cwd, tool.created, outcome)]
  }

  // What stays open when a turn ends, or when the agent goes away.
  function settle(): Bare[] {
    const open = [...tools.values()].filter((tool) => !tool.ended)
    const events = [...closePart(), ...open.flatMap((tool) => endTool(tool, "stopped"))]
    for (const id of tools.keys()) past.add(id)
    tools.clear()
    return events
  }

  function main(update: Update): Bare[] {
    switch (update.sessionUpdate) {
      case "agent_message_chunk": {
        const { text } = update.content
        if (update.content.type !== "text" || text === undefined || profile.isAside(text)) return []
        return chunk("text", text, update.messageId)
      }
      case "agent_thought_chunk":
        return chunk("thinking", update.content.text ?? "", update.messageId)
      case "tool_call":
      case "tool_call_update":
        return toolUpdate(update)
      case "plan":
        return [
          {
            type: "todos",
            items: (update.entries ?? []).map(({ content, status }, index) => ({
              id: String(index),
              text: content,
              state: STATES[status ?? ""] ?? "pending",
            })),
          },
        ]
      case "session_info_update":
        return update.title ? [{ type: "title", title: update.title }] : []
      case "usage_update":
        return [
          { type: "context.used", tokens: update.used },
          ...(update.size ? [{ type: "context.window" as const, tokens: update.size }] : []),
        ]
      case "available_commands_update":
        return [
          {
            type: "lists",
            lists: {
              commands: (update.availableCommands ?? []).map(({ name, description, input }) => ({
                name,
                description: description ?? "",
                argumentHint: input?.hint ?? "",
                aliases: [],
                builtin: false,
                setting: null,
                knob: null,
              })),
            },
          },
        ]
      // The agent keeps the options and the mode.
      case "config_option_update":
      case "current_mode_update":
        return []
    }
    return []
  }

  function hidden(update: Update | null): void {
    if (update?.sessionUpdate !== "tool_call" && update?.sessionUpdate !== "tool_call_update") return
    const id = toolId(update.toolCallId)
    if (ENDS[update.status ?? ""]) theirs.delete(id)
    else theirs.set(id, merged(theirs.get(id) ?? newCall(update, id), update))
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
        ...settle(),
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

  return {
    running: () => turn !== null,
    // The prompt goes out. `late`: it waited behind a turn.
    open(prompt: Prompt, late: boolean, at: number): AgentEvent[] {
      const events = settle()
      turn = { startedAt: at }
      const images = prompt.images.map((image, index) => ({
        name: `Image ${index + 1}`,
        mediaType: image.mediaType,
        data: image.base64,
        path: null,
      }))
      return stamp(
        [
          ...events,
          { type: "turn.open", prompts: [prompt.id], endedTasks: [] },
          { type: "user", prompt: prompt.id, text: prompt.text, images, to: null, history: false, cutPoint: false },
          ...(late ? [{ type: "user.taken" as const, prompts: [prompt.id] }] : []),
        ],
        at,
      )
    },
    update({ session, update, meta }: SessionUpdate, own: string, at: number): AgentEvent[] {
      if (session === own && !profile.ofSubagent(meta, own)) return stamp(update === null ? [] : main(update), at)
      hidden(update)
      return stamp([], at)
    },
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
    // The prompt failed, or the agent went away under it.
    fail(error: string, at: number): AgentEvent[] {
      return turn === null ? stamp(settle(), at) : endTurn(at, {}, false, error)
    },
    // The call an ask is about, which the ask can tell more of than the updates did. The chat has a row for a call of
    // the main agent's; `subagent`: it is one of a subagent's, which has none.
    asked(update: ToolUpdate, fromSubagent: boolean, at: number): Asked {
      const id = toolId(update.toolCallId)
      const { status: _, title, ...more } = update
      const hiddenCall = theirs.get(id)
      if (fromSubagent || hiddenCall) {
        const call = { ...merged(hiddenCall ?? newCall(update, id), more), asked: title }
        return { call, facts: factsOf(call, cwd, profile.tool(call)), subagent: true, events: [] }
      }
      // An ask's title can say how it is asked; the row keeps its own.
      const events = toolUpdate(tools.has(id) ? more : { ...more, title })
      const tool = tools.get(id)
      const call = { ...(tool?.call ?? newCall({ ...more, title }, id)), asked: title }
      const facts = factsOf(call, cwd, profile.tool(call))
      if (tool) Object.assign(tool, { call, facts })
      return { call, facts, subagent: false, events: stamp([...events, ...(tool ? tell(tool) : [])], at) }
    },
    refused(id: ToolId): void {
      const tool = tools.get(id)
      if (tool) tool.refused = true
    },
  }
}
