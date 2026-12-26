import { expect, test } from "bun:test"
import { measureEditText } from "@opentui/core"
import { type Draft, draftFromMessage, expandDraft, imagePath, stringIndexes, toBufferOffset } from "./draft.ts"
import { videoMentions, withoutVideoPaths } from "./video.ts"

const measure = (text: string) => measureEditText(text, { widthMethod: "unicode" })
const image = { mediaType: "image/png" as const, base64: "AAAA" }

test("expandDraft replaces chips by range and renumbers images", () => {
  const text = "a [Pasted text 1 +1 line] b [Pasted text 1]"
  const pasted: Draft = { text, chips: [{ start: 2, end: 25, chip: { kind: "text", n: 1, content: "x\ny" } }] }
  expect(expandDraft(pasted)).toEqual({ text: "a x\ny b [Pasted text 1]", images: [] })

  const second: Draft = { text: "see [Image 2]", chips: [{ start: 4, end: 13, chip: { kind: "image", n: 2, image } }] }
  expect(expandDraft(second)).toEqual({ text: "see [Image 1]", images: [image] })
})

test("a recalled message keeps every image in its number", () => {
  const images = [
    { name: "a", mediaType: "image/png", data: "AA", path: null },
    { name: "b", mediaType: "image/png", data: "BB", path: null },
  ]
  const draft = draftFromMessage("[Image 1] hi", images)
  expect(draft.text).toBe("[Image 1] hi [Image 2]")
  expect(expandDraft(draft)).toEqual({
    text: "[Image 1] hi [Image 2]",
    images: [
      { mediaType: "image/png", base64: "AA" },
      { mediaType: "image/png", base64: "BB" },
    ],
  })
})

test("an image known only by its file is recalled as its path, never as an empty image", () => {
  const draft = draftFromMessage("[Image 1] next to [Image 2]", [
    { name: "a", mediaType: "image/png", data: null, path: "/a/shot.png" },
    { name: "b", mediaType: "image/png", data: "BB", path: null },
  ])
  expect(expandDraft(draft)).toEqual({
    text: "/a/shot.png next to [Image 1]",
    images: [{ mediaType: "image/png", base64: "BB" }],
  })
})

test("a video goes out as its path in a label and comes back as the same chip", () => {
  const path = "/a/my [new] demo.mp4"
  const text = "[Image 1] and [Video 3], ok"
  const draft: Draft = {
    text,
    chips: [
      { start: 0, end: 9, chip: { kind: "image", n: 1, image } },
      { start: 14, end: 23, chip: { kind: "video", n: 3, path } },
    ],
  }
  const sent = expandDraft(draft)
  expect(sent.text).toBe(`[Image 1] and [Video 1: ${path}], ok`)
  expect(videoMentions(sent.text).map((one) => one.path)).toEqual([path])
  expect(withoutVideoPaths(sent.text)).toBe("[Image 1] and [Video 1], ok")
  const back = draftFromMessage(sent.text, [{ name: "a", mediaType: "image/png", data: "AAAA", path: null }])
  expect(back.text).toBe("[Image 1] and [Video 1], ok")
  expect(back.chips.map(({ start, end }) => back.text.slice(start, end))).toEqual(["[Image 1]", "[Video 1]"])
  expect(expandDraft(back)).toEqual(sent)
})

test("imagePath accepts one escaped or quoted image path", () => {
  expect(imagePath("/a/shot\\ \\(1\\).png")).toBe("/a/shot (1).png")
  expect(imagePath("'/a/b c.JPG'\n")).toBe("/a/b c.JPG")
  expect(imagePath("/a/one.png\n/a/two.png")).toBeNull()
  expect(imagePath("/a/notes.txt")).toBeNull()
})

test("buffer offsets round-trip over wide characters, tabs and newlines", () => {
  const text = "ğ日\tx\n[Pasted text 1 +3 lines]"
  const indexes = [0, 1, 2, 3, 4, 5, text.length]
  const offsets = indexes.map((index) => toBufferOffset(text, index, measure))
  expect(offsets).toEqual([0, 1, 3, 5, 6, 7, 31])
  const at = stringIndexes(text, measure)
  expect(offsets.map(at)).toEqual(indexes)
})
