import { expect, test } from "bun:test"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { withoutHandoff } from "../../session/handoff.ts"
import { createSession } from "../../session/session.ts"
import { acpKind } from "./agent.ts"
import { recorded } from "./fixture.ts"
import { historyEvents, pastOf } from "./history.ts"
import { identify, type Kept, keyFor, type Past, pointOf, sharedWith, writeKept } from "./kept.ts"
import { COPILOT } from "./profiles/copilot.ts"
import { FX } from "./profiles/fx.ts"
import { GROK } from "./profiles/grok.ts"

const NONE: Kept = { binds: null, hidden: false, prompts: [] }

test.each([
  ["copilot", COPILOT],
  ["grok", GROK],
  ["fx", FX],
])("%s gives a session back as the chat it was", (_, profile) => {
  const { updates, session } = recorded(profile, "sessions", "session/load")
  const text = "Which colour is this image? Answer with one word."
  const kept: Kept = { binds: null, hidden: false, prompts: [[keyFor(text, []), "prompt-1"]] }
  const store = createSession({ starting: true })
  store.prepend(historyEvents(profile, updates, session, kept, "<root>/project"))
  const items = store.state.items.flatMap((id) => store.state.byId[id] ?? [])
  const [user] = items
  expect(user).toMatchObject({ kind: "user", text, uuid: "prompt-1" })
  expect(items.findLast((item) => item.kind === "text")).toMatchObject({ markdown: "Red", streaming: false })
  // Copilot leaves the images of old prompts out.
  expect(user?.kind === "user" && user.images.length).toBe(profile === COPILOT ? 0 : 1)
  expect(pastOf(profile, updates, session, NONE).map(({ id }) => id)).toEqual([`${profile.id}-prompt-0`])
})

const pastWith = (texts: string[]): Past[] => identify("a", texts, NONE)

test("the same text twice is two prompts, each with its own id", () => {
  const first = keyFor("go on", [])
  const past = pastWith(["go on", "other", "go on"])
  expect(past.map(({ key }) => key)).toEqual([first, keyFor("other", []), keyFor("go on", past.slice(0, 2))])
  const prompts = past.map(({ key }, index): [string, string] => [key, `p${index}`])
  expect(
    identify("a", ["go on", "other", " go  on "], { binds: null, hidden: false, prompts }).map(({ id }) => id),
  ).toEqual(["p0", "p1", "p2"])
})

const of = (...ids: string[]): Kept => ({ ...NONE, prompts: ids.map((id) => [id, id]) })

test("a copy and its original know which prompts they share, so a delete leaves those backups", () => {
  const dir = mkdtempSync(join(tmpdir(), "acp-kept-"))
  writeKept("original", of("p1", "p2"), dir)
  writeKept("copy", of("p1", "p3"), dir)
  expect([...sharedWith("original", new Set(["p1", "p2"]), dir)]).toEqual(["p1"])
  expect([...sharedWith("copy", new Set(["p1", "p3"]), dir)]).toEqual(["p1"])
  expect(typeof acpKind(GROK).remove?.shared).toBe("function")
})

test("a prompt is found among the agent's points, past the commands it leaves out and prompts from elsewhere", () => {
  const past = pastWith(["go on", "/compact", "a long message that the preview cuts", "go on"])
  const points = ["go on", "typed elsewhere", "a long message that…", "go on"].map((preview, index) => ({
    index,
    preview,
  }))
  expect(past.map(({ id }) => pointOf(id, past, points))).toEqual([0, null, 2, 3])
  expect(pointOf("a-prompt-0", past, [])).toBeNull()
})

test("what went ahead of a message is no part of it as it is read back", () => {
  const { updates, session } = recorded(COPILOT, "sessions", "session/load")
  const texts = pastOf(COPILOT, updates, session, NONE).map(({ text }) => withoutHandoff(text))
  expect(texts).toEqual(["Which colour is this image? Answer with one word."])
})
