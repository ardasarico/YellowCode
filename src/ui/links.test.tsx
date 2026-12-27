import { expect, spyOn, test } from "bun:test"
import { testRender } from "@opentui/solid"
import type { JSX } from "solid-js"
import { startTheme } from "../theme/theme.ts"
import { isWebAddress, webLinks } from "./links.ts"
import { Markdown } from "./markdown/markdown.tsx"
import { UserMessageRow } from "./user-message.tsx"

const found = (text: string) => webLinks(text).map(({ start, end }) => text.slice(start, end))

test("an address ends before the sentence's punctuation, a Turkish suffix and an image's label", () => {
  expect(found("See https://a.dev/b?c=1. (or http://localhost:3000), https://a.dev'e bak")).toEqual([
    "https://a.dev/b?c=1",
    "http://localhost:3000",
    "https://a.dev",
  ])
  expect(found("https://a.dev/x_(y) https://a.dev[Image 1] [d](https://a.dev/z)")).toEqual([
    "https://a.dev/x_(y)",
    "https://a.dev",
    "https://a.dev/z",
  ])
  expect(found("https:// ftp://a.dev github.com/a file:///etc")).toEqual([])
  expect(isWebAddress("https://a.dev/b")).toBe(true)
  expect(isWebAddress("curl https://a.dev/b")).toBe(false)
})

// What a click on the first and last cell of the address opens, and one on the cells beside it.
async function clicks(draw: () => JSX.Element, address: string): Promise<string[]> {
  const real = Bun.spawn
  const spawn = spyOn(Bun, "spawn").mockImplementation(() => real(["true"]))
  const setup = await testRender(draw, { width: 40, height: 10 })
  try {
    startTheme(setup.renderer.nativeScene, "terminal")
    await setup.renderOnce()
    const lines = setup.captureCharFrame().split("\n")
    const y = lines.findIndex((line) => line.includes(address))
    const x = lines[y]?.indexOf(address) ?? -1
    const opened = async (column: number) => {
      spawn.mockClear()
      await setup.mockMouse.click(column, y, 0, { delayMs: 0 })
      return String(spawn.mock.calls[0]?.[0] ?? "").replace(/^[\w-]+,/, "")
    }
    return [
      await opened(x - 1),
      await opened(x),
      await opened(x + address.length - 1),
      await opened(x + address.length),
    ]
  } finally {
    setup.renderer.destroy()
    spawn.mockRestore()
  }
}

test("a click opens an address in your own message and one a reply writes as code", async () => {
  const text = "ışık ✅\n@src/a.ts and\nhttps://a.dev/x now"
  const item = { kind: "user", id: "u", text, images: [], to: null, queue: null } as const
  const chat = {
    itemId: "i",
    selection: null,
    expanded: {},
    images: 0,
    onOpenImage() {},
    onOpenRef() {},
    onToggle() {},
  }
  const wanted = ["", "https://a.dev/x", "https://a.dev/x", ""]
  const row = () => (
    <UserMessageRow
      item={{ ...item, images: [] }}
      commands={[]}
      selected={false}
      expanded={false}
      onOverflow={() => {}}
      onToggle={() => {}}
    />
  )
  const reply = () => <Markdown chat={chat} markdown={"one\nsee `https://a.dev/x` now"} streaming={false} width={40} />
  expect(await clicks(row, "https://a.dev/x")).toEqual(wanted)
  expect(await clicks(reply, "https://a.dev/x")).toEqual(wanted)
})
