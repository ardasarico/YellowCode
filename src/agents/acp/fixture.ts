// Plays a recording of fixtures/acp/ into a store, as a session plays its agent: the prompts, what the agent says and
// its asks, each answered with the option the recording took.
import { readFileSync } from "node:fs"
import { join } from "node:path"
import type { Ask } from "../../agent/ask.ts"
import type { AgentEvent } from "../../agent/events.ts"
import { parseJson } from "../../json.ts"
import { createSession } from "../../session/session.ts"
import { createAsks } from "./asks.ts"
import type { Profile } from "./profile.ts"
import { createTranslator } from "./translate.ts"
import { at, listAt, metaOf, permissionRequest, promptEnd, sessionUpdate, stringAt } from "./wire.ts"

const ROOT = join(import.meta.dir, "..", "..", "..", "fixtures", "acp")

export function played(profile: Profile, name: string) {
  const rows = readFileSync(join(ROOT, profile.id, `${name}.jsonl`), "utf8")
    .trim()
    .split("\n")
    .flatMap((row) => {
      const json = parseJson(row)
      return json.ok ? [json.value] : []
    })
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
  let session = ""
  let prompts = 0
  tell([{ type: "ready", at: 0 }])
  for (const row of rows) {
    const message = at(row, "msg")
    const t = Number(at(row, "t"))
    const key = `${String(at(row, "c"))}/${String(at(message, "id"))}`
    const method = stringAt(message, "method")
    if (at(row, "kind") === "out") {
      if (method !== null) methods.set(key, method)
      if (method === "session/load") session = stringAt(message, "params", "sessionId") ?? session
      if (method === "session/cancel") tell([{ type: "interrupt", state: "asked", at: t }, ...asks.cancel(t)])
      if (method === "session/prompt") {
        const text = stringAt(listAt(message, "params", "prompt")[0], "text") ?? ""
        const id = `prompt-${++prompts}`
        store.showEarly({ prompt: id, text, images: [], to: null, history: false, cutPoint: false })
        const prompt = { id, text, images: [], command: null, to: null, delivery: "queue" as const }
        tell(translator.open({ ...prompt, kept: [], context: null, shells: [] }, false, t))
      }
      const answered = method === null ? open.get(at(message, "id")) : undefined
      const kind = answered?.kinds.get(stringAt(message, "result", "outcome", "optionId") ?? "")
      if (answered && kind) {
        const option = kind === "allow_once" ? "yes" : kind === "allow_always" ? "always" : "no"
        tell(asks.answer(answered.ask, { type: "option", option, note: null }, t))
      }
      continue
    }
    if (method === null) {
      const sent = methods.get(key)
      if (sent === "session/new") session = stringAt(message, "result", "sessionId") ?? ""
      if (sent === "session/prompt") tell(translator.end(promptEnd.parse(at(message, "result")), t))
    } else if (method === "session/update") {
      const update = sessionUpdate(at(message, "params"))
      if (update && translator.running()) tell(translator.update(update, session, t))
    } else if (method === "session/request_permission") {
      const request = permissionRequest.parse(at(message, "params"))
      const theirs = profile.ofSubagent({ ...metaOf(request.toolCall), ...metaOf(request) }, session)
      const before = asked.length
      tell(asks.open(Number(at(message, "id")), request, theirs, t))
      const ask = asked[before]
      const kinds = new Map((request.options ?? []).map(({ optionId, kind }) => [optionId, kind ?? ""]))
      if (ask) open.set(at(message, "id"), { ask: ask.id, kinds })
    }
  }
  const items = store.state.items.flatMap((id) => store.state.byId[id] ?? [])
  return { store, items, asked, answers, events, tools: items.flatMap((item) => (item.kind === "tool" ? [item] : [])) }
}
