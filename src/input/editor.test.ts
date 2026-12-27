import { expect, test } from "bun:test"
import type { Draft } from "./draft.ts"
import { editedDraft, editorArgs, runEditor, setEditorHost, userEditor } from "./editor.ts"

const command = (value: string, line?: number) => {
  const editor = userEditor({ VISUAL: value, EDITOR: "nano" })
  return editor && editorArgs(editor, "/a b.md", line).slice(2)
}

test("an editor that would return at once is told to wait, unless it already is", () => {
  expect(command("code")).toEqual(['code --wait "$@"', "code --wait", "/a b.md"])
  expect(command("/opt/bin/code -w -n")).toEqual(['/opt/bin/code -w -n "$@"', "/opt/bin/code -w -n", "/a b.md"])
  expect(command("FOO=1 nvim -u NONE", 12)?.slice(1)).toEqual(["FOO=1 nvim -u NONE", "+12", "/a b.md"])
  expect(userEditor({ VISUAL: " ", EDITOR: "" })).toBeNull()
})

test("chips come back with their content where their labels are, and go with them", () => {
  const draft: Draft = {
    text: "see [Image 1] and [Pasted text 1 +4 lines]",
    chips: [
      { start: 4, end: 13, chip: { kind: "image", n: 1, image: { mediaType: "image/png", base64: "AA==" } } },
      { start: 18, end: 42, chip: { kind: "text", n: 1, content: "1\n2\n3\n4\n5" } },
    ],
  }
  const moved = editedDraft(draft, "[Pasted text 1 +4 lines]\r\nthen [Image 1]\n")
  expect(moved.text).toBe("[Pasted text 1 +4 lines]\nthen [Image 1]")
  expect(moved.chips.map(({ start, end, chip }) => [chip.kind, moved.text.slice(start, end)])).toEqual([
    ["text", "[Pasted text 1 +4 lines]"],
    ["image", "[Image 1]"],
  ])
  expect(editedDraft(draft, "only [Image 1]\n").chips.map(({ chip }) => chip.kind)).toEqual(["image"])
})

test("pictures are compressed after a terminal editor, which costs the file transport", async () => {
  const host: Parameters<typeof setEditorHost>[0] = {
    suspend: async () => {},
    resume: async () => {},
    kittyImageTransport: "file",
  }
  setEditorHost(host)
  await runEditor({ command: "true", name: "true", wait: null }, "/dev/null")
  expect(host.kittyImageTransport).toBe("zlib")
})
