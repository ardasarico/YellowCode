import { expect, test } from "bun:test"
import { modelsOf } from "./lists.ts"

test("a model has the effort levels claude lists for it, and none when it lists none", () => {
  const rows = modelsOf([
    { value: "claude-opus-4-6", supportsEffort: true, supportedEffortLevels: ["low", "medium", "high", "max"] },
    { value: "claude-haiku-4-5-20251001" },
  ])
  expect(rows.map((row) => row.efforts.map(({ id }) => id))).toEqual([["low", "medium", "high", "max", "auto"], []])
})
