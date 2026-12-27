import type { Agent } from "../agent/agent.ts"
import { type Ask, type AskOption, type AskReply, onceOption, appAsk } from "../agent/ask.ts"
import type { AgentEvent } from "../agent/events.ts"
import type { AskId } from "../agent/ids.ts"
import type { ModelRow } from "../agent/lists.ts"
import type { ToolKind } from "../agent/tools.ts"
import { log } from "../log/log.ts"
import { isRecord } from "../json.ts"
import { cut, oneLine } from "../text.ts"

export type AskingChild = {
  id: string
  name: string
  provider: string
  // Its agent may change nothing, so what it asks for beyond reading is refused without the user.
  readOnly: boolean
  agent: Pick<Agent, "answer">
}

// By the user, and by YellowCode for a read-only agent.
export type TurnedDown = { user: string[]; readOnly: string[] }

type Sink = { event(event: AgentEvent): void }

const childAskId = (childId: string, askId: AskId): AskId => `child-${childId}-${askId}`
export const isChildAsk = (askId: AskId): boolean => askId.startsWith("child-")
export const isAskOf = (askId: AskId, childId: string): boolean => askId.startsWith(childAskId(childId, ""))

const FILE_KINDS: ReadonlySet<ToolKind> = new Set(["edit", "write", "delete", "move"])
const READ_KINDS: ReadonlySet<ToolKind> = new Set(["read", "search", "fetch", "websearch"])

// Codex's request for more access than its mode gives.
const MORE_ACCESS = "request_permissions"

const within = (path: string, cwd: string) => (path.startsWith(`${cwd}/`) ? path.slice(cwd.length + 1) : path)
const fileOf = (ask: Ask, cwd: string) => within(ask.writes[0] ?? ask.target, cwd)
const editsFile = (ask: Ask) => FILE_KINDS.has(ask.tool.kind) || ask.writes.length > 0

const doing = (ask: Ask, cwd: string): string => {
  if (ask.kind === "question") return "asks"
  if (ask.kind === "plan") return "has a plan"
  if (FILE_KINDS.has(ask.tool.kind)) return `wants to edit ${fileOf(ask, cwd)}`
  if (ask.tool.kind === "shell") return "wants to run a command"
  if (ask.tool.kind === "fetch") return "wants to fetch a page"
  return `wants to use ${ask.tool.name}`
}

// Tools that run commands though their kind does not say so: Claude Code's Monitor and opencode's execute.
const COMMAND_TOOLS = new Set(["Monitor", "execute"])

// What a read-only agent may not do; null for what the user still decides.
function forbidden(ask: Ask): string | null {
  if (ask.kind === "plan") return "start its plan"
  if (ask.kind !== "permission") return null
  if (editsFile(ask)) return "change a file"
  if (ask.tool.kind === "shell" || COMMAND_TOOLS.has(ask.tool.name)) return "run a command"
  if (ask.tool.name === "EnterWorktree") return "make a worktree"
  return ask.tool.name === MORE_ACCESS ? "get more access" : null
}

const REFUSED =
  "You are read-only, so YellowCode refused this. Do not try it another way: say in your reply what should be changed."

function refusal({ options }: Ask): AskReply {
  const no = options.filter((option) => option.effect === "deny" && option.lasts === "once")
  const option = no.find((one) => !one.endsTurn) ?? no[0]
  return option
    ? { type: "option", option: option.id, note: option.note ? REFUSED : null }
    : { type: "declined", chat: false }
}

const LONGEST_ASKED = 200
// What a turned down ask was for, as the main agent reads it.
function askedFor(ask: Ask, cwd: string): string {
  if (ask.kind === "plan") return "start its plan"
  if (editsFile(ask)) return `edit ${fileOf(ask, cwd)}`
  const what = ask.tool.kind === "shell" ? "run" : `use ${ask.tool.name}:`
  return cut(oneLine(`${what} ${ask.target}`), LONGEST_ASKED)
}

const refuses = (ask: Ask, reply: AskReply) =>
  ask.kind !== "question" &&
  (reply.type === "declined" ||
    (reply.type === "option" && ask.options.some((one) => one.id === reply.option && one.effect === "deny")))

// A grant that would outlive the child, such as one written to the project's settings.
const OUTLIVES = new Set(["project", "everywhere", "kept"])
// Claude Code's yes to every edit of the session, which moves the child to accept edits.
const movesMode = ({ grant }: AskOption) => isRecord(grant) && grant["type"] === "setMode"

// A form with nothing to fill in shows as a plain ask, under its title.
const bandForm = (questions: NonNullable<Ask["questions"]>) =>
  "form" in questions && questions.form.fields.every((field) => field.control.type === "link")

// The child's ask as the parent shows it. The options are the child provider's own, so the answer is the user's,
// except those that would keep a grant after the child is gone, or take it past a session that asks, which stops it.
const parentCopy = (child: AskingChild, ask: Ask, cwd: string, free: boolean): Ask => ({
  ...ask,
  options: ask.options.filter((option) => !OUTLIVES.has(option.lasts) && (free || !movesMode(option))),
  id: childAskId(child.id, ask.id),
  title: `${child.name} · ${child.provider} ${doing(ask, cwd)}`,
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
export function childAsks(parent: Sink, free: () => boolean = () => false, cwd = "") {
  const routes = new Map<AskId, { child: AskingChild; ask: Ask }>()
  // What each child was turned down since its last result, and which refusals of its turn the chat has a line for.
  const down = new Map<string, TurnedDown>()
  const said = new Map<string, Set<string>>()

  const downOf = (id: string): TurnedDown => {
    const known = down.get(id) ?? { user: [], readOnly: [] }
    down.set(id, known)
    return known
  }

  // Claude Code answers from the child's own store, which has the ask only once this event is through.
  const reply = (child: AskingChild, ask: Ask, given: AskReply) =>
    void Promise.resolve()
      .then(() => child.agent.answer(ask.id, given))
      .catch((error: unknown) => log.error("cannot answer the subagent's ask", error))

  function refuse(child: AskingChild, ask: Ask, what: string, at: number): void {
    reply(child, ask, refusal(ask))
    downOf(child.id).readOnly.push(askedFor(ask, cwd))
    const told = said.get(child.id) ?? new Set()
    if (told.has(what)) return
    said.set(child.id, told.add(what))
    parent.event({ type: "notice", level: "info", text: `${child.name} tried to ${what} and was refused`, at })
  }

  const close = (id: AskId, outcome: Extract<AgentEvent, { type: "ask.close" }>["outcome"]) => {
    if (!routes.delete(id)) return
    parent.event({ type: "ask.close", id, outcome, at: Date.now() })
  }

  return {
    // True when the event was the child's ask; it then stays out of the child's store.
    take(child: AskingChild, event: AgentEvent): boolean {
      if (event.type === "turn.end") said.delete(child.id)
      if (event.type === "ask.open") {
        const what = child.readOnly ? forbidden(event.ask) : null
        if (what !== null) {
          refuse(child, event.ask, what, event.at)
          return true
        }
        const allow = event.ask.options.find((option) => option.effect === "allow" && option.lasts === "once")
        if (event.ask.kind === "permission" && READ_KINDS.has(event.ask.tool.kind) && allow && free()) {
          reply(child, event.ask, { type: "option", option: allow.id, note: null })
          return true
        }
        const copy = parentCopy(child, event.ask, cwd, free())
        routes.set(copy.id, { child, ask: event.ask })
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
    answer(id: AskId, given: AskReply): boolean {
      const route = routes.get(id)
      if (!route) return false
      if (refuses(route.ask, given)) downOf(route.child.id).user.push(askedFor(route.ask, cwd))
      route.child.agent
        .answer(route.ask.id, given)
        .catch((error: unknown) => log.error("cannot answer the subagent's ask", error))
      return true
    },
    // What the child was turned down since this was last asked.
    turnedDown(childId: string): TurnedDown {
      const found = down.get(childId) ?? { user: [], readOnly: [] }
      down.delete(childId)
      return found
    },
    // A child that ends or closes takes its open asks with it.
    end(childId: string): void {
      for (const [id, route] of routes) if (route.child.id === childId) close(id, { status: "cancelled" })
    },
  }
}

// YellowCode's own asks on a child's behalf.
const OWN = "subagent-"
const DONT = "dont"
const ROW = "row-"

export const ownAskId = (id: string): AskId => `${OWN}${id}`

const ownAsk = (id: string, title: string, target: string, options: AskOption[]): Ask =>
  appAsk("subagent", { id: ownAskId(id), title, target, options }, "agent")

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

const list = (names: string[]) =>
  names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`

// A copy of the session takes its place, and the subagents that work go with it.
export const copyAsk = (id: string, names: string[]): Ask =>
  appAsk(
    "copy",
    {
      id: `copy-${id}`,
      title: `Opening a copy stops ${names.length === 1 ? "a subagent" : `${names.length} subagents`}`,
      target: `${list(names)} ${names.length === 1 ? "is" : "are"} still working. The copy does not get the result.`,
      options: [onceOption("stay", "deny", "Stay here"), onceOption("copy", "allow", "Stop and open the copy")],
    },
    "agent",
  )

// The id an own ask was made with, if it is one of ours.
export const ownAskOf = (askId: AskId): string | null => (askId.startsWith(OWN) ? askId.slice(OWN.length) : null)

export const ranOf = (reply: AskReply): boolean => reply.type === "option" && reply.option !== DONT

// The index into modelAsk's choices; null when the user declined.
export const pickedOf = (reply: AskReply): number | null =>
  reply.type === "option" && reply.option.startsWith(ROW) ? Number(reply.option.slice(ROW.length)) : null
