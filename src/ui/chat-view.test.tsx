/* oxlint-disable no-await-in-loop */
import { expect, test } from "bun:test"
import { testRender } from "@opentui/solid"
import { batch, createSignal, getOwner, Show } from "solid-js"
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

type Node = { updatedAt?: number | null; owned?: Node[] | null; sources?: Node[] | null; observers?: Node[] | null }

async function mount() {
  const store = createSession({ starting: true })
  const [themed, setThemed] = createSignal(false)
  let owner: Node | null = null
  const setup = await testRender(
    () => (
      <Show when={themed()}>
        {(() => void (owner = getOwner()))()}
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
  store.event({ type: "ready", at })
  return { store, setup, owner: () => owner }
}

test("rows that come or fold away above the lines the user reads leave them where they are", async () => {
  const { store, setup } = await mount()
  const edits = ["t1", "t2", "t3"].flatMap(edit)
  for (const event of [...user("a"), ...edits, ...text("reply", 30)]) store.event(event)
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

// Every computation and signal that hangs together with `from`.
function graphOf(from: Node | null): Set<Node> {
  const seen = new Set<Node>()
  const next = [from]
  for (let node = next.pop(); node !== undefined; node = next.pop()) {
    if (!node || seen.has(node)) continue
    seen.add(node)
    next.push(...(node.owned ?? []), ...(node.sources ?? []), ...(node.observers ?? []))
  }
  return seen
}

// What runs again for a call's start and for its end in a turn of that many calls: all it reads and all that waits for it.
async function updates(calls: number): Promise<number[]> {
  const { store, setup, owner } = await mount()
  batch(() => {
    for (const event of user("a")) store.event(event)
    for (let index = 0; index < calls; index++)
      for (const event of [...edit(`t${index}`), ...text(`x${index}`, 1)]) store.event(event)
  })
  await setup.renderOnce()
  const counts: number[] = []
  for (const event of edit("last")) {
    const before = new Map([...graphOf(owner())].map((node) => [node, node.updatedAt]))
    store.event(event)
    const again = [...before].filter(([node, updatedAt]) => node.updatedAt !== updatedAt).map(([node]) => node)
    counts.push(again.reduce((sum, node) => sum + (node.sources?.length ?? 0) + (node.observers?.length ?? 0), 0))
    await setup.renderOnce()
  }
  setup.renderer.destroy()
  return counts
}

test("a tool call updates no more in a long turn than in a short one", async () => {
  const short = await updates(20)
  expect(Math.min(...short)).toBeGreaterThan(0)
  expect(await updates(120)).toEqual(short)
})
