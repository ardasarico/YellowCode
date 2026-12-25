// The agent's requests for permission as asks, and the answers that go back. The band's options are the agent's own:
// yes once, a lasting yes said as what it really covers, and one no.
import { type Ask, type AskOption, type AskOutcome, type AskReply, onceOption } from "../../agent/ask.ts"
import type { AgentEvent } from "../../agent/events.ts"
import type { AskId } from "../../agent/ids.ts"
import type { RpcId } from "../codex/transport.ts"
import { otherFolder } from "../folder.ts"
import type { Always, Profile } from "./profile.ts"
import { absolute, type Call, diffsOf, type Facts, pathsOf } from "./tools.ts"
import type { Translator } from "./translate.ts"
import { isRecord, type PermissionRequest, stringAt } from "./wire.ts"

const ALLOWED: AskOutcome = { status: "allowed" }
const DECLINED: AskOutcome = { status: "denied", said: "", why: "declined", note: "" }
const CANCELLED = { outcome: { outcome: "cancelled" } }
const selected = (optionId: string) => ({ outcome: { outcome: "selected", optionId } })

const YES = "yes"
const ALWAYS = "always"
const NO = "no"

type Ids = { yes: string | null; always: string | null; no: string | null }
type Open = { request: RpcId; ids: Ids; always: Always | null; call: string }

const argumentsOf = (input: unknown) =>
  isRecord(input) ? Object.entries(input).map(([key, value]) => `${key}: ${JSON.stringify(value)}`) : []

// What the call was given; Grok wraps what a server's tool gets.
const inputOf = ({ input }: Call, { mcp }: Facts) => (mcp && isRecord(input) ? (input["tool_input"] ?? input) : input)

// The band's main line: the whole command, the files, or a call's arguments.
function targetOf(call: Call, facts: Facts, cwd: string): string {
  if (facts.command !== null) return facts.command
  if (facts.agent) return facts.agent.prompt
  if (facts.mcp) return argumentsOf(inputOf(call, facts)).join("\n")
  const url = stringAt(call.input, "url")
  if (url !== null) return url
  const paths = pathsOf(call).map((path) => absolute(path, cwd))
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
  respond(id: RpcId, result: unknown): void
}) {
  const { profile, cwd, translator } = deps
  const open = new Map<AskId, Open>()
  // What a lasting yes covers that the agent asks about again all the same.
  const kept = new Set<string>()
  let next = 0

  function close(id: AskId, outcome: AskOutcome, at: number): AgentEvent[] {
    return open.delete(id) ? [{ type: "ask.close", id, outcome, at }] : []
  }

  return {
    // `fromSubagent`: the request says a subagent asks.
    open(id: RpcId, request: PermissionRequest, fromSubagent: boolean, at: number): AgentEvent[] {
      const { call, facts, subagent, events } = translator.asked(request.toolCall, fromSubagent, at)
      const of = (kind: string) => request.options?.find((option) => option.kind === kind)?.optionId ?? null
      const ids = { yes: of("allow_once"), always: of("allow_always"), no: of("reject_once") }
      if (ids.yes === null) {
        // Nothing here gives a yes for this call alone, so it does not get a wider one.
        deps.respond(id, ids.no === null ? CANCELLED : selected(ids.no))
        const text = `${profile.shortName} asked in a way YellowCode does not know, so it said no: ${facts.name}`
        return [...events, { type: "notice", level: "warning", text, at }]
      }
      const always = ids.always === null ? null : profile.always({ request, call, facts, cwd })
      if (always?.key !== undefined && kept.has(always.key)) {
        deps.respond(id, selected(ids.yes))
        return events
      }
      const askId = `${profile.id}-ask-${++next}`
      open.set(askId, { request: id, ids, always, call: call.id })
      const changes =
        facts.kind === "edit" || facts.kind === "write" || facts.kind === "delete" ? diffsOf(call, cwd) : []
      const folder = facts.kind === "shell" ? otherFolder(stringAt(call.input, "cwd"), cwd) : null
      const ask: Ask = {
        id: askId,
        kind: "permission",
        call: subagent ? null : call.id,
        tool: { name: facts.name, kind: facts.kind, mcp: facts.mcp },
        title: facts.title,
        input: inputOf(call, facts),
        target: targetOf(call, facts, cwd),
        ...(folder ? { folder } : {}),
        preview:
          changes.length > 0 ? { type: "diff", files: changes.map(({ path, hunks }) => ({ path, hunks })) } : null,
        writes: ["edit", "write", "delete", "move"].includes(facts.kind)
          ? pathsOf(call).map((path) => absolute(path, cwd))
          : [],
        detail: facts.detail ?? "",
        reason: subagent ? "A subagent asks" : "",
        options: optionsOf(ids, always),
        questions: null,
        plan: null,
        defaultNo: false,
        safety: false,
        by: null,
        own: null,
      }
      return [...events, { type: "ask.open", ask, at }]
    },
    answer(id: AskId, reply: AskReply, at: number): AgentEvent[] {
      const known = open.get(id)
      if (!known) return []
      const { ids, always, request } = known
      const picked = reply.type === "option" ? reply.option : NO
      if (picked === ALWAYS && ids.always !== null) {
        if (always?.key === undefined) deps.respond(request, selected(ids.always))
        else {
          kept.add(always.key)
          deps.respond(request, selected(ids.yes ?? ids.always))
        }
        return close(id, ALLOWED, at)
      }
      if (picked === YES && ids.yes !== null) {
        deps.respond(request, selected(ids.yes))
        return close(id, ALLOWED, at)
      }
      translator.refused(known.call)
      deps.respond(request, ids.no === null ? CANCELLED : selected(ids.no))
      return close(id, DECLINED, at)
    },
    // The turn is stopped, or the agent went away: ACP wants every open request answered so.
    cancel(at: number, gone = false): AgentEvent[] {
      return [...open].flatMap(([id, { request }]) => {
        if (!gone) deps.respond(request, CANCELLED)
        return close(id, { status: "cancelled" }, at)
      })
    },
  }
}
