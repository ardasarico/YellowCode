import { expect, test } from "bun:test"
import { createRelay } from "./relay.ts"

const call = { server: "yellowcode", caller: "ses_other", params: {} }

test("a call that comes before a session runs here goes to the other YellowCodes", async () => {
  const reply = { result: "theirs" }
  const relay = createRelay({ running: () => undefined, others: () => ({ relay: () => Promise.resolve(reply) }) })
  expect(await relay(call, new AbortController().signal)).toEqual(reply)
})
