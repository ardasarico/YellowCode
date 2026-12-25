/* oxlint-disable no-await-in-loop */
import { expect, test } from "bun:test"
import { testRender } from "@opentui/solid"
import { createSignal, Show } from "solid-js"
import type { AgentEvent } from "../agent/events.ts"
import { memoryCaps, memoryKind } from "../session/memory-kind.ts"
import { createSession } from "../session/session.ts"
import { startTheme } from "../theme/theme.ts"
import { App } from "./app.tsx"

const at = 0

const edit = (id: string): AgentEvent[] => [
  { type: "tool.start", id, parent: null, name: "Edit", kind: "edit", title: "Edit", mcp: null, quiet: false, at },
  {
    type: "tool.end",
    id,
    status: "done",
    result: "",
    images: [],
    patch: null,
    created: false,
    content: null,
    unchanged: false,
    exitCode: 0,
    count: null,
    outcome: null,
    background: false,
    task: null,
    files: [],
    at,
  },
]

const text = (part: string, lines: number): AgentEvent[] => [
  {
    type: "text.start",
    part,
    parent: null,
    text: Array.from({ length: lines }, (_, index) => `${part} ${index}`).join("\n\n"),
    local: false,
    quiet: false,
    at,
  },
  { type: "text.end", part, text: null, at },
]

const user = (id: string): AgentEvent[] => [
  { type: "user", prompt: id, text: id, images: [], to: null, history: false, cutPoint: true, at },
  { type: "turn.open", prompts: [id], endedTasks: [], at },
]

const end: AgentEvent = {
  type: "turn.end",
  error: null,
  interrupted: false,
  local: false,
  durationMs: 5,
  inputTokens: 1,
  outputTokens: 1,
  tokens: 2,
  sessionCostUsd: null,
  prompts: [],
  at,
}

test("rows that come or fold away above the lines the user reads leave them where they are", async () => {
  const store = createSession({ starting: true })
  const [themed, setThemed] = createSignal(false)
  const setup = await testRender(
    () => (
      <Show when={themed()}>
        <App
          session={store.state}
          lists={store.lists}
          agent={memoryKind().kind}
          caps={memoryCaps}
          model={() => null}
          workspace={{ cwd: "~/work", branch: null, version: "0.0.0" }}
          replay={null}
          settingsProblem={null}
          provider={{
            commands: () => [],
            blocked: () => false,
            setting: () => null,
            knob: () => null,
            models: () => [],
            modes: () => [],
            skills: () => null,
            settingSources: () => [],
            plan: () => null,
            files: () => Promise.resolve([]),
          }}
          sessions={{ list: () => Promise.resolve({ entries: [], names: null }), open: () => {} }}
          onTitle={() => {}}
          onSubmit={() => true}
          onAnswer={() => {}}
          onQuit={() => {}}
        />
      </Show>
    ),
    { width: 80, height: 24 },
  )
  startTheme(setup.renderer.nativeScene, "terminal")
  setup.renderer.triggerNotification = () => false
  setThemed(true)
  const edits = ["t1", "t2", "t3"].flatMap(edit)
  for (const event of [{ type: "ready", at } as const, ...user("a"), ...edits, ...text("reply", 30)]) store.event(event)
  await setup.renderOnce()
  for (let step = 0; step < 4; step++) {
    await setup.mockMouse.scroll(30, 8, "up")
    await setup.renderOnce()
  }
  const view = () => setup.captureCharFrame().split("\n").slice(0, 15).join("\n")
  const before = view()
  expect(before).toContain("reply 1")

  store.event(end)
  await setup.renderOnce()
  expect(view()).toBe(before)

  store.prepend([...user("z"), ...text("earlier", 20), end])
  await setup.renderOnce()
  expect(view()).toBe(before)
  await setup.renderOnce()
  expect(view()).toBe(before)
  setup.renderer.destroy()
})
