import { testRender, useRenderer } from "@opentui/solid"
import { expect, test } from "bun:test"
import { createSignal } from "solid-js"
import { onceOption } from "../agent/ask.ts"
import type { Ask } from "../agent/ask.ts"
import type { ModEvents } from "../mods/api.ts"
import { addListener } from "../mods/registry.ts"
import { createSession, type SessionStore } from "../session/session.ts"
import { useModEvents } from "./mod-events.ts"

const settle = () => new Promise((resolve) => setTimeout(resolve, 20))

const ask: Ask = {
  id: "ask-1",
  kind: "permission",
  call: "call-1",
  tool: { name: "mcp__mod-dice__roll", kind: "mcp", mcp: { server: "mod-dice", tool: "roll" } },
  title: "Roll a die",
  input: {},
  target: "secret text",
  preview: null,
  writes: [],
  detail: "",
  reason: "",
  options: [onceOption("yes", "allow", "Yes"), onceOption("no", "deny", "No")],
  questions: null,
  plan: null,
  defaultNo: false,
  safety: false,
  by: null,
  own: null,
}

const info = (id: string) => ({
  type: "info" as const,
  info: {
    id,
    model: { provider: "memory", id: "m" },
    mode: "default",
    cwd: "/work",
    version: "1",
    tools: [],
    mcpServers: [],
    skills: [],
    commands: [],
    subagents: [],
    plugins: [],
    authSource: "none",
  },
  at: 0,
})

function turn(store: SessionStore, prompt: string, durationMs: number, error: string | null = null): void {
  const sent = { prompt, text: "go", images: [], to: null, history: false, cutPoint: true }
  store.event({ type: "user", ...sent, at: 0 })
  store.event({ type: "turn.open", prompts: [prompt], endedTasks: [], at: 0 })
  const counts = { durationMs, inputTokens: 0, outputTokens: 0, tokens: 0, sessionCostUsd: null }
  store.event({ type: "turn.end", error, interrupted: false, local: false, ...counts, prompts: [], at: 0 })
}

test("mods hear once of an ask, with no word of what it is about, of a turn's end with its length, and of another session", async () => {
  const heard: unknown[] = []
  const hear = (event: keyof ModEvents) => addListener("m", event, (data) => heard.push([event, data]))
  const stop = [hear("ask-opened"), hear("turn-end"), hear("session-changed")]
  const first = createSession()
  const second = createSession()
  const [store, show] = createSignal(first)
  const Events = () => {
    useModEvents(
      useRenderer(),
      () => store().state,
      () => null,
    )
    return null
  }
  const setup = await testRender(() => <Events />)
  first.event(info("one"))
  first.event({
    type: "tool.start",
    id: "call-1",
    parent: null,
    name: "mcp__mod-dice__roll",
    kind: "mcp",
    title: "roll",
    mcp: { server: "mod-dice", tool: "roll" },
    quiet: false,
    at: 0,
  })
  first.event({ type: "ask.open", ask, at: 0 })
  await settle()
  const tool = { name: "roll", server: "mod-dice", kind: "mcp", rawName: "mcp__mod-dice__roll" }
  expect(heard).toEqual([["ask-opened", { id: "ask-1", kind: "permission", tool }]])

  second.event(info("two"))
  show(second)
  await settle()
  show(first)
  await settle()
  expect(heard.slice(1)).toEqual([
    ["session-changed", { id: "two" }],
    ["session-changed", { id: "one" }],
  ])

  heard.length = 0
  show(second)
  turn(second, "p1", 5000)
  await settle()
  turn(second, "p2", 7000, "no network")
  await settle()
  expect(heard.slice(1)).toEqual([
    ["turn-end", { error: null, interrupted: false, durationMs: 5000, by: "user" }],
    ["turn-end", { error: "no network", interrupted: false, durationMs: 7000, by: "user" }],
  ])
  setup.renderer.destroy()
  for (const step of stop) step()
})
