import { expect, test } from "bun:test"
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { testRender } from "@opentui/solid"
import { createSignal, Show } from "solid-js"
import { startTheme } from "../theme/theme.ts"
import { MemoryDialog } from "./memory-dialog.tsx"

test("letters typed into /memory's search never act on a memory", async () => {
  const folder = mkdtempSync(join(tmpdir(), "yc-memory-dialog-"))
  const file = join(folder, "added-tools.md")
  writeFileSync(file, "---\nname: added-tools\ndescription: Tools\ntype: project\n---\n\nBody\n")
  const [themed, setThemed] = createSignal(false)
  let closed = 0
  const setup = await testRender(
    () => (
      <Show when={themed()}>
        <MemoryDialog
          folder={folder}
          onClose={() => closed++}
          onCopy={() => Promise.resolve(true)}
          onTidy={() => Promise.resolve("tidied")}
        />
      </Show>
    ),
    { width: 80, height: 20 },
  )
  startTheme(setup.renderer.nativeScene, "terminal")
  setThemed(true)
  const frame = async () => {
    await Bun.sleep(60)
    await setup.renderOnce()
    return setup.captureCharFrame()
  }
  await frame()
  // A "d" pressed before the search opens is not the first of the two that delete.
  await setup.mockInput.typeText("d/")
  await frame()
  await setup.mockInput.typeText("add")
  expect(await frame()).toContain("added-tools")
  setup.mockInput.pressEscape()
  await frame()
  await setup.mockInput.typeText("d")
  expect(await frame()).toContain("d again to delete")
  expect(existsSync(file)).toBe(true)
  expect(closed).toBe(0)
  setup.renderer.destroy()
  rmSync(folder, { recursive: true })
})
