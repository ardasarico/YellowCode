import { expect, test } from "bun:test"
import { mkdtempSync, rmSync, truncateSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import type { Prompt } from "../../agent/agent.ts"
import { MAX_VIDEO_BYTES } from "../../input/video.ts"
import { promptBody } from "./prompts.ts"

test("a named video is attached only for a model that takes it, and never one opencode would refuse", () => {
  const dir = mkdtempSync(join(tmpdir(), "yc-video-"))
  try {
    const [clip, large] = [join(dir, "a clip.mp4"), join(dir, "large.mp4")]
    writeFileSync(clip, "x")
    writeFileSync(large, "")
    truncateSync(large, MAX_VIDEO_BYTES + 1)
    const text = `see [Video 1: ${clip}] [Video 2: ${large}] [Video 3: ${dir}/gone.mp4]`
    const prompt: Prompt = {
      id: "p",
      text,
      images: [],
      command: null,
      to: null,
      delivery: "steer",
      kept: [],
      // Earlier messages of a moved session name their videos too; those stay text.
      context: `User:\n[Video 1: ${clip}]`,
      shells: [],
    }
    expect(promptBody(prompt, true)).toMatchObject({ files: [{ uri: pathToFileURL(clip).href, name: "Video 1" }] })
    expect(promptBody(prompt, false)).not.toHaveProperty("files")
    expect(promptBody(prompt, false).text).toContain(clip)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
