import type { z } from "zod"
import type { Ask, AskOption, AskOutcome, Lasts } from "../../agent/ask.ts"
import type { AskId, ToolId } from "../../agent/ids.ts"
import { log } from "../../log/log.ts"
import { folderTrusted } from "../../trust/folder.ts"
import { formAnswers } from "../shared/form-answers.ts"
import { linkField, schemaFields, secretNotice } from "../shared/elicitation.ts"
import {
  type ElicitationResult,
  elicitationResult,
  mcpCancelled,
  ownAskCall,
  ownAskResult,
  type PermissionUpdate,
  permissionReply,
  type ProtocolMessage,
  questionAnswers,
} from "./wire/messages.ts"
import { OWN_AGENTS_SERVER, OWN_ASK, OWN_ASK_SERVER } from "../../own-tools/names.ts"
import { type Change, changeOf } from "./ask-change.ts"
import { ownAskProblem, ownAskQuestions } from "../../own-tools/ask-input.ts"
import { questionsOf } from "./questions.ts"
import { answersInResult, denied } from "../../own-tools/ask-result.ts"
import { wholeToolInput } from "./summary.ts"
import { summarizeToolInput } from "../shared/summary.ts"
import { field, inputFile, kindOf, mcpOf, shownMcp, text, type Tools } from "./tools.ts"
import { ownAskKeys } from "../../own-tools/ask-answer.ts"
import { subagentLabel } from "../../subagents/names.ts"
import type { EventDraft } from "../../agent/events.ts"

type Of<T extends ProtocolMessage["type"]> = Extract<ProtocolMessage, { type: T }>
type CanUseTool = Extract<Of<"control_request">["request"], { subtype: "can_use_tool" }>
type Elicit = Extract<Of<"control_request">["request"], { subtype: "elicitation" }>

// What an elicitation's ask is filed under, as it is no tool's call.
export const ELICITATION = "elicitation"

function option(id: string, effect: AskOption["effect"], lasts: Lasts, more: Partial<AskOption> = {}): AskOption {
  return { id, effect, lasts, label: null, subject: null, note: false, endsTurn: false, mode: null, ...more }
}

const YES = option("yes", "allow", "once")
const NO = option("no", "deny", "once", { note: true })
// An elicitation's no takes no note: MCP has no place for one.
const DECLINE = option("decline", "deny", "once")

// Where claude keeps the update decides how long it lasts.
function lastsOf(update: PermissionUpdate): Lasts {
  if (update.destination === "session" || update.destination === "cliArg") return "session"
  if (update.destination === "userSettings") return "everywhere"
  if (update.destination) return "project"
  return update.type === "setMode" ? "session" : "project"
}

const MODE_WORDS: Record<string, string> = { acceptEdits: "edits" }

function modeWords(mode: string): string {
  return MODE_WORDS[mode] ?? mode.replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase()
}

// The subagent tools in words: what a rule for one covers, and what this call does.
const nameOf = (input: unknown) => subagentLabel(text(field(input, "id")) ?? "")
const SUBAGENT_CALLS: Record<string, { covers: string; title(input: unknown): string }> = {
  run: {
    covers: "starting subagents",
    title(input) {
      const agent = text(field(input, "agent"))
      const model = text(field(input, "model"))
      if (agent) return `Start the subagent ${agent}?`
      return model ? `Start a subagent on ${model}?` : "Start a subagent?"
    },
  },
  send: { covers: "giving subagents more work", title: (input) => `Give the subagent ${nameOf(input)} more work?` },
  stop: { covers: "stopping subagents", title: (input) => `Stop the subagent ${nameOf(input)}?` },
  close: { covers: "closing subagents", title: (input) => `Close the subagent ${nameOf(input)}?` },
}
function subagentCall(name: string) {
  const mcp = mcpOf(name)
  return mcp?.server === OWN_AGENTS_SERVER ? SUBAGENT_CALLS[mcp.tool] : undefined
}

function toolLabel(name: string): string {
  const own = subagentCall(name)
  if (own) return own.covers
  const mcp = mcpOf(name)
  return mcp ? `${mcp.server}/${mcp.tool}` : name
}

// claude writes an absolute path in a rule with a second leading slash.
const oneSlash = (path: string) => path.replace(/^\/\//, "/")

// Every rule or folder of the update in words, as the yes grants all of them. A rule of another tool names it.
function coveredBy(update: PermissionUpdate, name: string): string[] {
  if (update.type === "setMode") return [modeWords(update.mode ?? "")]
  if (update.type === "addDirectories") return (update.directories ?? []).map(oneSlash)
  return (update.rules ?? []).map(({ toolName, ruleContent }) => {
    const content = oneSlash(ruleContent ?? "")
    if (!content.trim()) return toolLabel(toolName || name)
    return toolName === name ? content : `${toolLabel(toolName)} ${content}`
  })
}

// What the update covers, never empty. The band cuts it at its end, so several start with how many they are.
export function subjectOf(update: PermissionUpdate, name: string): string {
  const covered = coveredBy(update, name)
  if (covered.length < 2) return covered[0]?.trim() ? covered[0] : toolLabel(name)
  const noun = update.type === "addDirectories" ? "folders" : "rules"
  return `${covered.length} ${noun}: ${covered.join(", ")}`
}

// A yes, a lasting yes for claude's first suggestion (switching to auto mode is never offered), and a no that takes
// a note. In a folder without a yes claude reads no project settings, so a rule kept there would hold only for this
// conversation, and start to count after a later yes: it is kept for the session.
function permissionOptions(request: CanUseTool, folder: string | null): AskOption[] {
  const suggestions = request.suppress_always_allow_rule ? [] : (request.permission_suggestions ?? [])
  const suggested = suggestions.find((suggestion) => !(suggestion.type === "setMode" && suggestion.mode === "auto"))
  if (!suggested) return [YES, NO]
  const unread = folder !== null && lastsOf(suggested) === "project" && !folderTrusted(folder)
  const update = unread ? { ...suggested, destination: "session" } : suggested
  const always = option("always-0", "allow", lastsOf(update), {
    subject: subjectOf(update, request.tool_name),
    grant: update,
  })
  return [YES, always, NO]
}

// These have views of their own for what the input holds.
const SUMMED: ReadonlySet<Ask["tool"]["kind"]> = new Set(["mcp", "plan", "question", "workflow"])

// The band's main line: the command, the changed file with what its diff does not say, or the whole input.
function targetOf(kind: Ask["tool"]["kind"], input: unknown, change: Change | null): string {
  const command = kind === "shell" ? text(field(input, "command")) : null
  if (command !== null) return command
  if (change) return [summarizeToolInput(input), ...change.notes].join("\n")
  return SUMMED.has(kind) ? summarizeToolInput(input) : wholeToolInput(input)
}

function permissionAsk(id: AskId, request: CanUseTool, folder: string | null): Ask {
  const name = request.tool_name
  const kind = kindOf(name)
  const input = request.input
  const path = inputFile(input)
  const questions = kind === "question" ? questionsOf(name, input) : null
  const change = path && (kind === "edit" || kind === "write") ? changeOf(name, input, path) : null
  const outside = kind === "shell" && field(input, "dangerouslyDisableSandbox") === true
  const reason = [Bun.stripANSI(request.decision_reason ?? ""), outside ? "Runs outside the sandbox." : ""]
  return {
    id,
    kind: kind === "question" ? "question" : kind === "plan" ? "plan" : "permission",
    call: request.tool_use_id,
    tool: { name, kind, mcp: shownMcp(name) },
    title: subagentCall(name)?.title(input) ?? request.display_name ?? name,
    input,
    target: targetOf(kind, input, change),
    preview: path && change?.hunks ? { type: "diff", files: [{ path, hunks: change.hunks }] } : null,
    writes: path && (kind === "edit" || kind === "write") ? [path] : [],
    detail: request.description ?? "",
    reason: reason.filter(Boolean).join(" "),
    // A question the views cannot show is answered as a permission.
    options: questions ? [] : kind === "plan" || kind === "question" ? [YES, NO] : permissionOptions(request, folder),
    questions,
    plan: kind === "plan" ? { text: text(field(input, "plan")) ?? "", path: text(field(input, "planFilePath")) } : null,
    defaultNo: request.default_to_no ?? false,
    safety: request.decision_reason_type === "safetyCheck",
    by: request.agent_id ?? null,
    own: null,
  }
}

// An MCP server's question. One with a secret field opens no ask (`connection/live.ts` declines it).
function elicitationAsk(id: AskId, request: Elicit): Ask | null {
  const server = request.mcp_server_name
  const url = request.mode === "url" ? (request.url ?? "") : null
  const fields = url === null ? schemaFields(request.requested_schema) : [linkField(url)]
  if (!fields) return null
  // With fields to fill in the form sends the yes; else it is a plain yes or no.
  const yes = url !== null || fields.length === 0
  return {
    id,
    kind: "question",
    call: null,
    tool: { name: ELICITATION, kind: "question", mcp: null },
    title: server,
    input: { message: request.message, ...(url === null ? { requestedSchema: request.requested_schema } : { url }) },
    target: url ?? request.message,
    preview: null,
    writes: [],
    detail: url === null ? "" : request.message,
    reason: "",
    options: yes ? [YES, DECLINE] : [DECLINE],
    questions: { form: { title: request.message, fields } },
    plan: null,
    defaultNo: false,
    safety: false,
    by: null,
    own: null,
  }
}

function elicitationOutcome(result: ElicitationResult): AskOutcome {
  if (result.action === "cancel") return { status: "cancelled" }
  if (result.action === "decline") return denied("")
  const content = result.content ?? {}
  if (Object.keys(content).length === 0) return { status: "allowed" }
  return { status: "answered", answers: formAnswers(content), notes: {} }
}

function ownAsk(id: AskId, handle: string | number, call: ToolId, input: unknown): Ask {
  return {
    id,
    kind: "question",
    call: call || null,
    tool: { name: OWN_ASK, kind: "question", mcp: null },
    title: "ask",
    input,
    target: summarizeToolInput(input),
    preview: null,
    writes: [],
    detail: "",
    reason: "",
    options: [],
    questions: ownAskQuestions(input),
    plan: null,
    defaultNo: false,
    safety: false,
    by: null,
    own: { handle },
  }
}

function notesOf(annotations: Record<string, { notes?: string }> | undefined): Record<string, string> {
  const notes: Record<string, string> = {}
  for (const [question, annotation] of Object.entries(annotations ?? {})) {
    if (annotation.notes) notes[question] = annotation.notes
  }
  return notes
}

const close = (id: AskId, outcome: AskOutcome): EventDraft => ({ type: "ask.close", id, outcome })

function unreadable(error: z.ZodError): EventDraft[] {
  log.warn(`invalid control_response message: ${error.message}`)
  return [{ type: "unreadable", what: "control_response" }]
}

// Our own ask settles from its MCP result: an error is a no, else the answers are read back from the text.
function ownReply(ask: Ask, payload: unknown): EventDraft[] {
  const result = ownAskResult.safeParse(payload).data?.mcp_response.result
  if (!result) return []
  const said = result.content.map((block) => block.text ?? "").join("")
  if (result.isError) return [close(ask.id, denied(said))]
  return [close(ask.id, { status: "answered", ...answersInResult(said, ownAskKeys(ask.input)) })]
}

// Permission asks, AskUserQuestion and our own ask tool. An ask settles from the reply that goes out for it.
// `folder`: the session's, once claude has said it.
export function createAsks(tools: Tools, folder: () => string | null) {
  // Every ask opened, by request id.
  const opened = new Map<AskId, Ask>()
  // Calls to our own ask not yet known to be the main agent's, by tool_use id.
  const held = new Map<ToolId, Ask>()

  function open(ask: Ask): EventDraft[] {
    opened.set(ask.id, ask)
    return [{ type: "ask.open", ask }]
  }

  function cancelOwn(handle: string | number): EventDraft[] {
    for (const [call, ask] of held) if (ask.own?.handle === handle) held.delete(call)
    return [...opened.values()].flatMap((ask) =>
      ask.own?.handle === handle ? [close(ask.id, { status: "cancelled" })] : [],
    )
  }

  return {
    request(message: Of<"control_request">): EventDraft[] {
      const request = message.request
      if (request.subtype === "elicitation") {
        const ask = elicitationAsk(message.request_id, request)
        if (ask) return open(ask)
        return [{ type: "notice", level: "warning", text: secretNotice(request.mcp_server_name) }]
      }
      // Our own ask opens from its tools/call; a permission ask for it is allowed at once.
      if (request.subtype === "can_use_tool")
        return request.tool_name === OWN_ASK ? [] : open(permissionAsk(message.request_id, request, folder()))
      if (request.subtype !== "mcp_message" || request.server_name !== OWN_ASK_SERVER) return []
      const { id: rpcId, method, params } = request.message
      if (method === "notifications/cancelled") {
        const cancelled = mcpCancelled.safeParse(params).data
        return cancelled ? cancelOwn(cancelled.requestId) : []
      }
      const call = ownAskCall.safeParse(params).data
      if (method !== "tools/call" || rpcId === undefined || call?.name !== "ask") return []
      // The ask server turns down a call it cannot show, so it never opens.
      if (ownAskProblem(call.input) !== null) return []
      const ask = ownAsk(message.request_id, rpcId, call.toolUseId, call.input)
      // Only the main agent's call opens. Its tool_use line came first; any other call waits for the ask server to
      // place it (`openHeld`) or turn it down.
      if (tools.parentOf(call.toolUseId) === null) return open(ask)
      held.set(call.toolUseId, ask)
      return []
    },
    cancel(message: Of<"control_cancel_request">): EventDraft[] {
      return opened.has(message.request_id) ? [close(message.request_id, { status: "cancelled" })] : []
    },
    openHeld(call: ToolId): Ask | null {
      const ask = held.get(call)
      if (!ask) return null
      held.delete(call)
      opened.set(ask.id, ask)
      return ask
    },
    // An outgoing control_response: the user's answer, or the ask server's reply.
    reply(message: Of<"control_response">): EventDraft[] {
      const id = message.response.request_id
      const payload = message.response.response
      for (const [call, ask] of held) {
        if (ask.id !== id) continue
        held.delete(call)
        return []
      }
      const ask = opened.get(id)
      if (ask?.own) return ownReply(ask, payload)
      if (ask?.tool.name === ELICITATION) {
        const result = elicitationResult.safeParse(payload)
        return result.success ? [close(id, elicitationOutcome(result.data))] : unreadable(result.error)
      }
      const parsed = payload === undefined ? null : permissionReply.safeParse(payload)
      // A reply that cannot be read must not settle the ask, least of all as allowed.
      if (parsed && !parsed.success) return unreadable(parsed.error)
      const reply = parsed?.data
      const answered =
        ask?.kind === "question" && reply?.updatedInput !== undefined
          ? questionAnswers.safeParse(reply.updatedInput)
          : null
      if (answered && !answered.success) return unreadable(answered.error)
      if (!ask) return []
      if (reply?.behavior === "deny") return [close(id, denied(reply.message ?? ""))]
      const answers = answered?.data.answers
      if (answers) return [close(id, { status: "answered", answers, notes: notesOf(answered.data.annotations) })]
      return [close(id, { status: "allowed" })]
    },
    // claude is gone or starts over, and with it the calls its asks would answer.
    stop(): void {
      held.clear()
      opened.clear()
    },
  }
}
