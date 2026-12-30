import { expect, test } from "bun:test"
import type { TextareaRenderable } from "@opentui/core"
import { testRender } from "@opentui/solid"
import { createSignal, Show } from "solid-js"
import { extendTextFields } from "./text-fields.ts"

const UNDO = "\x1b[122;5u"
const REDO = "\x1b[122;6u"

async function show(kind: "textarea" | "input") {
  let field: TextareaRenderable | undefined
  const [shown, setShown] = createSignal(false)
  const ref = (element: TextareaRenderable) => (field = element)
  const setup = await testRender(
    () => (
      <Show when={shown()}>
        <box paddingLeft={2} width={12}>
          {kind === "textarea" ? <textarea ref={ref} focused /> : <input ref={ref} focused />}
        </box>
      </Show>
    ),
    { width: 14, height: 4, kittyKeyboard: true, useMouse: true },
  )
  extendTextFields(setup.renderer)
  setShown(true)
  if (!field) throw new Error("no field")
  const press = (key: string) => {
    setup.renderer.stdin.emit("data", Buffer.from(key))
    return field?.plainText
  }
  return { ...setup, field, press }
}

test("the space a row is wrapped at is out of sight, and the cursor and a click go by what is on the screen", async () => {
  const { field, renderer, renderOnce, captureCharFrame, mockMouse } = await show("textarea")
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

test.each(["textarea", "input"] as const)(
  "undo and redo go word by word in a %s, and stop at the same places",
  async (kind) => {
    const { field, renderer, press } = await show(kind)
    for (const key of "one two") press(key)
    field.insertText("pasted text")
    for (const key of " end") press(key)
    press("\x7f")
    const texts = ["", "one", "one two", "one twopasted text", "one twopasted text end", "one twopasted text en"]
    expect(texts.map(() => press(UNDO))).toEqual([...texts.slice(0, -1).toReversed(), ""])
    expect(texts.slice(1).map(() => press(REDO))).toEqual(texts.slice(1))
    renderer.destroy()
  },
)
