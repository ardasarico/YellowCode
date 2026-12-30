import { expect, test } from "bun:test"
import type { TextareaRenderable } from "@opentui/core"
import { testRender } from "@opentui/solid"
import { createSignal, Show } from "solid-js"
import { extendTextFields } from "./text-fields.ts"

async function show() {
  let field: TextareaRenderable | undefined
  const [shown, setShown] = createSignal(false)
  const setup = await testRender(
    () => (
      <Show when={shown()}>
        <box paddingLeft={2} width={12}>
          <textarea ref={(element: TextareaRenderable) => (field = element)} focused />
        </box>
      </Show>
    ),
    { width: 14, height: 4, useMouse: true },
  )
  extendTextFields(setup.renderer)
  setShown(true)
  if (!field) throw new Error("no field")
  return { ...setup, field }
}

test("the space a row is wrapped at is out of sight, and the cursor and a click go by what is on the screen", async () => {
  const { field, renderer, renderOnce, captureCharFrame, mockMouse } = await show()
  const cursor = async () => {
    await renderOnce()
    const { x, y } = renderer.getCursorState()
    return [x - 1, y - 1]
  }
  field.insertText("aaaa bbbbb cccc")
  expect(await cursor()).toEqual([6, 1])
  expect(captureCharFrame().split("\n").slice(0, 2)).toEqual(["  aaaa bbbbb  ", "  cccc        "])
  await mockMouse.click(4, 1)
  expect(field.cursorOffset).toBe(13)
  expect(await cursor()).toEqual([4, 1])
  field.blur()
  await renderOnce()
  expect(renderer.getCursorState().visible).toBe(false)
  renderer.destroy()
})
