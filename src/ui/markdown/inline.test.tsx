import { expect, test } from "bun:test"
import { testRender } from "@opentui/solid"
import { startTheme } from "../../theme/theme.ts"
import { Markdown } from "./markdown.tsx"

test("a reference after line breaks opens where it is drawn, and not from the blank after a line", async () => {
  const opened: string[] = []
  const chat = {
    itemId: "i1",
    selection: null,
    expanded: {},
    images: 0,
    onOpenImage() {},
    onOpenRef: (id: string) => opened.push(id),
    onToggle() {},
  }
  const markdown = "one\ntwo\nthree\nsee package.json"
  const setup = await testRender(() => <Markdown chat={chat} markdown={markdown} streaming={false} width={40} />, {
    width: 40,
    height: 10,
  })
  startTheme(setup.renderer.nativeScene, "terminal")
  await setup.renderOnce()
  const lines = setup.captureCharFrame().split("\n")
  const row = lines.findIndex((line) => line.includes("package.json"))
  const start = lines[row]?.indexOf("package.json") ?? -1
  const opens = async (x: number, y: number) => {
    opened.length = 0
    await setup.mockMouse.click(x, y, 0, { delayMs: 0 })
    return opened.length > 0
  }
  try {
    expect(await opens(start, row)).toBe(true)
    expect(await opens(start + "package.json".length - 1, row)).toBe(true)
    expect(await opens(start - 1, row)).toBe(false)
    expect(await opens(10, row - 1)).toBe(false)
  } finally {
    setup.renderer.destroy()
  }
})
