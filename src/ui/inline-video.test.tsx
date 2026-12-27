/* oxlint-disable no-await-in-loop -- waits for frames */
import { expect, test } from "bun:test"
import { cpSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { type Renderable, type ScrollBoxRenderable, VideoRenderable } from "@opentui/core"
import { testRender } from "@opentui/solid"
import { startTheme } from "../theme/theme.ts"
import { InlineImages } from "./inline-images.tsx"

const openVideos = (from: Renderable): number =>
  from.getChildren().reduce((sum, child) => sum + openVideos(child), from instanceof VideoRenderable ? 1 : 0)

test("a video shows its first frame while on screen, opens on a click, and is a line when it does not play", async () => {
  const dir = mkdtempSync(join(tmpdir(), "yellowcode-video-"))
  const clip = join(dir, "clip.mp4")
  const broken = join(dir, "broken.mp4")
  cpSync(join(import.meta.dir, "../../fixtures/videos/clip.mp4"), clip)
  writeFileSync(broken, "not a video")
  const lines = [clip, broken].map((path) => [{ name: path.slice(dir.length + 1), mediaType: "", data: null, path }])
  const opened: string[] = []
  let chat: ScrollBoxRenderable | undefined
  const setup = await testRender(
    () => (
      <scrollbox ref={(box) => (chat = box)} height={20}>
        <InlineImages itemId="a" lines={lines} offset={0} width={40} onOpen={(id) => opened.push(id)} />
        <box height={60} flexShrink={0} />
      </scrollbox>
    ),
    { width: 44, height: 20 },
  )
  startTheme(setup.renderer.nativeScene, "terminal")
  // Read right after a frame: the renderer refuses while it is drawing the next one.
  const until = async (done: () => boolean) => {
    for (let tries = 0; tries < 150; tries++) {
      await setup.renderOnce()
      if (done()) return
      await Bun.sleep(20)
    }
    throw new Error(`never came: ${done.toString()}`)
  }
  const frame = () => setup.captureCharFrame()
  try {
    await until(
      () => /▶ clip\.mp4 · 0:0\d · 3 KB/.test(frame()) && frame().includes("▣ broken.mp4 · 1 KB · can't be played"),
    )
    await until(() => /[▀▄█▌▐]/.test(frame().split("\n")[3] ?? ""))
    expect(openVideos(setup.renderer.root)).toBe(1)
    await setup.mockMouse.click(3, 3)
    expect(opened).toEqual(["a/image/0"])

    chat?.scrollTo(50)
    await until(() => openVideos(setup.renderer.root) === 0)
    chat?.scrollTo(0)
    await until(() => openVideos(setup.renderer.root) === 1)
  } finally {
    setup.renderer.destroy()
    rmSync(dir, { recursive: true, force: true })
  }
})
