import { expect, test } from "bun:test"
import { NO_APPROVALS } from "../agents/pi/agent.ts"
import { modeRows } from "../agents/codex/modes.ts"
import { CLAUDE_MODES } from "../agents/claude/lists.ts"
import { keptAcross, modeNow } from "./keep.ts"

const codex = modeRows(true, [])

test("a mode asked for counts while it is narrower than the one the session says it runs", () => {
  expect(modeNow(codex, "auto", "read-only")?.id).toBe("read-only")
  expect(modeNow(codex, "read-only", "full-access")?.id).toBe("read-only")
  expect(modeNow(codex, "full-access", undefined)?.id).toBe("full-access")
  expect(modeNow(codex, null, undefined)).toBeNull()
})

test("another provider takes plan and read only in its own words, and nothing wider", () => {
  const row = (id: string, rows = codex) => modeNow(rows, id, undefined)
  expect(keptAcross(row("plan", CLAUDE_MODES), codex)).toEqual({ id: "plan" })
  expect(keptAcross(row("read-only"), CLAUDE_MODES)).toEqual({ id: "plan" })
  expect(keptAcross(row("plan"), [NO_APPROVALS])).toEqual({ id: null })
  for (const wider of ["auto", "full-access"]) expect(keptAcross(row(wider), CLAUDE_MODES)).toBeNull()
  expect(keptAcross(row("bypassPermissions", CLAUDE_MODES), codex)).toBeNull()
})
