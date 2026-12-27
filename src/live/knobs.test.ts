import { expect, test } from "bun:test"
import type { Agent } from "../agent/agent.ts"
import type { ModeRow } from "../agent/lists.ts"
import { createSession } from "../session/session.ts"
import { setKnobs, settings } from "../settings/settings.ts"
import { createKnobs } from "./knobs.ts"
import type { Live } from "./live.ts"

const row = (id: string, kind: ModeRow["kind"]): ModeRow => ({
  id,
  label: id,
  description: "",
  kind,
  cycle: true,
  available: true,
  group: null,
})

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

test("a session that goes on from one keeps the model and effort it was started with, though its agent never told them", () => {
  /* oxlint-disable typescript/no-unsafe-type-assertion */
  // SAFETY: the knobs read no more of a Live than this.
  const runner = { kind: { id: "claude" }, provider: { modes: () => [] as ModeRow[] } } as Live["runner"]
  // SAFETY: as above.
  const live = { runner, store: createSession() } as Live
  /* oxlint-enable typescript/no-unsafe-type-assertion */
  const knobs = createKnobs({
    cwd: process.cwd(),
    live: () => live,
    switcher: () => ({ picked: () => {} }),
    named: false,
    modesOf: () => Promise.resolve([]),
  })
  const effort = settings.effort
  setKnobs({ effort: "low" })
  knobs.started(live, { provider: null, id: "sonnet" })
  expect(knobs.onwards(live)).toMatchObject({ model: { provider: null, id: "sonnet" }, picked: { effort: "low" } })
  setKnobs({ effort })
})

test("a switch before the session said its mode goes by the one it was started in", async () => {
  /* oxlint-disable typescript/no-unsafe-type-assertion */
  // SAFETY: the knobs read no more of a Live than this.
  const runner = { kind: { id: "claude" }, provider: { modes: () => [row("plan", "plan")] } } as Live["runner"]
  // SAFETY: as above.
  const live = { runner, store: createSession({ starting: true }), startMode: "plan" } as Live
  /* oxlint-enable typescript/no-unsafe-type-assertion */
  const knobs = createKnobs({
    cwd: process.cwd(),
    live: () => live,
    switcher: () => ({ picked: () => {} }),
    named: false,
    modesOf: () => Promise.resolve([row("free", "bypass")]),
  })
  expect(await knobs.across(live, "pi")).toMatchObject({ wider: true })
})
