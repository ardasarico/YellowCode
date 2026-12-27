import { expect, test } from "bun:test"
import { RGBA } from "@opentui/core"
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

test("the page keys, Home and End move a long list's selection, from its search too", async () => {
  const picked: string[] = []
  const ids = Array.from({ length: 40 }, (_, index) => `row ${index + 1}`)
  const { mockInput, frame, renderer } = await open(() => (
    <Dialog
      title="Pick"
      sections={[
        {
          title: "",
          rows: [
            { id: "heading", spans: [{ text: "heading", fg: RGBA.fromIndex(7) }] },
            ...ids.map((id) => ({ id, label: id })),
          ],
        },
      ]}
      footer={[{ key: "esc", action: "close" }]}
      view="pick"
      onEnter={(row) => picked.push(row.id)}
      onKey={() => false}
      onEscape={() => {}}
    />
  ))
  mockInput.pressKey("END")
  await frame()
  mockInput.pressEnter()
  mockInput.pressKey("HOME")
  // Back at the first row, the line above it shows again.
  expect(await frame()).toContain("heading")
  mockInput.pressEnter()
  mockInput.pressKey("\x1b[6~")
  await frame()
  mockInput.pressEnter()
  mockInput.pressKey("\x1b[5~")
  await frame()
  mockInput.pressEnter()
  await frame()
  const [last, first, down, up] = picked
  expect([last, first, up]).toEqual(["row 40", "row 1", "row 1"])
  expect(Number(down?.slice(4))).toBeGreaterThan(5)
  renderer.destroy()
})

test("↑↓ and the page keys scroll through text too long for the view between two rows", async () => {
  const picked: string[] = []
  const entries = Array.from({ length: 30 }, (_, index) => ({
    id: `entry ${index + 1}`,
    spans: [{ text: `entry ${index + 1}.`, fg: RGBA.fromIndex(7) }],
  }))
  const { mockInput, frame, renderer } = await open(() => (
    <Dialog
      title="Context"
      sections={[{ title: "", rows: [{ id: "tools", label: "tools" }, ...entries, { id: "files", label: "files" }] }]}
      footer={[{ key: "esc", action: "close" }]}
      view="context"
      search={false}
      onEnter={(row) => picked.push(row.id)}
      onKey={() => false}
      onEscape={() => {}}
    />
  ))
  const seen = new Set<string>()
  const look = async () => {
    for (const [entry] of (await frame()).matchAll(/entry \d+\./g)) seen.add(entry)
  }
  const press = (key: string) => {
    mockInput.pressKey(key)
    return look()
  }
  const times = (count: number, key: string): Promise<void> =>
    count === 0 ? Promise.resolve() : press(key).then(() => times(count - 1, key))
  await look()
  await times(30, "ARROW_DOWN")
  expect(seen.size).toBe(30)
  mockInput.pressEnter()
  await times(30, "ARROW_UP")
  mockInput.pressEnter()
  await times(5, "\x1b[6~")
  mockInput.pressEnter()
  await frame()
  expect(picked).toEqual(["files", "tools", "files"])
  renderer.destroy()
}, 30_000)
