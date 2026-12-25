import { expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { testRender } from "@opentui/solid"
import { createSignal, Show } from "solid-js"
import { feed } from "../../agents/claude/translate.ts"
import { parse } from "../../agents/claude/wire/parse.ts"
import { createSession } from "../../session/session.ts"
import { parseRecording } from "../../agents/claude/connection/recording.ts"
import { startTheme } from "../../theme/theme.ts"
import { ModDialogView } from "../mod-dialog.tsx"
import { AgentView } from "./agent-view.tsx"
import { agentTree } from "./tree.ts"

// The session as far as its three agents run.
function running() {
  const path = join(import.meta.dir, "..", "..", "..", "fixtures", "sessions", "agents.jsonl")
  const session = createSession()
  for (const entry of parseRecording(readFileSync(path, "utf8")).entries.slice(0, 77))
    feed(session, entry.dir, parse(entry.line), entry.t)
  return session.state
}

test("a dialog over the agent view takes the keys, so x stops no task and Esc closes the dialog", async () => {
  const session = running()
  const calls: string[] = []
  const [themed, setThemed] = createSignal(false)
  const [asked, setAsked] = createSignal(false)
  const setup = await testRender(
    () => (
      <Show when={themed()}>
        <AgentView
          session={session}
          selected={agentTree(session)[0]?.id ?? ""}
          onSelect={() => calls.push("select")}
          onClose={() => calls.push("view closed")}
          tasks={{
            stop: () => {
              calls.push("stop")
              return Promise.resolve({ ok: true, note: null })
            },
          }}
          canStop
          children={[]}
          width={100}
          height={30}
        />
        <Show when={asked()}>
          <ModDialogView
            request={{
              kind: "confirm",
              mod: "probe",
              options: { title: "Sure?", message: "Go on?", action: "Go" },
              close: () => calls.push("dialog closed"),
            }}
          />
        </Show>
      </Show>
    ),
    { width: 100, height: 30 },
  )
  startTheme(setup.renderer.nativeScene, "terminal")
  setThemed(true)
  const settle = async () => {
    await Bun.sleep(60)
    await setup.renderOnce()
  }
  await settle()
  expect(setup.captureCharFrame()).toContain("x stop")
  setAsked(true)
  await settle()
  setup.mockInput.pressKey("x")
  setup.mockInput.pressArrow("down")
  setup.mockInput.pressEscape()
  await settle()
  expect(calls).toEqual(["dialog closed"])
  setup.renderer.destroy()
})
