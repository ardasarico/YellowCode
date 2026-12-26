import { expect, test } from "bun:test"
import { join } from "node:path"
import { testRender } from "@opentui/solid"
import { startTheme } from "../../theme/theme.ts"
import { ImageView } from "./image-view.tsx"

// The player comes with OpenTUI's library for each platform, so this also says when one ships without it.
test("a video opens silent and plays, and its keys pause it and go on", async () => {
  const path = join(import.meta.dir, "../../../fixtures/videos/clip.mp4")
  const images = [{ name: "clip.mp4", mediaType: "", data: null, path }]
  const setup = await testRender(() => <ImageView images={images} index={0} onIndex={() => {}} onClose={() => {}} />, {
    width: 80,
    height: 24,
  })
  startTheme(setup.renderer.nativeScene, "terminal")
  const until = async (text: string) => {
    for (let tries = 0; tries < 100; tries++) {
      // oxlint-disable-next-line no-await-in-loop -- waits for the player
      await setup.renderOnce()
      if (setup.captureCharFrame().includes(text)) break
      // oxlint-disable-next-line no-await-in-loop -- waits for the player
      await Bun.sleep(20)
    }
    expect(setup.captureCharFrame()).toContain(text)
  }
  try {
    await until("64×36")
    await until("▶ 0:01")
    // The picture itself, in blocks; the frame around the view must not cover it.
    expect(setup.captureCharFrame()).toMatch(/[▀▄█▌▐]/)
    setup.mockInput.pressKey(" ")
    await until("space play")
    setup.mockInput.pressArrow("left")
    await until("‖ 0:00")
  } finally {
    setup.renderer.destroy()
  }
})
