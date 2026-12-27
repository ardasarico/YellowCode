import { afterAll, afterEach, beforeAll, expect, test } from "bun:test"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { testRender } from "@opentui/solid"
import { createSignal, Show } from "solid-js"
import type { Ask as AgentAsk, AskReply } from "../agent/ask.ts"
import type { Capabilities } from "../agent/capabilities.ts"
import type { ModeRow } from "../agent/lists.ts"
import { CLAUDE_MODES } from "../agents/claude/lists.ts"
import { withOwnCommands } from "../input/commands.ts"
import { setEditorHost } from "../input/editor.ts"
import type { InputProvider } from "../input/provider.ts"
import { memoryCaps, memoryKind } from "../agent/memory-kind.ts"
import { createSession, type SessionStore } from "../session/session.ts"
import { initSettings } from "../settings/settings.ts"
import { DEFAULT_SETTINGS } from "../settings/settings-file.ts"
import type { Ask } from "../session/types.ts"
import { folderAsk } from "../trust/ask.ts"
import { startTheme } from "../theme/theme.ts"
import { App, type Message } from "./app.tsx"
import { pass } from "./ask/test-clock.ts"
import type { KnobActions } from "./models.ts"

const OPENCODE_MODES: ModeRow[] = [
  { id: "build", label: "build", description: "", kind: "auto", cycle: true, available: true, group: null },
  { id: "plan", label: "plan", description: "", kind: "plan", cycle: true, available: true, group: null },
]

const providerOf = (modes: ModeRow[]): InputProvider => ({
  commands: () => withOwnCommands([]),
  blocked: () => false,
  setting: () => null,
  knob: () => null,
  models: () => [],
  modes: () => modes,
  skills: () => null,
  settingSources: () => [],
  plan: () => null,
  files: () => Promise.resolve([]),
})

const settle = () => new Promise((resolve) => setTimeout(resolve, 50))
const ok = () => Promise.resolve({ ok: true as const, note: null })

// The app as index.tsx runs it: a plan reported without an ask is settled in the store, any other answer goes to the
// agent.
async function render(store: SessionStore, caps: Capabilities, modes: ModeRow[]) {
  const picked: string[] = []
  const sent: Message[] = []
  const answered: [Ask, AskReply][] = []
  const knobs: KnobActions = {
    setMode: (mode) => {
      picked.push(mode)
      return ok()
    },
    setModel: ok,
    setEffort: ok,
    setExtraEffort: ok,
    setThinking: ok,
  }
  const [themed, setThemed] = createSignal(false)
  const kind = memoryKind("agent", "Agent").kind
  const setup = await testRender(
    () => (
      <Show when={themed()}>
        <App
          session={store.state}
          lists={store.lists}
          agent={kind}
          caps={caps}
          model={() => null}
          workspace={{ cwd: "~/work", branch: null, version: "0.0.0" }}
          replay={null}
          settingsProblem={null}
          provider={providerOf(modes)}
          sessions={{ list: () => Promise.resolve({ entries: [], names: null }), open: () => {} }}
          knobs={knobs}
          onSubmit={(message) => {
            sent.push(message)
            return true
          }}
          onAnswer={(ask, reply) => {
            if (ask.ownPlan) store.settlePlan(ask.requestId, reply)
            else {
              answered.push([ask, reply])
              store.event({ type: "ask.close", id: ask.requestId, outcome: { status: "cancelled" }, at: 4 })
            }
          }}
          onInterrupt={() => {}}
          onQuit={() => {}}
        />
      </Show>
    ),
    { width: 100, height: 30 },
  )
  startTheme(setup.renderer.nativeScene, "terminal")
  setThemed(true)
  const screen = async () => {
    await settle()
    await setup.renderOnce()
    return setup.captureCharFrame()
  }
  return { setup, screen, picked, sent, answered }
}

// The test renderer cannot notify.
beforeAll(() => initSettings({ ...DEFAULT_SETTINGS, notifications: "off" }))
afterAll(() => initSettings(DEFAULT_SETTINGS))

// A band takes no answer in its first half second.
const wait = () => pass(1000)
// The next test's Enter is no second press of this one's.
afterEach(wait)

// A session in plan mode after its first turn, so the chat shows in place of the welcome screen.
function planning(): SessionStore {
  const store = createSession({ starting: false })
  const prompt = "prompt-1"
  store.event({
    type: "user",
    prompt,
    text: "plan a flag",
    images: [],
    to: null,
    history: false,
    cutPoint: true,
    at: 1,
  })
  store.event({ type: "turn.open", prompts: [prompt], endedTasks: [], at: 1 })
  store.event({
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
    at: 2,
  })
  store.event({ type: "mode", mode: "plan", at: 2 })
  return store
}

const asks = (store: SessionStore) =>
  store.state.items.flatMap((id) => {
    const item = store.state.byId[id]
    return item?.kind === "ask" ? [item] : []
  })

const option = (id: string, effect: "allow" | "deny") => ({
  id,
  effect,
  lasts: "once" as const,
  label: null,
  subject: null,
  note: false,
  endsTurn: false,
  mode: null,
})

const planAsk: AgentAsk = {
  id: "ask-1",
  kind: "plan",
  call: "tool-1",
  tool: { name: "ExitPlanMode", kind: "plan", mcp: null },
  title: "ExitPlanMode",
  input: {},
  target: "",
  preview: null,
  writes: [],
  detail: "",
  reason: "",
  options: [option("yes", "allow"), option("no", "deny")],
  questions: null,
  plan: { text: "1. Add the flag", path: null },
  defaultNo: false,
  safety: false,
  by: null,
  own: null,
}

test("a plan the agent reported shows the band, and Yes, start switches to build and sends the start message", async () => {
  const store = planning()
  const { setup, screen, picked, sent } = await render(store, { ...memoryCaps, planSignal: "file" }, OPENCODE_MODES)
  try {
    expect(await screen()).toContain("shift+tab build to start")
    store.event({ type: "plan", text: "1. Add the flag", path: "/home/.opencode/plan/a.md", next: "build", at: 3 })
    const band = await screen()
    expect(band).toContain("Ready to code?")
    expect(band).toContain("1. Add the flag")
    wait()
    setup.mockInput.pressEnter()
    await screen()
    expect(picked).toEqual(["build"])
    expect(sent.map((message) => message.text)).toEqual(["Implement the plan."])
    expect(asks(store)).toMatchObject([{ ownPlan: { next: "build" }, status: "allowed" }])
  } finally {
    setup.renderer.destroy()
  }
})

test("a plan changed in the editor is the one that starts", async () => {
  const folder = mkdtempSync(join(tmpdir(), "yellowcode-plan-test-"))
  const visual = process.env["VISUAL"]
  // An editor with a window by its name, which waits and leaves the terminal alone.
  writeFileSync(join(folder, "zed"), '#!/bin/sh\nfor file; do :; done\necho "2. Test it" >> "$file"\n', { mode: 0o755 })
  process.env["VISUAL"] = join(folder, "zed")
  const store = planning()
  const { setup, screen, sent } = await render(store, { ...memoryCaps, planSignal: "file" }, OPENCODE_MODES)
  try {
    setEditorHost(setup.renderer)
    store.event({ type: "plan", text: "1. Add the flag", path: null, next: "build", at: 3 })
    expect(await screen()).toContain("ctrl+g edit")
    setup.mockInput.pressKey("g", { ctrl: true })
    let band = ""
    for (let tries = 0; tries < 40 && !band.includes("changed by you"); tries++) {
      // oxlint-disable-next-line no-await-in-loop -- waits for the editor to close
      band = await screen()
    }
    expect(band).toContain("2. Test it")
    wait()
    setup.mockInput.pressEnter()
    await screen()
    expect(sent.map((message) => message.text)).toEqual([
      "I changed the plan. Implement this version of it:\n\n1. Add the flag\n2. Test it",
    ])
  } finally {
    if (visual === undefined) delete process.env["VISUAL"]
    else process.env["VISUAL"] = visual
    setup.renderer.destroy()
    rmSync(folder, { recursive: true, force: true })
  }
})

test("Keep planning after an edit sends the edited plan to the agent", async () => {
  const folder = mkdtempSync(join(tmpdir(), "yellowcode-plan-test-"))
  const visual = process.env["VISUAL"]
  writeFileSync(join(folder, "zed"), '#!/bin/sh\nfor file; do :; done\necho "2. Test it" >> "$file"\n', { mode: 0o755 })
  process.env["VISUAL"] = join(folder, "zed")
  const store = planning()
  const caps = { ...memoryCaps, planSignal: "ask" as const }
  const { setup, screen, answered } = await render(store, caps, CLAUDE_MODES)
  const ask: AgentAsk = { ...planAsk, options: [option("yes", "allow"), { ...option("no", "deny"), note: true }] }
  try {
    setEditorHost(setup.renderer)
    store.event({ type: "ask.open", ask, at: 3 })
    await screen()
    setup.mockInput.pressKey("g", { ctrl: true })
    let band = ""
    for (let tries = 0; tries < 40 && !band.includes("changed by you"); tries++) {
      // oxlint-disable-next-line no-await-in-loop -- waits for the editor to close
      band = await screen()
    }
    wait()
    setup.mockInput.pressKey("ESCAPE")
    await Bun.sleep(100)
    await screen()
    expect(answered.map(([, reply]) => reply)).toMatchObject([
      { option: "no", note: "I edited the plan. Keep planning from this version:\n\n1. Add the flag\n2. Test it" },
    ])
  } finally {
    if (visual === undefined) delete process.env["VISUAL"]
    else process.env["VISUAL"] = visual
    setup.renderer.destroy()
    rmSync(folder, { recursive: true, force: true })
  }
})

test("Keep planning on a reported plan closes the band and sends nothing, since there is no ask for a note", async () => {
  const store = planning()
  const { setup, screen, picked, sent } = await render(store, { ...memoryCaps, planSignal: "file" }, OPENCODE_MODES)
  try {
    store.event({ type: "plan", text: "1. Add the flag", path: "/home/.opencode/plan/a.md", next: "build", at: 3 })
    await screen()
    wait()
    setup.mockInput.pressKey("2")
    // A digit waits a moment for more text.
    await Bun.sleep(450)
    const after = await screen()
    expect(after).not.toContain("Ready to code?")
    expect(picked).toEqual([])
    expect(sent).toEqual([])
    expect(asks(store)).toMatchObject([{ status: "denied" }])
  } finally {
    setup.renderer.destroy()
  }
})

test("Claude's plan ask goes to the agent as before, and its plan mode keeps the plain hint", async () => {
  const store = planning()
  const caps = { ...memoryCaps, planSignal: "ask" as const }
  const { setup, screen, picked, sent, answered } = await render(store, caps, CLAUDE_MODES)
  const ask = planAsk
  try {
    const hint = await screen()
    expect(hint).toContain("shift+tab mode")
    expect(hint).not.toContain("to start")
    store.event({ type: "ask.open", ask, at: 3 })
    expect(await screen()).toContain("Ready to code?")
    wait()
    setup.mockInput.pressEnter()
    await screen()
    expect(answered.map(([asked, reply]) => [asked.requestId, reply])).toEqual([
      ["ask-1", { type: "option", option: "yes", note: null }],
    ])
    expect(picked).toEqual([])
    expect(sent).toEqual([])
  } finally {
    setup.renderer.destroy()
  }
})

test("a subagent's plan names it, and its Yes leaves the session's mode alone", async () => {
  const store = planning()
  const caps = { ...memoryCaps, planSignal: "ask" as const }
  const { setup, screen, picked } = await render(store, caps, CLAUDE_MODES)
  const ask: AgentAsk = {
    id: "child-1",
    kind: "plan",
    call: null,
    tool: { name: "ExitPlanMode", kind: "plan", mcp: null },
    title: "worker · Claude Code has a plan",
    input: {},
    target: "",
    preview: null,
    writes: [],
    detail: "",
    reason: "",
    options: [option("yes", "allow"), option("no", "deny")],
    questions: null,
    plan: { text: "1. Add the flag", path: null },
    defaultNo: false,
    safety: false,
    by: null,
    from: "worker · Claude Code",
    own: null,
  }
  try {
    store.event({ type: "ask.open", ask, at: 3 })
    expect(await screen()).toContain("Ready to code?  from worker · Claude Code")
    wait()
    setup.mockInput.pressEnter()
    await screen()
    // The session's own next mode report is not an approved plan's.
    store.event({ type: "mode", mode: "default", at: 4 })
    await screen()
    expect(picked).toEqual([])
  } finally {
    setup.renderer.destroy()
  }
})

test("a question of the start gives the welcome screen back with its draft, which its Enter does not send", async () => {
  const store = createSession({ starting: false })
  const { setup, screen, sent, answered } = await render(store, memoryCaps, CLAUDE_MODES)
  try {
    await screen()
    await setup.mockInput.typeText("fix the bug")
    const ask = folderAsk("1", "/work", [], null)
    store.event({ type: "ask.open", ask, at: 1 })
    expect(await screen()).toContain("Do you trust this folder?")
    wait()
    setup.mockInput.pressArrow("down")
    setup.mockInput.pressEnter()
    expect(answered).toHaveLength(1)
    store.event({ type: "notice", level: "info", text: "All of it is off", brief: "It is off", at: 2 })
    const back = await screen()
    expect(back).toContain("/ commands")
    expect(back).toContain("fix the bug")
    expect(back).toContain("It is off")
    expect(sent).toEqual([])
  } finally {
    setup.renderer.destroy()
  }
})

test("the second press of a double Enter that answers an ask does not send the draft", async () => {
  const store = createSession({ starting: false })
  const { setup, screen, sent, answered } = await render(store, memoryCaps, CLAUDE_MODES)
  try {
    await screen()
    await setup.mockInput.typeText("fix the")
    store.event({ type: "ask.open", ask: folderAsk("1", "/work", [], null), at: 1 })
    await screen()
    wait()
    setup.mockInput.pressEnter()
    await screen()
    setup.mockInput.pressEnter()
    expect(answered).toHaveLength(1)
    expect(sent).toEqual([])
    wait()
    setup.mockInput.pressEnter()
    await screen()
    expect(sent.map((message) => message.text)).toEqual(["fix the"])
  } finally {
    setup.renderer.destroy()
  }
})

test("no key in the agent view answers the ask behind it, and Esc there only goes back to the ask", async () => {
  const store = createSession({ starting: false })
  const { setup, screen, sent, answered } = await render(store, memoryCaps, CLAUDE_MODES)
  try {
    const shell = { id: "sh", kind: "shell", taskType: "", description: "watch the build", parent: null } as const
    store.event({ type: "tasks.background", tasks: [shell], at: 0 })
    store.event({ type: "ask.open", ask: folderAsk("1", "/work", [], null), at: 1 })
    expect(await screen()).toContain("Do you trust this folder?")
    wait()
    setup.mockInput.pressKey("t", { ctrl: true })
    const agents = await screen()
    expect(agents).not.toContain("Do you trust this folder?")
    expect(agents).toContain("esc question")
    for (const key of ["1", "RETURN", "ESCAPE"] as const) {
      wait()
      setup.mockInput.pressKey(key)
      // oxlint-disable-next-line no-await-in-loop -- one key after another
      await screen()
    }
    expect(await screen()).toContain("Do you trust this folder?")
    expect([answered.length, sent.length]).toEqual([0, 0])
    wait()
    setup.mockInput.pressEnter()
    await screen()
    expect(answered).toHaveLength(1)
  } finally {
    setup.renderer.destroy()
  }
})
