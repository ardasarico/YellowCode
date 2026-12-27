import { expect, test } from "bun:test"
import { createRoot } from "solid-js"
import type { AgentEvent } from "../agent/events.ts"
import { createSession } from "../session/session.ts"
import { createLimitWait, GO_ON } from "./limit-wait.ts"

const HOUR = 3_600_000

const TURN_END = {
  type: "turn.end" as const,
  error: "limit reached",
  interrupted: false,
  local: false,
  durationMs: 1,
  inputTokens: 0,
  outputTokens: 0,
  tokens: 0,
  sessionCostUsd: null,
  prompts: [],
}

function setup({ on = true } = {}) {
  const store = createSession()
  let clock = Date.now()
  let still: number | null = null
  const sent: string[] = []
  let gaveUp = 0
  let turns = 0
  const wait = createRoot(() =>
    createLimitWait({
      on: () => on,
      session: () => store.state,
      stillOut: () => Promise.resolve(still),
      send: ({ text }) => void sent.push(text),
      gaveUp: () => void gaveUp++,
      now: () => clock,
    }),
  )
  return {
    wait,
    sent,
    gaveUp: () => gaveUp,
    moved: (to: number | null) => (still = to),
    now: () => clock,
    // `old`: read back from a saved session, which the limit is told of anew.
    refuse(text: string, resetsAt: number, { work = false, old = false } = {}) {
      const prompt = `prompt-${++turns}`
      const at = clock
      // Claude Code tells of the limit in a text of its own.
      const answer: AgentEvent[] = [
        { type: "text.start", part: prompt, parent: null, text: "Working", local: !work, quiet: false, at },
        { type: "text.end", part: prompt, text: null, at },
      ]
      const events: AgentEvent[] = [
        { type: "user", prompt, text, images: [], to: null, history: old, cutPoint: true, at },
        ...answer,
        { ...TURN_END, at },
      ]
      const warning = { reached: true, minutes: 300, model: null, resetsAt, status: "rejected", type: "five_hour" }
      if (old) store.prepend(events)
      store.event({ type: "limits", windows: [], warning, at })
      if (!old) for (const event of events) store.event(event)
    },
    async pass(ms: number) {
      clock += ms
      wait.tick()
      await Bun.sleep(0)
    },
  }
}

test("a refused message goes out once, after the reset, also when the reset moved", async () => {
  const one = setup()
  one.refuse("fix it", one.now() + HOUR)
  await one.pass(HOUR - 1000)
  expect(one.sent).toEqual([])
  one.moved(one.now() + HOUR)
  await one.pass(60_000)
  one.moved(null)
  await one.pass(1000)
  expect(one.sent).toEqual([])
  await one.pass(HOUR)
  await one.pass(HOUR)
  expect(one.sent).toEqual(["fix it"])
  one.refuse("and this", one.now() + HOUR, { work: true })
  await one.pass(2 * HOUR)
  expect(one.sent).toEqual(["fix it", GO_ON])
})

test("nothing goes out once it is cancelled, while the setting is off, or for a turn read back from history", async () => {
  const cancelled = setup()
  cancelled.refuse("fix it", cancelled.now() + HOUR)
  cancelled.wait.cancel()
  const off = setup({ on: false })
  off.refuse("fix it", off.now() + HOUR)
  const old = setup()
  old.refuse("fix it", old.now() + HOUR, { old: true })
  for (const one of [cancelled, off, old]) {
    expect(one.wait.waiting()).toBeNull()
    // oxlint-disable-next-line no-await-in-loop
    await one.pass(2 * HOUR)
    expect(one.sent).toEqual([])
  }
})

test("a limit that stays out after its reset is given up after three tries", async () => {
  const one = setup()
  for (let turn = 0; turn < 4; turn++) {
    one.refuse("fix it", one.now() - 1000)
    // oxlint-disable-next-line no-await-in-loop
    await one.pass(HOUR)
  }
  expect(one.sent).toHaveLength(3)
  expect(one.gaveUp()).toBe(1)
  expect(one.wait.waiting()).toBeNull()
})
