// Plays a recording of fixtures/acp/ into a store, as a session plays its agent: the prompts, what the agent says and
// its asks, each answered with the option the recording took.
import { readFileSync } from "node:fs"
import { join } from "node:path"
import type { Prompt } from "../../agent/agent.ts"
import type { Ask, AskReply } from "../../agent/ask.ts"
import type { AgentEvent } from "../../agent/events.ts"
import { parseJson, isRecord } from "../../json.ts"
import { createSession } from "../../session/session.ts"
import { createAsks } from "./asks.ts"
import type { Profile } from "./profile.ts"
import { createTranslator } from "./translate.ts"
import {
  at,
  listAt,
  metaOf,
  permissionRequest,
  promptEnd,
  sessionUpdate,
  type SessionUpdate,
  stringAt,
} from "./wire.ts"

const ROOT = join(import.meta.dir, "..", "..", "..", "fixtures", "acp")

const promptOf = (id: string, text: string): Prompt => ({
  id,
  text,
  images: [],
  command: null,
  to: null,
  delivery: "queue",
  kept: [],
  context: null,
  shells: [],
})

const option = (id: string): AskReply => ({ type: "option", option: id, note: null })

// The recorded answer as the user's.
function replyOf(message: unknown, kinds: Map<string, string>): AskReply {
  const kind = kinds.get(stringAt(message, "result", "outcome", "optionId") ?? "")
  if (kind) return option(kind === "allow_once" ? "yes" : kind === "allow_always" ? "always" : "no")
  const content = at(message, "result", "content")
  const answers = at(message, "result", "answers")
  if (!isRecord(content) && !isRecord(answers)) return option("no")
  const fields = Object.fromEntries(Object.entries(content ?? {}).map(([key, value]) => [key, String(value)]))
  const values = Object.fromEntries(Object.entries(answers ?? {}).map(([key, value]) => [key, [String(value)]]))
  return { type: "answers", answers: { fields, values, notes: {}, note: "" } }
}

const rowsOf = (profile: Profile, name: string) =>
  readFileSync(join(ROOT, profile.id, `${name}.jsonl`), "utf8")
    .trim()
    .split("\n")
    .flatMap((row) => {
      const json = parseJson(row)
      return json.ok ? [json.value] : []
    })

// The updates between the first request of `method` and its reply, and the session it names.
export function recorded(
  profile: Profile,
  name: string,
  method: string,
): { updates: SessionUpdate[]; session: string } {
  const rows = rowsOf(profile, name)
  const from = rows.findIndex((row) => stringAt(row, "msg", "method") === method)
  const id = at(rows[from], "msg", "id")
  const to = rows.findIndex(
    (row, index) =>
      index > from && at(row, "kind") === "in" && at(row, "msg", "id") === id && !at(row, "msg", "method"),
  )
  const updates = rows.slice(from, to).flatMap((row) => {
    const update = stringAt(row, "msg", "method") === "session/update" ? sessionUpdate(at(row, "msg", "params")) : null
    return update ? [update] : []
  })
  return { updates, session: stringAt(rows[from], "msg", "params", "sessionId") ?? "" }
}

export function played(profile: Profile, name: string) {
  const rows = rowsOf(profile, name)
  const store = createSession()
  const cwd = "<root>/project"
  const translator = createTranslator(profile, cwd)
  const answers: { id: unknown; option: string | null }[] = []
  const events: AgentEvent[] = []
  const asked: Ask[] = []
  const asks = createAsks({
    profile,
    cwd,
    translator,
    respond: (id, result) => answers.push({ id, option: stringAt(result, "outcome", "optionId") }),
  })
  const tell = (more: AgentEvent[]) => {
    for (const event of more) {
      events.push(event)
      if (event.type === "ask.open") asked.push(event.ask)
      store.event(event)
    }
  }
  // Recorded request ids by method, and the options an ask offered by the ids they have in the recording.
  const methods = new Map<string, string>()
  const open = new Map<unknown, { ask: string; kinds: Map<string, string> }>()
  const steers = new Map<string, Prompt>()
  let session = ""
  let prompts = 0
  tell([{ type: "ready", at: 0 }])
  for (const row of rows) {
    const message = at(row, "msg")
    const t = Number(at(row, "t"))
    const key = `${String(at(row, "c"))}/${String(at(message, "id"))}`
    const method = stringAt(message, "method")
    if (at(row, "kind") === "out") {
      // fx takes a message into the turn as a prompt, whose reply ends no turn.
      const late = at(message, "params", "_meta", "fx", "steer") === true
      if (method !== null && !late) methods.set(key, method)
      if (method === "session/load") session = stringAt(message, "params", "sessionId") ?? session
      if (method === "session/cancel") tell([{ type: "interrupt", state: "asked", at: t }, ...asks.cancel(t)])
      if (method === "session/prompt" && !late) {
        const text = stringAt(listAt(message, "params", "prompt")[0], "text") ?? ""
        const id = `prompt-${++prompts}`
        store.showEarly({ prompt: id, text, images: [], to: null, history: false, cutPoint: false })
        tell(translator.open(promptOf(id, text), false, t))
      }
      const steered = method === "_x.ai/interject" || method === "_session/steering" || late
      if (steered && translator.running()) {
        const block = listAt(message, "params", "prompt")[0]
        const text = stringAt(message, "params", "text") ?? stringAt(block, "text") ?? ""
        const id = `prompt-${++prompts}`
        store.showEarly({ prompt: id, text, images: [], to: null, history: false, cutPoint: false })
        steers.set(key, promptOf(id, text))
      }
      const answered = method === null ? open.get(at(message, "id")) : undefined
      if (answered) tell(asks.answer(answered.ask, replyOf(message, answered.kinds), t))
      continue
    }
    if (method === null) {
      const sent = methods.get(key)
      const steer = steers.get(key)
      if (steer && profile.taken(at(message, "result"))) tell(translator.steered(steer, t))
      if (sent === "session/new") session = stringAt(message, "result", "sessionId") ?? ""
      if (sent === "session/prompt") tell(translator.end(promptEnd.parse(at(message, "result")), t))
      continue
    }
    const params = at(message, "params")
    const told = profile.told(method, params, session)
    if (told.length > 0) tell(translator.told(told, t))
    if (method === "session/update") {
      const update = sessionUpdate(params)
      const taken = update && profile.took?.(update)
      const steer = [...steers].find(([, { text }]) => text === taken)
      if (steer) {
        steers.delete(steer[0])
        tell(translator.steered(steer[1], t))
      }
      if (update && translator.running()) tell(translator.update(update, session, t))
    } else if (at(message, "id") !== undefined) {
      const before = asked.length
      const id = Number(at(message, "id"))
      const question = profile.question(method, params)
      const kinds = new Map<string, string>()
      if (method === "session/request_permission") {
        const request = permissionRequest.parse(params)
        const agent = profile.subagentOf(
          { ...metaOf(request.toolCall), ...metaOf(request) },
          request.sessionId,
          session,
        )
        for (const { optionId, kind } of request.options ?? []) kinds.set(optionId, kind ?? "")
        tell(asks.open(id, request, agent, t))
      } else if (question) tell(asks.question(id, question, t))
      const ask = asked[before]
      if (ask) open.set(at(message, "id"), { ask: ask.id, kinds })
    }
  }
  const items = store.state.items.flatMap((id) => store.state.byId[id] ?? [])
  return { store, items, asked, answers, events, tools: items.flatMap((item) => (item.kind === "tool" ? [item] : [])) }
}
