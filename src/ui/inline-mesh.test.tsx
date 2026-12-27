/* oxlint-disable no-await-in-loop -- waits for frames */
import { expect, test } from "bun:test"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { testRender } from "@opentui/solid"
import { startTheme } from "../theme/theme.ts"
import { ImageView } from "./dialog/image-view.tsx"
import { InlineImages } from "./inline-images.tsx"

const CUBE = `${[0, 1, 2, 3, 4, 5, 6, 7].map((n) => `v ${n & 1} ${(n >> 1) & 1} ${n >> 2}`).join("\n")}
f 1 2 4 3\nf 5 6 8 7\nf 1 2 6 5\nf 3 4 8 7\nf 1 3 7 5\nf 2 4 8 6\n`

test("a 3D model shows a picture in the chat and turns in the large view, and a broken one says so", async () => {
  const dir = mkdtempSync(join(tmpdir(), "yellowcode-mesh-"))
  const image = (name: string, text: string) => {
    writeFileSync(join(dir, name), text)
    return { name, mediaType: "", data: null, path: join(dir, name) }
  }
  const images = [image("cube.obj", CUBE), image("broken.glb", "no model")]
  const opened: string[] = []
  const chat = () => (
    <InlineImages
      itemId="a"
      lines={images.map((one) => [one])}
      offset={0}
      width={40}
      onOpen={(id) => opened.push(id)}
    />
  )
  const view = (index: number) => () => (
    <ImageView images={images} index={index} onIndex={() => {}} onClose={() => {}} />
  )
  const screen = async (
    draw: () => ReturnType<typeof chat>,
    run: (setup: Awaited<ReturnType<typeof testRender>>, until: (text: RegExp) => Promise<string>) => Promise<void>,
  ) => {
    const setup = await testRender(draw, { width: 90, height: 30 })
    startTheme(setup.renderer.nativeScene, "default-dark")
    const until = async (text: RegExp) => {
      for (let tries = 0; tries < 150; tries++) {
        await setup.renderOnce()
        if (text.test(setup.captureCharFrame())) break
        await Bun.sleep(20)
      }
      expect(setup.captureCharFrame()).toMatch(text)
      return setup.captureCharFrame()
    }
    try {
      await run(setup, until)
    } finally {
      setup.renderer.destroy()
    }
  }
  try {
    await screen(chat, async (setup, until) => {
      await until(/◆ cube\.obj · 12 triangles[^]*◆ broken\.glb/)
      await until(/[▀▄█▌▐]/)
      await setup.mockMouse.click(3, 3)
      expect(opened).toEqual(["a/image/0"])
    })
    await screen(view(0), async (setup, until) => {
      await until(/cube\.obj 1 × 1 × 1 · 12 triangles[^]*[▀▄█▌▐]/)
      setup.mockInput.pressKey("r")
      await until(/space spin/)
    })
    await screen(view(1), async (_, until) => void (await until(/can't be shown here[^]*is not a GLB file/)))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
