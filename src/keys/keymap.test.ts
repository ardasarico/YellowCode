import { expect, test } from "bun:test"
import { clashes, KEY_ACTIONS } from "./keymap.ts"
import { unusable } from "./keys.ts"

test("the default keys are usable and no two actions share one", () => {
  for (const action of KEY_ACTIONS) {
    expect(action.keys.map(unusable)).toEqual(action.keys.map(() => null))
    expect(clashes(action.id)).toEqual([])
  }
})

test("keys that type or have a fixed job are refused", () => {
  expect(unusable("g")).not.toBeNull()
  expect(unusable("enter")).not.toBeNull()
  expect(unusable("esc")).not.toBeNull()
  expect(unusable("ctrl+c")).not.toBeNull()
  expect(unusable("shift+enter")).toBeNull()
})
