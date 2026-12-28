import { expect, test } from "bun:test"
import { mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { changeAfter, changeAhead } from "./edits.ts"

const file = (text?: string) => {
  const path = join(mkdtempSync(join(tmpdir(), "edits-")), "a.txt")
  if (text !== undefined) writeFileSync(path, text)
  return path
}
const BEFORE = "one\ntwo words\nthree\n"
const EDIT = { from: "two", to: "two or more" }
const HUNK = { oldStart: 1, newStart: 1, lines: [" one", "-two words", "+two or more words", " three"] }

test("an edit is placed in its file, also when the call had already run", () => {
  const path = file(BEFORE)
  const ahead = changeAhead({ path, ...EDIT }, true)
  expect(ahead.hunks).toMatchObject([HUNK])
  writeFileSync(path, "one\ntwo or more words\nthree\n")
  expect(changeAfter({ path, ...EDIT }, ahead).hunks).toMatchObject([HUNK])
  // Seen too late, the text to replace is still there, within the new one.
  expect(changeAfter({ path, ...EDIT }, changeAhead({ path, ...EDIT }, true)).hunks).toMatchObject([HUNK])
})

test("one that cannot be placed says only what was asked for", () => {
  const path = file("two\ntwo\n")
  expect(changeAhead({ path, ...EDIT }, true).said).toBeDefined()
  expect(changeAhead({ path: file(BEFORE), ...EDIT }, false).said).toBeDefined()
})

// A rewind deletes a file that a call made.
test("only a file that was not there is a new one", () => {
  const content = "new\n"
  expect(changeAhead({ path: file(), content }, true).change).toBe("create")
  expect(changeAhead({ path: file("old\n"), content }, true)).toMatchObject({
    change: "update",
    hunks: [{ oldStart: 1 }],
  })
  // It may have been there before, or the call has run by now.
  expect(changeAhead({ path: file(content), content }, true)).toMatchObject({ change: "update", said: { content } })
  expect(changeAhead({ path: file(), content }, false).change).toBe("update")
})
