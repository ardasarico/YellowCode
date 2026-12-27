import { expect, test } from "bun:test"
import type { Agent, Prompt } from "../agent/agent.ts"
import type { AgentEvent } from "../agent/events.ts"
import { commandRow } from "../agent/lists.ts"
import { createSession } from "../session/session.ts"
import type { Live } from "./live.ts"
import { createSends } from "./send.ts"

const settle = () => Bun.sleep(20)

const TURN_END: AgentEvent = {
  at: 0,
  type: "turn.end",
  error: null,
  interrupted: false,
  local: false,
  durationMs: 0,
  inputTokens: 0,
  outputTokens: 0,
  tokens: 0,
  sessionCostUsd: null,
  prompts: [],
}

// A session with two answered prompts, rewound to before the second: what sends go through, with a fake agent.
function rewound({
  takesShells = false,
  clears = false,
  cleared = (_typed: string) => {},
  chatWithCommand = false,
  takesCommands = false,
} = {}) {
  const store = createSession()
  const sent: Prompt[] = []
  const agent: Pick<Agent, "session" | "send"> & { caps: { queue: boolean; chatWithCommand: boolean } } = {
    session: { agent: "claude", id: "s1" },
    caps: { queue: true, chatWithCommand },
    send: (prompt) => {
      sent.push(prompt)
      return Promise.resolve({ ok: true, note: null })
    },
  }
  /* oxlint-disable typescript/no-unsafe-type-assertion */
  // SAFETY: the sends read no more of a Live than this.
  const live = { runner: { takesShells, clears, takesCommands }, agent, store, hooks: {} } as Live
  /* oxlint-enable typescript/no-unsafe-type-assertion */
  let released = 0
  const sends = createSends({
    cwd: "/",
    live: () => live,
    switcher: { active: () => false, after: () => {}, withdraw: () => false },
    capture: () => null,
    releaseRewind: () => (released += 1),
    noticeRewind: () => {},
    restartOptions: () => ({ mode: null, defaultMode: null, thinking: false }),
    cleared,
  })
  for (const text of ["one", "two"]) {
    store.event({ type: "user", prompt: text, text, images: [], to: null, history: true, cutPoint: true, at: 0 })
    store.event({ type: "text.start", part: text, parent: null, text, local: false, quiet: false, at: 0 })
    store.event({ type: "text.end", part: text, text: null, at: 0 })
    store.event(TURN_END)
  }
  const promptAt = (text: string) =>
    store.state.items.find((id) => {
      const item = store.state.byId[id]
      return item?.kind === "user" && item.text === text
    }) ?? ""
  const second = promptAt("two")
  const first = promptAt("one")
  store.rewind({ userId: second, prompts: 1, files: [], keptFiles: false })
  const post = (text: string, about?: string) => {
    let lost = false
    sends.post({ text, images: [], to: null }, () => (lost = true), about)
    return () => lost
  }
  const type = (text: string) => sends.send({ text, images: [], to: null }, () => {})
  const texts = () => sent.map((prompt) => prompt.text)
  return { live, store, sends, sent, post, type, texts, first, second, released: () => released }
}

test("what comes by itself while a rewind is open ends nothing, and follows the user's message once, in order", async () => {
  const { store, post, type, texts, sent, first, second, released } = rewound()
  post("subagent of a kept turn", first)
  post("subagent of the undone turn", second)
  post("another session's message")
  await settle()
  expect(texts()).toEqual([])
  expect(store.state.rewound).not.toBeNull()
  expect(store.state.items).toContain(second)
  expect(released()).toBe(0)

  type("go on differently")
  await settle()
  expect(texts()).toEqual(["go on differently", "subagent of a kept turn", "another session's message"])
  expect(sent.slice(1).map((prompt) => prompt.delivery)).toEqual(["queue", "queue"])
  // The undone turn's work stays out, also when it only finishes now.
  post("late subagent of the undone turn", second)
  type("more")
  await settle()
  expect(texts().slice(3)).toEqual(["more"])
})

test("a redo sends what waited, the undone turn's work too", async () => {
  const { store, sends, post, texts, second } = rewound()
  post("subagent of the turn", second)
  post("another session's message")
  await settle()
  store.redo()
  sends.redone()
  await settle()
  expect(texts()).toEqual(["subagent of the turn", "another session's message"])
})

test("a `!` command an idle claude would read waits too, and goes once", async () => {
  for (const redo of [false, true]) {
    const { store, sends, type, sent, texts, released } = rewound({ takesShells: true })
    sends.runShellCommand(store, "echo from-the-shell", false)
    // oxlint-disable-next-line no-await-in-loop -- one session at a time
    await Bun.sleep(300)
    expect(sent).toEqual([])
    expect(released()).toBe(0)
    if (redo) {
      store.redo()
      sends.redone()
    } else type("next")
    // oxlint-disable-next-line no-await-in-loop
    await settle()
    expect(texts()).toEqual([redo ? "" : "next"])
    expect(sent[0]?.shells.map((shell) => shell.output.trim())).toEqual(["from-the-shell"])
  }
})

test("claude's /clear takes the turns, and what came out of them, with it", async () => {
  const { post, type, texts, first } = rewound({ clears: true })
  post("subagent of a turn", first)
  post("another session's message")
  type("/clear")
  await settle()
  expect(texts()).toEqual(["/clear", "another session's message"])
})

test("a /clear that a claude carries out itself is told, so the start's questions are asked again", async () => {
  const told: string[] = []
  const { type } = rewound({ clears: true, cleared: (text) => told.push(text) })
  type("/clear")
  type("hello")
  await settle()
  expect(told).toEqual(["/clear"])
})

test("what a session carries goes out once with the first message, and not after a /clear", async () => {
  for (const clear of [false, true]) {
    const { store, sends, sent, type } = rewound()
    sends.carry({ store, handoff: { textFor: () => "the copy's note", images: [] } })
    if (clear) store.event({ type: "reset", at: 0 })
    type("hello")
    // oxlint-disable-next-line no-await-in-loop
    await settle()
    expect(sent[0]?.context?.includes("the copy's note") ?? false).toBe(!clear)
    type("more")
    // oxlint-disable-next-line no-await-in-loop
    await settle()
    expect(sent[1]?.context ?? "").not.toContain("the copy's note")
  }
})

test("a command takes what the session carries along where the agent can, and a path is no command", async () => {
  const commands = ["fix", "compact"].map((name) => commandRow(name, ""))
  const taken = async (chatWithCommand: boolean, typed: string[], takesCommands = false) => {
    const { store, sends, sent, type } = rewound({ chatWithCommand, takesCommands })
    if (!takesCommands) store.event({ type: "lists", lists: { commands }, at: 0 })
    sends.carry({ store, handoff: { textFor: () => "the older chat", images: [] } })
    for (const text of typed) type(text)
    await settle()
    return sent.map((prompt) => prompt.context !== null)
  }
  expect(await taken(true, ["/compact", "/fix 12", "more"])).toEqual([false, true, false])
  expect(await taken(true, ["/clear", "/fix 12", "more"], true)).toEqual([false, true, false])
  expect(await taken(false, ["/fix 12", "/tmp/a.ts is broken"])).toEqual([false, true])
  expect(await taken(false, ["/no-such-command"])).toEqual([true])
})

test("a rewind to the first prompt after a switch gives the agent the moved chat again", async () => {
  for (const carried of [false, true]) {
    const { store, sent, type, live, first } = rewound()
    store.redo()
    store.moveIn({
      ids: ["moved-0"],
      byId: { "moved-0": { kind: "user", id: "moved-0", text: "the cat is Tekir", images: [], to: null, queue: null } },
    })
    live.goBack = () => Promise.resolve({ ok: true, carried })
    store.rewind({ userId: first, prompts: 2, files: [], keptFiles: false })
    type("again")
    // oxlint-disable-next-line no-await-in-loop
    await settle()
    expect(sent[0]?.context?.includes("the cat is Tekir") ?? false).toBe(!carried)
    type("more")
    // oxlint-disable-next-line no-await-in-loop
    await settle()
    expect(sent[1]?.context ?? "").not.toContain("Tekir")
  }
})
