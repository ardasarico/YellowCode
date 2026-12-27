import { expect, test } from "bun:test"
import { type Ask, type AskReply, onceOption } from "../agent/ask.ts"
import type { AgentEvent } from "../agent/events.ts"
import { peerAsk } from "../peers/ask.ts"
import { type AskingChild, childAsks } from "./asks.ts"

const edit = (id: string): Ask => ({
  ...peerAsk("x", { from: { id: "", title: "", agent: "" }, to: "", broadcast: false, text: "", images: [] }),
  id,
  call: "tool-1",
  tool: { name: "edit", kind: "edit", mcp: null },
  title: "edit",
  target: "src/a.ts",
  writes: ["src/a.ts"],
  options: [
    ...peerAsk("x", { from: { id: "", title: "", agent: "" }, to: "", broadcast: false, text: "", images: [] }).options,
    {
      id: "always",
      effect: "allow",
      lasts: "project",
      label: null,
      subject: null,
      note: false,
      endsTurn: false,
      mode: null,
    },
  ],
})

const setup = () => {
  const events: AgentEvent[] = []
  const answered: [string, AskReply][] = []
  const child: AskingChild = {
    id: "c1",
    name: "worker",
    provider: "opencode",
    readOnly: false,
    agent: { answer: (ask, reply) => Promise.resolve(void answered.push([ask, reply])) },
  }
  return { events, answered, child, asks: childAsks({ event: (event) => events.push(event) }) }
}

test("a child's ask opens, is answered and closes in the parent", () => {
  const { events, answered, child, asks } = setup()
  const ask = edit("a1")
  expect(asks.take(child, { type: "ask.open", ask, at: 1 })).toBe(true)
  const opened = events[0]
  if (opened?.type !== "ask.open") throw new Error("no ask")
  expect(opened.ask).toMatchObject({ id: "child-c1-a1", title: "worker · opencode wants to edit src/a.ts", call: null })
  expect(opened.ask.options).toEqual(ask.options.filter((option) => option.lasts !== "project"))
  expect(ask.options.some((option) => option.lasts === "project")).toBe(true)

  const reply: AskReply = { type: "option", option: "always", note: null }
  expect(asks.answer("child-c1-a1", reply)).toBe(true)
  expect(answered).toEqual([["a1", reply]])
  expect(asks.answer("a1", reply)).toBe(false)

  expect(asks.take(child, { type: "ask.close", id: "a1", outcome: { status: "allowed" }, at: 2 })).toBe(true)
  expect(events[1]).toMatchObject({ type: "ask.close", id: "child-c1-a1", outcome: { status: "allowed" } })
  expect(asks.take(child, { type: "todos", items: [], at: 3 })).toBe(false)
})

test("a yes that moves the child past a session that asks is not offered, as the child would be stopped for it", () => {
  const { child } = setup()
  const grant = { type: "setMode", mode: "acceptEdits", destination: "session" }
  const edits = { ...onceOption("always-0", "allow", ""), lasts: "session" as const, subject: "edits", grant }
  const ask: Ask = { ...edit("a1"), options: [onceOption("yes", "allow", "Yes"), edits] }
  const offered = (free: boolean) => {
    const events: AgentEvent[] = []
    childAsks({ event: (event) => events.push(event) }, () => free).take(child, { type: "ask.open", ask, at: 1 })
    return events.flatMap((event) => (event.type === "ask.open" ? event.ask.options.map(({ id }) => id) : []))
  }
  expect(offered(false)).toEqual(["yes"])
  expect(offered(true)).toEqual(["yes", "always-0"])
})

test("a child's plan says whose it is, as its view shows no title", () => {
  const { events, child, asks } = setup()
  asks.take(child, { type: "ask.open", ask: { ...edit("a1"), kind: "plan" }, at: 1 })
  expect(events[0]).toMatchObject({ ask: { from: "worker · opencode" } })
})

test("a child that ends with an ask open closes the parent's copy", () => {
  const { events, child, asks } = setup()
  asks.take(child, { type: "ask.open", ask: edit("a1"), at: 1 })
  asks.end("c1")
  asks.end("c1")
  expect(events.slice(1)).toMatchObject([{ type: "ask.close", id: "child-c1-a1", outcome: { status: "cancelled" } }])
  expect(asks.answer("child-c1-a1", { type: "declined", chat: false })).toBe(false)
})

test("under a parent that runs without asks, a child's web fetch is allowed and only its edits reach the user", async () => {
  const events: AgentEvent[] = []
  const answered: [string, AskReply][] = []
  const child: AskingChild = {
    id: "c1",
    name: "researcher",
    provider: "Claude Code",
    readOnly: false,
    agent: { answer: (ask, reply) => Promise.resolve(void answered.push([ask, reply])) },
  }
  const asks = childAsks({ event: (event) => events.push(event) }, () => true)
  const fetch: Ask = { ...edit("a1"), tool: { name: "WebFetch", kind: "fetch", mcp: null }, writes: [] }
  expect(asks.take(child, { type: "ask.open", ask: fetch, at: 1 })).toBe(true)
  expect(asks.take(child, { type: "ask.open", ask: edit("a2"), at: 2 })).toBe(true)
  await Promise.resolve()
  expect(answered).toEqual([
    [
      "a1",
      {
        type: "option",
        option: fetch.options.find((o) => o.effect === "allow" && o.lasts === "once")?.id ?? "",
        note: null,
      },
    ],
  ])
  expect(events).toMatchObject([{ type: "ask.open", ask: { id: "child-c1-a2" } }])
})

test("a read-only child's edit, command and plan are refused without the user, and its other asks are not", async () => {
  const { events, answered, child, asks } = setup()
  const reader = { ...child, readOnly: true }
  const no = { ...onceOption("no", "deny", "No"), note: true }
  const options = [onceOption("yes", "allow", "Yes"), { ...no, id: "stop", endsTurn: true }, no]
  const shell: Ask = { ...edit("a2"), tool: { name: "Bash", kind: "shell", mcp: null }, target: "touch x", writes: [] }
  const plan: Ask = { ...edit("a3"), kind: "plan", tool: { name: "ExitPlanMode", kind: "plan", mcp: null }, writes: [] }
  const mcp: Ask = { ...edit("a4"), tool: { name: "db", kind: "mcp", mcp: null }, writes: [] }
  for (const ask of [edit("a0"), edit("a1"), shell, plan, mcp])
    asks.take(reader, { type: "ask.open", ask: { ...ask, options }, at: 1 })
  // Not before the event is through: Claude Code answers from the store it then stands in.
  expect(answered).toEqual([])
  await Promise.resolve()
  expect(answered.map(([id]) => id)).toEqual(["a0", "a1", "a2", "a3"])
  for (const [, reply] of answered) {
    expect(reply).toMatchObject({ option: "no" })
    expect(reply.type === "option" && reply.note).toContain("read-only")
  }
  expect(events.map((event) => (event.type === "notice" ? event.text : event.type))).toEqual([
    "worker tried to change a file and was refused",
    "worker tried to run a command and was refused",
    "worker tried to start its plan and was refused",
    "ask.open",
  ])

  asks.answer("child-c1-a4", { type: "option", option: "no", note: null })
  const asked = ["edit src/a.ts", "edit src/a.ts", "run touch x", "start its plan"]
  expect(asks.turnedDown("c1")).toEqual({ user: ["use db: src/a.ts"], readOnly: asked })
  expect(asks.turnedDown("c1")).toEqual({ user: [], readOnly: [] })
})

test("a read-only child runs no command through a tool of another kind", () => {
  const { events, child, asks } = setup()
  const monitor: Ask = { ...edit("a1"), tool: { name: "Monitor", kind: "other", mcp: null }, writes: [] }
  asks.take({ ...child, readOnly: true }, { type: "ask.open", ask: monitor, at: 1 })
  expect(events).toMatchObject([{ type: "notice", text: "worker tried to run a command and was refused" }])
})
