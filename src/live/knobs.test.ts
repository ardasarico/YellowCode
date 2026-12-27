import { expect, test } from "bun:test"
import type { Agent } from "../agent/agent.ts"
import { createSession } from "../session/session.ts"
import { createKnobs } from "./knobs.ts"
import type { Live } from "./live.ts"

// Claude tells no model events, so what the project remembers from the first message is what the knobs say runs.
test("the model picked in a session is the one it runs, not the one it was started on", async () => {
  const agent: Pick<Agent, "setModel"> = { setModel: () => Promise.resolve({ ok: true, note: null }) }
  /* oxlint-disable typescript/no-unsafe-type-assertion */
  // SAFETY: the knobs read no more of a Live than this.
  const runner = { kind: { id: "claude" } } as Live["runner"]
  // SAFETY: as above.
  const live = { runner, agent, store: createSession() } as Live
  /* oxlint-enable typescript/no-unsafe-type-assertion */
  const knobs = createKnobs({
    cwd: process.cwd(),
    live: () => live,
    switcher: () => ({ picked: () => {} }),
    named: false,
    modesOf: () => Promise.resolve([]),
  })
  knobs.started(live, { provider: null, id: "claude-sonnet-5-6" })
  await knobs.actions.setModel({ provider: null, id: "opus" })
  expect(knobs.modelOf(live)).toEqual({ provider: null, id: "opus" })
})
