import { expect, test } from "bun:test"
import { testRender } from "@opentui/solid"
import { createSignal, Show } from "solid-js"
import { withOwnCommands } from "../input/commands.ts"
import type { InputProvider } from "../input/provider.ts"
import { memoryCaps, memoryKind } from "../agent/memory-kind.ts"
import { createSession } from "../session/session.ts"
import { startTheme } from "../theme/theme.ts"
import { App } from "./app.tsx"

const provider: InputProvider = {
  commands: () => withOwnCommands([]),
  blocked: () => false,
  setting: () => null,
  knob: () => null,
  models: () => [],
  modes: () => [],
  skills: () => null,
  settingSources: () => [],
  plan: () => null,
  files: () => Promise.resolve([]),
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 50))

test("typing or a paste at the chat goes whole to the prompt; x removes a selected waiting message, else it is typed", async () => {
  const store = createSession({ starting: true })
  const sent: string[] = []
  const withdrawn: string[] = []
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
          provider={provider}
          sessions={{ list: () => Promise.resolve({ entries: [], names: null }), open: () => {} }}
          onWithdraw={(prompt) => {
            withdrawn.push(prompt)
            store.event({ type: "user.withdrawn", prompt, at: 0 })
            return Promise.resolve(true)
          }}
          onSubmit={({ text }) => sent.push(text) > 0}
          onAnswer={() => {}}
          onQuit={() => {}}
        />
      </Show>
    ),
    { width: 100, height: 30 },
  )
  startTheme(setup.renderer.nativeScene, "terminal")
  setThemed(true)
  store.event({
    type: "tool.start",
    id: "t1",
    parent: null,
    name: "Read",
    kind: "read",
    title: "Read",
    mcp: null,
    quiet: false,
    at: 0,
  })
  const user = { images: [], to: null, history: false, cutPoint: false, at: 0 }
  store.event({ type: "user", prompt: "p1", text: "runs", ...user })
  store.event({ type: "user", prompt: "p2", text: "waits", ...user })
  await settle()

  const read = (bytes: string) => setup.renderer.stdin.emit("data", Buffer.from(bytes))
  const enter = async () => {
    await settle()
    setup.mockInput.pressEnter()
    await settle()
  }
  const toChat = async () => {
    setup.mockInput.pressTab()
    await settle()
  }
  await toChat()
  read("x")
  await settle()
  expect(withdrawn).toEqual(["p2"])

  await toChat()
  read("x şu ч 你好")
  await enter()
  await toChat()
  read("\x1b[200~pasted\x1b[201~ and typed")
  await enter()
  expect(sent).toEqual(["x şu ч 你好", "pasted and typed"])
  setup.renderer.destroy()
})

test("Enter completes a part of a command name, and runs a name typed in full", async () => {
  const store = createSession({ starting: false })
  const sent: string[] = []
  const [themed, setThemed] = createSignal(false)
  const commands = withOwnCommands([
    { name: "statusline", description: "", argumentHint: "", aliases: [] },
    { name: "code-review", description: "", argumentHint: "", aliases: ["review"] },
    { name: "review-pr", description: "", argumentHint: "", aliases: [] },
  ])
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
          provider={{ ...provider, commands: () => commands }}
          sessions={{ list: () => Promise.resolve({ entries: [], names: null }), open: () => {} }}
          onSubmit={({ text }) => sent.push(text) > 0}
          onAnswer={() => {}}
          onQuit={() => {}}
        />
      </Show>
    ),
    { width: 100, height: 30 },
  )
  startTheme(setup.renderer.nativeScene, "terminal")
  setThemed(true)
  const enter = async () => {
    await settle()
    setup.mockInput.pressEnter()
    await settle()
  }
  try {
    await settle()
    await setup.renderOnce()
    await setup.mockInput.typeText("/status")
    await enter()
    expect(sent).toEqual([])
    await enter()
    expect(sent.map((text) => text.trim())).toEqual(["/statusline"])
    // An alias typed in full, where the list has a longer name too; then a letter put into the middle of a name.
    await setup.mockInput.typeText("/review")
    await enter()
    await setup.mockInput.typeText("/eview")
    setup.mockInput.pressKey("HOME")
    setup.mockInput.pressArrow("right")
    await setup.mockInput.typeText("r")
    await enter()
    expect(sent.slice(1)).toEqual(["/review", "/review"])
    await setup.mockInput.typeText("/btw what is /review-")
    await enter()
    expect(sent).toHaveLength(3)
  } finally {
    setup.renderer.destroy()
  }
})

test("/redo typed right after a rewind takes the place of the prompt that came back", async () => {
  const store = createSession()
  const sent: string[] = []
  let redone = 0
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
          provider={provider}
          sessions={{ list: () => Promise.resolve({ entries: [], names: null }), open: () => {} }}
          rewind={{
            preview: () => Promise.resolve(null),
            onRewind: (rewound) => {
              store.rewind(rewound)
              return true
            },
            onRedo: () => {
              redone++
              store.redo()
            },
          }}
          onSubmit={({ text }) => sent.push(text) > 0}
          onAnswer={() => {}}
          onQuit={() => {}}
        />
      </Show>
    ),
    { width: 100, height: 30 },
  )
  startTheme(setup.renderer.nativeScene, "terminal")
  setThemed(true)
  const user = { images: [], to: null, history: true, cutPoint: true, at: 0 }
  store.event({ type: "user", prompt: "p1", text: "make it an f-string", ...user })
  store.event({ type: "turn.open", prompts: ["p1"], endedTasks: [], at: 0 })
  const counts = { durationMs: 0, inputTokens: 0, outputTokens: 0, tokens: 0, sessionCostUsd: null }
  store.event({ type: "turn.end", error: null, interrupted: false, local: false, prompts: [], ...counts, at: 0 })
  await settle()
  const read = async (bytes: string) => {
    setup.renderer.stdin.emit("data", Buffer.from(bytes))
    await settle()
    await setup.renderOnce()
    return setup.captureCharFrame()
  }
  try {
    await read("/rewind")
    await read("\r")
    expect(await read("r")).toContain("❯ make it an f-string")
    expect(await read("/redo")).toContain("❯ /redo")
    await read("\r")
    expect([redone, sent]).toEqual([1, []])
  } finally {
    setup.renderer.destroy()
  }
})
