// The agent's requests for permission as asks, and the answers that go back. The band's options are the agent's own:
// yes once, a lasting yes said as what it really covers, and one no.
import { homedir } from "node:os"
import { resolve } from "node:path"
import { type Ask, type AskOption, type AskOutcome, type AskReply, onceOption, blankAsk } from "../../agent/ask.ts"
import type { AgentEvent } from "../../agent/events.ts"
import type { AskId } from "../../agent/ids.ts"
import type { RpcId } from "../shared/json-rpc.ts"
import { otherFolder } from "../shared/folder.ts"
import type { Always, Profile } from "./profile.ts"
import { absolute, type Call, diffsOf, type Facts, type FileDiff, givenTo, pathsOf } from "./tools.ts"
import type { Question, TurnedDown } from "./questions.ts"
import { type Asked, toolId, type Translator } from "./translate.ts"
import { type PermissionRequest, stringAt } from "./wire.ts"
import { isRecord } from "../../json.ts"

const ALLOWED: AskOutcome = { status: "allowed" }
const DECLINED: AskOutcome = { status: "denied", said: "", why: "declined", note: "" }
export const CANCELLED = { outcome: { outcome: "cancelled" } }
export const selected = (optionId: string) => ({ outcome: { outcome: "selected", optionId } })

const YES = "yes"
const ALWAYS = "always"
const NO = "no"

type Ids = { yes: string | null; always: string | null; no: string | null }
type Settled = { result: unknown; outcome: AskOutcome }
type Open = { request: RpcId; settle(reply: AskReply): Settled; cancelled: unknown }

const argumentsOf = (input: unknown) =>
  isRecord(input) ? Object.entries(input).map(([key, value]) => `${key}: ${JSON.stringify(value)}`) : []

// Stands where a folder would.
const NOT_TOLD = (agent: string) => `a folder ${agent} does not tell`

const inputOf = ({ input }: Call, { mcp }: Facts) => (mcp ? givenTo(input) : input)

// The band's main line: the whole command, the files, or a call's arguments.
function targetOf(call: Call, facts: Facts, cwd: string, changes: readonly FileDiff[]): string {
  if (facts.command !== null) return facts.command
  if (facts.agent) return facts.agent.prompt
  if (facts.mcp) return argumentsOf(inputOf(call, facts)).join("\n")
  const url = stringAt(call.input, "url")
  if (url !== null) return url
  const paths =
    changes.length > 0
      ? changes.map(({ path, movedTo }) => (movedTo === null ? path : `${path} → ${movedTo}`))
      : pathsOf(call).map((path) => absolute(path, cwd))
  return paths.length > 0 ? paths.join("\n") : argumentsOf(call.input).join("\n") || facts.name
}

function optionsOf({ always, no }: Ids, lasting: Always | null): AskOption[] {
  return [
    onceOption(YES, "allow", "Yes"),
    ...(always !== null && lasting
      ? [{ ...onceOption(ALWAYS, "allow", ""), label: null, lasts: lasting.lasts, subject: lasting.subject }]
      : []),
    { ...onceOption(NO, "deny", "No"), ...(no === null ? { endsTurn: true } : {}) },
  ]
}

export function createAsks(deps: {
  profile: Profile
  cwd: string
  translator: Translator
  // Whether a tool is one of YellowCode's own that the session has.
  ours?(tool: { server: string; tool: string }): boolean
  respond(id: RpcId, result: unknown): void
}) {
  const { profile, cwd, translator } = deps
  const open = new Map<AskId, Open>()
  // What a lasting yes covers that the agent asks about again all the same.
  const kept = new Set<string>()
  let made = 0
  const nextId = () => `${profile.id}-ask-${++made}`

  function close(id: AskId, outcome: AskOutcome, at: number): AgentEvent[] {
    return open.delete(id) ? [{ type: "ask.close", id, outcome, at }] : []
  }

  // A folder as an ask names it; the session's when it names none.
  const from = (folder: string | null) =>
    folder === null ? cwd : resolve(cwd, folder.replace(/^~(?=\/|$)/, homedir()))
  // Where the command of an ask runs; null when nothing tells.
  function folderOf(request: PermissionRequest, agent: string | null, { call, facts, stands }: Asked): string | null {
    if (!profile.shellFolder) return from(stringAt(call.input, "cwd"))
    const id = request.toolCall.toolCallId
    const told = profile.shellFolder({ session: request.sessionId, agent, id, command: facts.command ?? "" })
    return told && (told.folder === null ? stands : from(told.folder))
  }

  return {
    // `agent`: the subagent the request names.
    open(id: RpcId, request: PermissionRequest, agent: string | null, at: number): AgentEvent[] {
      const asked = translator.asked(request.toolCall, agent, at)
      const { call, facts, subagent, events } = asked
      const of = (kind: string) => request.options?.find((option) => option.kind === kind)?.optionId ?? null
      const ids: Ids = { yes: of("allow_once"), always: of("allow_always"), no: of("reject_once") }
      const { yes } = ids
      const no = ids.no === null ? CANCELLED : selected(ids.no)
      if (yes === null) {
        // Nothing here gives a yes for this call alone, so it does not get a wider one.
        deps.respond(id, no)
        const text = `${profile.shortName} asked in a way YellowCode does not know, so it said no: ${facts.name}`
        return [...events, { type: "notice", level: "warning", text, at }]
      }
      // YellowCode's own tools ask the user themselves where they have to.
      if (!facts.guessed && (facts.own || (facts.mcp && deps.ours?.(facts.mcp)))) {
        deps.respond(id, selected(yes))
        return events
      }
      const runsIn = facts.kind === "shell" ? folderOf(request, agent, asked) : cwd
      const always = ids.always === null ? null : profile.always({ request, call, facts, cwd, folder: runsIn })
      const changes =
        facts.kind === "edit" || facts.kind === "write" || facts.kind === "delete" ? diffsOf(call, cwd) : []
      if (always?.key !== undefined && kept.has(always.key)) {
        translator.allowed(call.id, changes)
        deps.respond(id, selected(yes))
        return events
      }
      const folder = runsIn === null ? NOT_TOLD(profile.shortName) : otherFolder(runsIn, cwd)
      const shown = translator.shows(call.id)
      const ask: Ask = {
        ...blankAsk(),
        id: nextId(),
        kind: "permission",
        call: shown ? call.id : null,
        tool: { name: facts.name, kind: facts.kind, mcp: facts.mcp },
        title: facts.title,
        input: inputOf(call, facts),
        target: targetOf(call, facts, cwd, changes),
        ...(folder ? { folder } : {}),
        preview:
          changes.length > 0 ? { type: "diff", files: changes.map(({ path, hunks }) => ({ path, hunks })) } : null,
        writes: ["edit", "write", "delete", "move"].includes(facts.kind)
          ? pathsOf(call).map((path) => absolute(path, cwd))
          : [],
        detail: facts.detail ?? "",
        reason: subagent !== null && !shown ? "A subagent asks" : "",
        options: optionsOf(ids, always),
        by: subagent,
      }
      const settle = (reply: AskReply): Settled => {
        const picked = reply.type === "option" ? reply.option : NO
        if (picked !== NO) translator.allowed(call.id, changes)
        if (picked === YES) return { result: selected(yes), outcome: ALLOWED }
        if (picked === ALWAYS && ids.always !== null) {
          if (always?.key !== undefined) kept.add(always.key)
          return { result: selected(always?.key === undefined ? ids.always : yes), outcome: ALLOWED }
        }
        translator.refused(call.id)
        return { result: no, outcome: DECLINED }
      }
      open.set(ask.id, { request: id, settle, cancelled: CANCELLED })
      return [...events, { type: "ask.open", ask, at }]
    },
    // One of the agent's own questions, or a plan of its.
    question(id: RpcId, question: Question | TurnedDown, at: number): AgentEvent[] {
      if ("now" in question) {
        deps.respond(id, question.now)
        return [{ type: "notice", level: "warning", text: question.notice, at }]
      }
      const call = question.call === null ? null : toolId(question.call)
      const ask: Ask = {
        ...blankAsk(),
        ...question.ask,
        id: nextId(),
        call: call !== null && translator.shows(call) ? call : null,
      }
      open.set(ask.id, { request: id, settle: (reply) => question.settle(reply), cancelled: question.cancelled })
      return [{ type: "ask.open", ask, at }]
    },
    answer(id: AskId, reply: AskReply, at: number): AgentEvent[] {
      const known = open.get(id)
      if (!known) return []
      const { result, outcome } = known.settle(reply)
      deps.respond(known.request, result)
      return close(id, outcome, at)
    },
    // The turn is stopped, or the agent went away: ACP wants every open request answered so.
    cancel(at: number, gone = false): AgentEvent[] {
      return [...open].flatMap(([id, { request, cancelled }]) => {
        if (!gone) deps.respond(request, cancelled)
        return close(id, { status: "cancelled" }, at)
      })
    },
  }
}
