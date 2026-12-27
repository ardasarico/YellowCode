import { expect, test } from "bun:test"
import { NO_APPROVALS } from "../agents/pi/agent.ts"
import { CLAUDE_MODES } from "../agents/claude/lists.ts"
import type { SessionEntry } from "../agent/sessions.ts"
import { createSession } from "../session/session.ts"
import { createOpenSession } from "./open-session.ts"

const plan = CLAUDE_MODES.find((mode) => mode.id === "plan")!

// Opens a session of `agent` from one of "claude" in plan mode; what was opened, and what was asked.
async function opened(agent: string, wider: boolean, yes: boolean) {
  const asked: string[] = []
  const went: string[] = []
  const live = { runner: { kind: { id: "claude", name: "Claude Code" } }, store: createSession() }
  const open = createOpenSession({
    live: () => live,
    runnerOf: (ref) => ({ kind: { id: ref.agent, name: "Pi" } }),
    knobs: { across: () => Promise.resolve({ mode: NO_APPROVALS, wider, from: plan }) },
    asks: {
      confirm: (_, ask) => {
        asked.push(ask.title)
        return Promise.resolve(yes)
      },
    },
    switcher: {
      working: () => false,
      open: ({ ref }) => {
        went.push(ref.id)
        return Promise.resolve()
      },
    },
  })
  const entry: SessionEntry = {
    ref: { agent, id: "s1" },
    title: "",
    firstPrompt: "",
    cwd: "/",
    branch: null,
    model: null,
    modified: 0,
  }
  await open(entry)
  return { asked: asked.length, went: went.length }
}

test("a session of a provider that asks less opens on a yes only, and any other without a question", async () => {
  expect(await opened("pi", true, false)).toEqual({ asked: 1, went: 0 })
  expect(await opened("pi", true, true)).toEqual({ asked: 1, went: 1 })
  expect(await opened("pi", false, false)).toEqual({ asked: 0, went: 1 })
  expect(await opened("claude", true, false)).toEqual({ asked: 0, went: 1 })
})
