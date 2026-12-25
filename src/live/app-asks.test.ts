import { expect, test } from "bun:test"
import { appAsk, type AskReply, onceOption } from "../agent/ask.ts"
import type { AgentEvent } from "../agent/events.ts"
import { createSession } from "../session/session.ts"
import { createAppAsks } from "./app-asks.ts"

const option = (id: string): AskReply => ({ type: "option", option: id, note: null })
const LEFT: AskReply = { type: "declined", chat: false }

function answered(reply: AskReply, escCloses = false) {
  const told: AgentEvent[] = []
  const store = { ...createSession(), event: (event: AgentEvent) => void told.push(event) }
  const asks = createAppAsks()
  const replies: AskReply[] = []
  const options = [onceOption("yes", "allow", "Yes"), onceOption("no", "deny", "No")]
  asks.open(store, appAsk("test", { id: "a", title: "", target: "", options, escCloses }), (given) => {
    replies.push(given)
  })
  const taken = [asks.answer("b", reply), asks.answer("a", reply), asks.answer("a", reply)]
  const closed = told.flatMap((event) => (event.type === "ask.close" ? [event.outcome.status] : []))
  return { taken, closed, replies }
}

test("only the option that allows closes an ask of the app as allowed, and each is answered once", () => {
  expect(answered(option("yes"))).toEqual({
    taken: [false, true, false],
    closed: ["allowed"],
    replies: [option("yes")],
  })
  expect(answered(option("no")).closed).toEqual(["denied"])
  expect(answered(option("unknown")).closed).toEqual(["denied"])
  expect(answered(LEFT).closed).toEqual(["denied"])
  expect(answered(LEFT, true).closed).toEqual(["cancelled"])
})
