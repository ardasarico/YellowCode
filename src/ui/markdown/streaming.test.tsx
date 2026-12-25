/* oxlint-disable no-await-in-loop */
import { expect, test } from "bun:test"
import { mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { TextAttributes } from "@opentui/core"
import { testRender } from "@opentui/solid"
import { createSignal } from "solid-js"
import { startTheme } from "../../theme/theme.ts"
import { Markdown } from "./markdown.tsx"
import { forgetRefs, messageTargets } from "./refs.ts"

const chat = {
  itemId: "i1",
  selection: null,
  expanded: {},
  images: 0,
  onOpenImage() {},
  onOpenRef() {},
  onToggle() {},
}

async function stream(deltas: string[]) {
  const [markdown, setMarkdown] = createSignal("")
  const setup = await testRender(() => <Markdown chat={chat} markdown={markdown()} streaming={true} width={80} />, {
    width: 80,
    height: 20,
  })
  startTheme(setup.renderer.nativeScene, "terminal")
  let text = ""
  for (const delta of deltas) {
    text += delta
    setMarkdown(text)
    await setup.renderOnce()
  }
  setup.renderer.destroy()
}

test("a block that changes kind while streaming does not throw", async () => {
  await stream(["a\n\nb", "\n\nc", " d\n\n``", "`ts\nx\n```"])
  await stream(["s", "ee pa", "ckage.json\n---\n"])
})

test("a code block that ends before its first highlight keeps its text on screen", async () => {
  const [markdown, setMarkdown] = createSignal("")
  const setup = await testRender(() => <Markdown chat={chat} markdown={markdown()} streaming={true} width={80} />, {
    width: 80,
    height: 20,
  })
  startTheme(setup.renderer.nativeScene, "terminal")
  for (const text of ["```ts\nconst a = 1\n", "```ts\nconst a = 1\n```\n\nThen"]) {
    setMarkdown(text)
    await setup.renderOnce()
    expect(setup.captureCharFrame()).toContain("const a = 1")
  }
  setup.renderer.destroy()
})

test("a file made during the turn is drawn as the reference that can be selected", async () => {
  const made = join(mkdtempSync(join(tmpdir(), "refs-")), "new.ts")
  const markdown = `I will add ${made} and see package.json\n\nThen \`${made}\``
  const setup = await testRender(() => <Markdown chat={chat} markdown={markdown} streaming={false} width={200} />, {
    width: 200,
    height: 20,
  })
  startTheme(setup.renderer.nativeScene, "terminal")
  await setup.renderOnce()
  writeFileSync(made, "")
  forgetRefs()
  await setup.renderOnce()
  const drawn = setup
    .captureSpans()
    .lines.flatMap((line) => line.spans)
    .filter((span) => span.attributes & TextAttributes.UNDERLINE)
  setup.renderer.destroy()
  const selectable = messageTargets(markdown, process.cwd(), 0).flatMap((target) =>
    target.kind === "file" ? [target.ref.path] : [],
  )
  expect(selectable).toHaveLength(3)
  expect(drawn.map((span) => resolve(span.text))).toEqual(selectable)
})
