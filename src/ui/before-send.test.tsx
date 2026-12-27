import { expect, test } from "bun:test"
import { testRender } from "@opentui/solid"
import { createSignal, Show } from "solid-js"
import { withOwnCommands } from "../input/commands.ts"
import type { InputProvider } from "../input/provider.ts"
import { addSender } from "../mods/registry.ts"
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

test("a message a mod takes its time over goes out once, ahead of the next, and comes back when the mod stops it", async () => {
  const store = createSession({ starting: true })
  const sent: string[] = []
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
  await settle()
  const answers: ((text: string | null) => void)[] = []
  const remove = addSender({ mod: "slow", change: () => new Promise((resolve) => answers.push(resolve)) })
  const type = async (text: string) => {
    await setup.mockInput.typeText(text)
    await settle()
    setup.mockInput.pressEnter()
    await settle()
    await setup.renderOnce()
    return setup.captureCharFrame()
  }
  expect(await type("first")).toContain("A mod is checking your message")
  expect(await type("second")).toContain("still checking")
  expect(sent).toEqual([])
  // Text a mod gives is a message, whatever it looks like.
  answers.shift()?.("!rm first")
  await settle()
  expect(sent).toEqual(["!rm first"])

  setup.mockInput.pressEnter()
  await settle()
  answers.shift()?.(null)
  await settle()
  await setup.renderOnce()
  const frame = setup.captureCharFrame()
  expect(frame).toContain("A mod stopped this message")
  expect(frame).toContain("second")
  expect(sent).toHaveLength(1)
  remove()
  setup.renderer.destroy()
})

test("a mod sees a message to a subagent too, and can change it or stop it", async () => {
  const store = createSession()
  store.event({ type: "notice", level: "info", text: "started", at: 0 })
  const sent: string[] = []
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
          children={{
            list: () => [
              {
                id: "c1",
                name: "reader",
                provider: "Claude Code",
                providerId: "claude",
                model: "haiku",
                task: "",
                state: "idle",
                startedAt: 0,
                endedAt: 1,
                problem: null,
                store: createSession(),
              },
            ],
            send: (_, text) => {
              sent.push(text)
              return { ok: true, note: null }
            },
            stop: () => Promise.resolve({ ok: true, note: null }),
            close: () => Promise.resolve(),
          }}
          onSubmit={() => {
            throw new Error("went to the agent")
          }}
          onAnswer={() => {}}
          onQuit={() => {}}
        />
      </Show>
    ),
    { width: 100, height: 30 },
  )
  startTheme(setup.renderer.nativeScene, "terminal")
  setThemed(true)
  await settle()
  const write = async (text: string) => {
    setup.mockInput.pressKey("t", { ctrl: true })
    await settle()
    setup.mockInput.pressKey("m")
    await settle()
    await setup.mockInput.typeText(text)
    await settle()
    setup.mockInput.pressEnter()
    await settle()
    await setup.renderOnce()
    return setup.captureCharFrame()
  }
  const answers = [(text: string) => text.replace("SECRET", "***"), () => Promise.resolve("later"), () => null]
  const remove = addSender({ mod: "guard", change: (text) => answers.shift()?.(text) ?? null })
  await write("use SECRET")
  expect(sent).toEqual(["use ***"])
  await write("wait")
  expect(sent).toEqual(["use ***", "later"])
  expect(await write("held back")).toContain("A mod stopped this message")
  expect(sent).toHaveLength(2)
  remove()
  setup.renderer.destroy()
})
