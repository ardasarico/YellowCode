import { expect, test } from "bun:test"
import { testRender } from "@opentui/solid"
import { createSignal, type JSX, Show } from "solid-js"
import { startTheme } from "../../theme/theme.ts"
import { ExportDialog } from "../export/export-dialog.tsx"
import { Dialog } from "./dialog.tsx"

async function open(view: () => JSX.Element) {
  const [themed, setThemed] = createSignal(false)
  const setup = await testRender(() => <Show when={themed()}>{view()}</Show>, { width: 80, height: 20 })
  startTheme(setup.renderer.nativeScene, "terminal")
  setThemed(true)
  const frame = async () => {
    await Bun.sleep(60)
    await setup.renderOnce()
    return setup.captureCharFrame()
  }
  await frame()
  return { ...setup, frame }
}

test("a dialog's search takes a paste, says when nothing matches, and Esc clears it before it closes", async () => {
  let closed = 0
  const { mockInput, frame, renderer } = await open(() => (
    <Dialog
      title="Pick"
      sections={[{ title: "", rows: ["apple", "pear"].map((id) => ({ id, label: id })) }]}
      footer={[{ key: "esc", action: "close" }]}
      view="pick"
      onEnter={() => {}}
      onKey={() => false}
      onEscape={() => closed++}
    />
  ))
  await mockInput.pasteBracketedText("pea\nsecond line")
  expect(await frame()).not.toContain("apple")
  await mockInput.pasteBracketedText("ch")
  const none = await frame()
  expect(none).toContain('No matches for "peach".')
  expect(none).toContain("esc clear search")
  mockInput.pressEscape()
  expect(await frame()).toContain("apple")
  expect(closed).toBe(0)
  mockInput.pressEscape()
  await frame()
  expect(closed).toBe(1)
  renderer.destroy()
})

test("a file name longer than the export dialog shows its end while it is typed", async () => {
  let saved = ""
  const { mockInput, frame, renderer } = await open(() => (
    <ExportDialog
      fileName={`${"long-".repeat(14)}name.md`}
      exists={() => false}
      onCopy={() => {}}
      onSave={(name) => (saved = name)}
      onClose={() => {}}
    />
  ))
  mockInput.pressArrow("down")
  mockInput.pressEnter()
  expect(await frame()).toContain("name.md▏")
  mockInput.pressKey("u", { ctrl: true })
  await mockInput.pasteBracketedText("notes/chat.md")
  expect(await frame()).toContain("notes/chat.md▏")
  mockInput.pressEnter()
  await frame()
  expect(saved).toBe("notes/chat.md")
  renderer.destroy()
})
