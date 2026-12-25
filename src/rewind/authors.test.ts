import { expect, test } from "bun:test"
import { bytesKey, type Changed, type FileCall, otherHand, textKey, undoWork } from "./authors.ts"

const call = (at: number, found: FileCall["found"], ...left: string[]): FileCall => ({
  from: at,
  to: at + 100,
  found,
  left: left.map(textKey),
})
const file = (change: Partial<Changed>): Changed => ({
  calls: [],
  commands: [],
  hooks: [],
  start: 0,
  before: textKey("0"),
  after: textKey("agent"),
  at: 10_050,
  ...change,
})

const edits = (from: string, to: string) => [
  { change: "update" as const, patch: null, edits: [{ from, to, all: false }] },
]

test("what a call found is told from the patch it reports", () => {
  const patch = [{ oldStart: 1, oldLines: 2, newStart: 1, newLines: 2, lines: ["-1", "+1x", " 2"] }]
  const later = [{ oldStart: 4, oldLines: 1, newStart: 4, newLines: 2, lines: ["-4", "+4x", "+5"] }]
  const work = [patch, later].map((hunks) => ({ change: "update" as const, patch: hunks }))
  expect(undoWork("1x\r\n2\r\nMINE\r\n4x\r\n5\r\n", work)).toBe("1\n2\nMINE\n4")
  // Something wrote over it since.
  expect(undoWork("other\n2\nMINE\n4x\n5\n", work)).toBeUndefined()
  expect(undoWork("made\n", [{ change: "create", patch: null }])).toBeNull()

  expect(undoWork("a new b", edits("old", "new"))).toBe("a old b")
  expect(undoWork("new new", edits("old", "new"))).toBeUndefined()
})

test("an edit before or between the agent's own calls is the user's", () => {
  expect(otherHand(file({ calls: [call(10_000, textKey("0"), "agent")] }))).toBeNull()
  expect(otherHand(file({ calls: [call(10_000, textKey("mine"), "agent")] }))).toBe("yours")
  const calls = [call(5000, textKey("0"), "one"), call(10_000, textKey("one, mine"), "agent")]
  expect(otherHand(file({ calls }))).toBe("yours")
  // A command in between may have made it; one that ran at another time than the edit did not.
  const commands = [{ from: 6000, to: 6100 }]
  expect(otherHand(file({ calls, commands }))).toBe("unsure")
  const seen = { ...call(10_000, textKey("one, mine"), "agent"), changedAt: 8500 }
  expect(otherHand(file({ calls: [call(5000, textKey("0"), "one"), seen], commands }))).toBe("yours")
})

test("a formatter hook after the agent's edits is no edit of the user's", () => {
  const formatted = { calls: [call(1000, textKey("0"), "agent")], after: textKey("agent;"), at: 5000 }
  expect(otherHand(file(formatted))).toBe("yours")
  expect(otherHand(file({ ...formatted, hooks: [{ from: 4500, to: 5500 }] }))).toBeNull()
  // A file the agent did not write.
  expect(otherHand(file({ ...formatted, calls: [], hooks: [{ from: 4500, to: 5500 }] }))).toBe("unsure")
})

test("a file that is no UTF-8 is not compared with the text the agent reports of it", () => {
  const before = bytesKey(Buffer.from("caf\u00e9 1", "latin1"))
  const after = bytesKey(Buffer.from("caf\u00e9 2", "latin1"))
  const own = { ...call(10_000, textKey("caf\u00e9 1")), left: [after] }
  expect(otherHand(file({ before, after, calls: [own] }))).toBeNull()
})
