import { expect, test } from "bun:test"
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { editorUrl, wayToOpen } from "./open-file.ts"

test("editor links escape spaces, # and ? in the path", () => {
  expect(editorUrl("zed", "/work/my notes/#1?.ts", 12)).toBe("zed://file/work/my%20notes/%231%3F.ts:12")
  expect(editorUrl("vscode", "/work/a.ts")).toBe("vscode://file/work/a.ts")
})

test("only a picture or a PDF opens with its own app, never a file that could run", async () => {
  const folder = mkdtempSync(join(tmpdir(), "yc-open-"))
  try {
    const put = (name: string, text: string, mode = 0o644) => writeFileSync(join(folder, name), text, { mode })
    put("a.png", "\0")
    put("run.png", "#!/bin/sh\n", 0o755)
    put("a.command", "echo")
    put("a.terminal", "<plist/>")
    put("a.bin", "\0")
    symlinkSync(join(folder, "run.png"), join(folder, "link.png"))
    const how = async (name: string) => (await wayToOpen(join(folder, name)))?.how
    const names = ["a.png", "run.png", "link.png", "a.command", "a.terminal", "a.bin", "gone"]
    expect(await Promise.all(names.map(how))).toEqual(["app", "text", "text", "text", "text", "shown", undefined])
  } finally {
    rmSync(folder, { recursive: true, force: true })
  }
})
