import type { Agent } from "../agent/agent.ts"
import { type Ask, type AskOption, type AskReply, onceOption } from "../agent/ask.ts"
import type { AgentEvent } from "../agent/events.ts"
import type { AskId } from "../agent/ids.ts"
import type { ModelRow } from "../agent/lists.ts"
import type { ToolKind } from "../agent/tools.ts"
import { log } from "../log/log.ts"

export type AskingChild = { id: string; name: string; provider: string; agent: Pick<Agent, "answer"> }

type Sink = { event(event: AgentEvent): void }

export const childAskId = (childId: string, askId: AskId): AskId => `child-${childId}-${askId}`

const FILE_KINDS: ReadonlySet<ToolKind> = new Set(["edit", "write", "delete", "move"])
const READ_KINDS: ReadonlySet<ToolKind> = new Set(["read", "search", "fetch", "websearch"])

const doing = (ask: Ask): string => {
  if (ask.kind === "question") return "asks"
  if (ask.kind === "plan") return "has a plan"
  if (FILE_KINDS.has(ask.tool.kind)) return `wants to edit ${ask.writes[0] ?? ask.target}`
  if (ask.tool.kind === "shell") return "wants to run a command"
  if (ask.tool.kind === "fetch") return "wants to fetch a page"
  return `wants to use ${ask.tool.name}`
}

// A grant that would outlive the child, such as one written to the project's settings.
const OUTLIVES = new Set(["project", "everywhere", "kept"])

// A form with nothing to fill in shows as a plain ask, under its title.
const bandForm = (questions: NonNullable<Ask["questions"]>) =>
  "form" in questions && questions.form.fields.every((field) => field.control.type === "link")

// The child's ask as the parent shows it. The options are the child provider's own, so the answer is the user's,
// except those that would keep a grant after the child is gone.
export const parentCopy = (child: AskingChild, ask: Ask): Ask => ({
  ...ask,
  options: ask.options.filter((option) => !OUTLIVES.has(option.lasts)),
  id: childAskId(child.id, ask.id),
  title: `${child.name} · ${child.provider} ${doing(ask)}`,
  // The plan and question views show no title.
  ...(ask.kind === "plan" || (ask.questions && !bandForm(ask.questions))
    ? { from: `${child.name} · ${child.provider}` }
    : {}),
  // These name the child's own tool calls, tasks and client tools, none of which the parent store has.
  call: null,
  by: null,
  own: null,
})

// A child's asks are shown and answered in the parent's chat, never in the child's own store.
// `free`: the parent runs without asks, so a child's ask to read a file or the web is allowed without the user.
export function childAsks(parent: Sink, free: () => boolean = () => false) {
  const routes = new Map<AskId, { child: AskingChild; ask: AskId }>()

  const close = (id: AskId, outcome: Extract<AgentEvent, { type: "ask.close" }>["outcome"]) => {
    if (!routes.delete(id)) return
    parent.event({ type: "ask.close", id, outcome, at: Date.now() })
  }

  return {
    // True when the event was the child's ask; it then stays out of the child's store.
    take(child: AskingChild, event: AgentEvent): boolean {
      if (event.type === "ask.open") {
        const allow = event.ask.options.find((option) => option.effect === "allow" && option.lasts === "once")
        if (event.ask.kind === "permission" && READ_KINDS.has(event.ask.tool.kind) && allow && free()) {
          child.agent
            .answer(event.ask.id, { type: "option", option: allow.id, note: null })
            .catch((error: unknown) => log.error("cannot answer the subagent's ask", error))
          return true
        }
        const copy = parentCopy(child, event.ask)
        routes.set(copy.id, { child, ask: event.ask.id })
        parent.event({ type: "ask.open", ask: copy, at: event.at })
        return true
      }
      if (event.type === "ask.close") {
        close(childAskId(child.id, event.id), event.outcome)
        return true
      }
      return false
    },
    // True when the ask was a child's; the parent's copy closes when the child's ask does.
    answer(id: AskId, reply: AskReply): boolean {
      const route = routes.get(id)
      if (!route) return false
      route.child.agent
        .answer(route.ask, reply)
        .catch((error: unknown) => log.error("cannot answer the subagent's ask", error))
      return true
    },
    // A child that ends or closes takes its open asks with it.
    end(childId: string): void {
      for (const [id, route] of routes) if (route.child.id === childId) close(id, { status: "cancelled" })
    },
  }
}

export type ChildAsks = ReturnType<typeof childAsks>

// YellowCode's own asks on a child's behalf, built like peerAsk.
const OWN = "subagent-"
const DONT = "dont"
const ROW = "row-"

export const ownAskId = (id: string): AskId => `${OWN}${id}`

const ownAsk = (id: string, title: string, target: string, options: AskOption[]): Ask => ({
  id: ownAskId(id),
  kind: "permission",
  call: null,
  tool: { name: "subagent", kind: "agent", mcp: null },
  title,
  input: null,
  target,
  preview: null,
  writes: [],
  detail: "",
  reason: "",
  options,
  questions: null,
  plan: null,
  defaultNo: false,
  safety: false,
  by: null,
  own: null,
})

// `text` names the provider and the mode the child would run in.
export const confirmAsk = (id: string, text: string, task: string): Ask =>
  ownAsk(id, text, task, [onceOption("run", "allow", "Run it"), onceOption(DONT, "deny", "Don't run")])

export type ModelChoice = { provider: { id: string; name: string }; row: ModelRow }

// Picking a row both confirms the run and chooses the model.
export const modelAsk = (id: string, model: string, task: string, choices: ModelChoice[]): Ask =>
  ownAsk(id, `Run ${model} for ${task}?`, task, [
    ...choices.map((choice, index) =>
      onceOption(`${ROW}${index}`, "allow", `${choice.row.label} · ${choice.provider.name}`),
    ),
    onceOption(DONT, "deny", "Don't run"),
  ])

// The id an own ask was made with, if it is one of ours.
export const ownAskOf = (askId: AskId): string | null => (askId.startsWith(OWN) ? askId.slice(OWN.length) : null)

export const ranOf = (reply: AskReply): boolean => reply.type === "option" && reply.option !== DONT

// The index into modelAsk's choices; null when the user declined.
export const pickedOf = (reply: AskReply): number | null =>
  reply.type === "option" && reply.option.startsWith(ROW) ? Number(reply.option.slice(ROW.length)) : null
