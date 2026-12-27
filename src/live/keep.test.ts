import { expect, test } from "bun:test"
import { NO_APPROVALS } from "../agents/pi/agent.ts"
import { modeRows, withAccess } from "../agents/codex/modes.ts"
import { CLAUDE_MODES } from "../agents/claude/lists.ts"
import type { ModeRow } from "../agent/lists.ts"
import { keptAcross, modeNow } from "./keep.ts"

const codex = modeRows(true, [])

test("a mode asked for counts while it is narrower than the one the session says it runs", () => {
  expect(modeNow(codex, "auto", "read-only")?.id).toBe("read-only")
  expect(modeNow(codex, "read-only", "full-access")?.id).toBe("read-only")
  expect(modeNow(codex, "full-access", undefined)?.id).toBe("full-access")
  expect(modeNow(codex, null, undefined)).toBeNull()
})

test("another provider takes plan, read only and manual in its own words, and a wider mode only as such", () => {
  const row = (id: string, rows = codex) => modeNow(rows, id, undefined)
  const kept = (from: string, rows: ModeRow[], to: ModeRow[]) => {
    const across = keptAcross(row(from, rows), to)
    return across && [across.mode?.id ?? null, across.wider]
  }
  const build = { ...NO_APPROVALS, id: "build", kind: "auto" as const }
  const plan = { ...NO_APPROVALS, id: "plan", kind: "plan" as const }
  expect(kept("plan", CLAUDE_MODES, codex)).toEqual(["plan", false])
  expect(kept("read-only", codex, CLAUDE_MODES)).toEqual(["plan", false])
  expect(kept("default", CLAUDE_MODES, codex)).toEqual(["read-only", false])
  expect(kept("default", CLAUDE_MODES, [build, plan])).toEqual(["build", true])
  for (const [from, rows] of [
    ["plan", codex],
    ["read-only", codex],
    ["default", CLAUDE_MODES],
  ] as const)
    expect(kept(from, rows, [NO_APPROVALS])).toEqual(["no-approvals", true])
  expect(kept("plan", CLAUDE_MODES, [])).toEqual([null, true])
  // One that refuses, or asks for all but what it trusts, counts as manual.
  const asksFirst = withAccess(codex, { approval: "untrusted", sandbox: { type: "workspaceWrite" }, profile: null })
  expect(kept("dontAsk", CLAUDE_MODES, codex)).toEqual(["read-only", false])
  expect(kept("dontAsk", CLAUDE_MODES, [NO_APPROVALS])).toEqual(["no-approvals", true])
  expect(kept("Default, asks first", asksFirst, CLAUDE_MODES)).toEqual(["default", false])
  for (const wider of ["auto", "full-access"]) expect(keptAcross(row(wider), CLAUDE_MODES)).toBeNull()
  expect(keptAcross(row("bypassPermissions", CLAUDE_MODES), codex)).toBeNull()
})
