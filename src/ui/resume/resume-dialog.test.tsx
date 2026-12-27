import { expect, test } from "bun:test"
import { testRender } from "@opentui/solid"
import { createSignal, Show } from "solid-js"
import type { SessionEntry } from "../../agent/sessions.ts"
import { startTheme } from "../../theme/theme.ts"
import { ResumeDialog } from "./resume-dialog.tsx"

const entry = (agent: string, title: string, modified: number): SessionEntry => ({
  ref: { agent, id: title },
  title,
  firstPrompt: title,
  cwd: "/work",
  branch: null,
  model: null,
  modified,
})

test("a provider whose sessions are late is named, and they join the list once they come", async () => {
  const late = Promise.withResolvers<SessionEntry[]>()
  const broken = Promise.withResolvers<SessionEntry[]>()
  const opened: string[] = []
  const sessions = {
    list: () =>
      Promise.resolve({
        entries: [entry("claude", "Older work", 10)],
        names: { claude: "Claude", grok: "Grok" },
        missing: [
          { name: "Grok Build", entries: late.promise },
          { name: "opencode", entries: broken.promise },
        ],
      }),
    open: (one: SessionEntry) => opened.push(one.title),
  }
  const [themed, setThemed] = createSignal(false)
  const setup = await testRender(
    () => (
      <Show when={themed()}>
        <ResumeDialog sessions={sessions} onClose={() => {}} />
      </Show>
    ),
    { width: 90, height: 24 },
  )
  startTheme(setup.renderer.nativeScene, "terminal")
  setThemed(true)
  const frame = async () => {
    await Bun.sleep(60)
    await setup.renderOnce()
    return setup.captureCharFrame()
  }
  await frame()
  expect(await frame()).toContain("Still reading the sessions of Grok Build…")
  late.resolve([entry("grok", "Newer work", 20)])
  broken.reject(new Error("no service"))
  await frame()
  const shown = await frame()
  expect(shown).not.toContain("Still reading")
  expect(shown).toContain("Couldn't read the sessions of opencode")
  expect(shown.indexOf("Newer work")).toBeLessThan(shown.indexOf("Older work"))
  expect(shown).toContain("Newer work")
  // Enter still opens the row it was on.
  setup.mockInput.pressEnter()
  await frame()
  expect(opened).toEqual(["Older work"])
  setup.renderer.destroy()
})
