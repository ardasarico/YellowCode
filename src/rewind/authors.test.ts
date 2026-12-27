import { expect, test } from "bun:test"
import { bytesKey, type Changed, type FileCall, fits, otherHand, textKey, undoWork } from "./authors.ts"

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
  expect(undoWork("1x\r\n2\r\nMINE\r\n4x\r\n5\r\n", work)).toBe("1\n2\nMINE\n4\n")
  // Something wrote over it since.
  expect(undoWork("other\n2\nMINE\n4x\n5\n", work)).toBeUndefined()
  expect(undoWork("made\n", [{ change: "create", patch: null }])).toBeNull()

  // A blank line at the end is the file's own.
  expect(undoWork("1x\n2\n\n", work.slice(0, 1))).toBe("1\n2\n\n")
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
  // Written shortly before the hook began, it may be the user's.
  expect(otherHand(file({ ...formatted, hooks: [{ from: 5500, to: 5600 }] }))).toBe("unsure")
  // A file the agent did not write.
  expect(otherHand(file({ ...formatted, calls: [], hooks: [{ from: 4500, to: 5500 }] }))).toBe("unsure")
})

test("a file that is no UTF-8 is not compared with the text the agent reports of it", () => {
  const before = bytesKey(Buffer.from("caf\u00e9 1", "latin1"))
  const after = bytesKey(Buffer.from("caf\u00e9 2", "latin1"))
  const own = { ...call(10_000, textKey("caf\u00e9 1")), left: [after] }
  expect(otherHand(file({ before, after, calls: [own] }))).toBeNull()
})

test("what a file holds goes before when it was written", () => {
  const calls = [call(10_000, textKey("0"), "agent")]
  // Another window's edit right after the agent's own.
  for (const at of [10_150, 10_900, 12_000])
    expect(otherHand(file({ calls, after: textKey("agent and mine"), at }))).toBe("yours")
  expect(otherHand(file({ calls, at: 12_000 }))).toBeNull()
  // Something else was in it already when the call's end was told.
  const own = call(10_000, textKey("0"), "agent and mine")
  expect(otherHand(file({ calls: [{ ...own, odd: 10_050 }], after: textKey("agent and mine") }))).toBe("yours")
  const hooks = [{ from: 10_020, to: 10_080 }]
  expect(otherHand(file({ calls: [{ ...own, odd: 10_050 }], hooks, after: textKey("agent and mine") }))).toBeNull()
  // An agent with a formatter of its own.
  expect(otherHand(file({ calls: [{ ...own, odd: 10_050, loose: true }] }))).toBe("unsure")
})

test("a file the agent's calls changed at once, or whose text is not known, is not called the user's", () => {
  // The second call started from what the first had not written yet.
  const calls = [call(10_000, textKey("0"), "one"), call(10_050, textKey("0"), "agent")]
  expect(otherHand(file({ calls }))).toBeNull()
  const unread = { ...call(10_000, undefined), left: [undefined] }
  expect(otherHand(file({ calls: [unread], still: true, at: 20_000 }))).toBeNull()
  expect(otherHand(file({ calls: [unread] }))).toBe("unsure")
  expect(otherHand(file({ calls: [unread], at: 20_000 }))).toBe("yours")
})

test("a file that is gone is the user's doing only when nothing of the agent's can have removed it", () => {
  const gone = { after: null, at: null }
  expect(otherHand(file(gone))).toBe("yours")
  expect(otherHand(file({ ...gone, commands: [{ from: 1, to: 2 }] }))).toBeNull()
  const removed = { ...call(10_000, textKey("0")), left: [null] }
  expect(otherHand(file({ ...gone, calls: [removed] }))).toBeNull()
  // The agent moved it away with the user's edit in it.
  expect(otherHand(file({ ...gone, calls: [{ ...removed, found: textKey("mine") }] }))).toBe("yours")
})

test("a text is held against the change that should have left it", () => {
  const patch = [{ oldStart: 2, oldLines: 1, newStart: 2, newLines: 2, lines: ["-  b", "+  B", "+  c"] }]
  const work = { change: "update" as const, patch }
  expect(fits("a\n\tB\n\tc\nd\n", work)).toBe(true)
  expect(fits("mine\na\n  B\n  c\n", work)).toBe(false)
  expect(fits("mine\na\n  B\n  c\n", work, true)).toBe(true)
  expect(fits("a\nother\n", work, true)).toBe(false)
})
