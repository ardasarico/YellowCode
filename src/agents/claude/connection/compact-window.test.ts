import { expect, test } from "bun:test"
import { createSession } from "../../../session/session.ts"
import { parse } from "../wire/parse.ts"
import { createCompactWindow } from "./compact-window.ts"
import type { Requests } from "./requests.ts"

function start() {
  const sent: { line: string; resolve: (reply: unknown) => void; reject: (error: Error) => void }[] = []
  const requests: Requests = {
    send: (build) => new Promise((resolve, reject) => sent.push({ line: build("t"), resolve, reject })),
    settle: () => {},
    close: () => {},
  }
  const session = createSession()
  const size = createCompactWindow({ requests, session })
  const say = (line: object) => {
    const parsed = parse(JSON.stringify(line))
    if (parsed.kind !== "message") throw new Error(`not a message: ${parsed.key}`)
    size.onMessage(parsed.message)
  }
  const requesting = () => say({ type: "system", subtype: "status", status: "requesting", session_id: "s", uuid: "u" })
  const result = (command?: string) =>
    say({
      type: "result",
      subtype: "success",
      is_error: false,
      total_cost_usd: 0,
      duration_ms: 1,
      usage: { input_tokens: 1, output_tokens: 1 },
      ...(command === undefined ? {} : { local_command: command }),
    })
  // Answers the last ask and gives the size the meter then has.
  const answer = async (reply: unknown) => {
    const last = sent.at(-1)
    if (reply instanceof Error) last?.reject(reply)
    else last?.resolve(reply)
    await Bun.sleep(0)
    return session.state.usage.context.compactWindow
  }
  return { sent, size, requesting, result, answer }
}

const settled = () => Bun.sleep(350)

test("the compaction size is asked for with the first request, a model switch and the commands that set it", async () => {
  const { sent, size, requesting, result, answer } = start()
  size.model("opus")
  result("config")
  await settled()
  expect(sent).toHaveLength(0)
  requesting()
  expect(sent[0]?.line).toContain('"detail":"summary"')
  expect(await answer({ maxTokens: 1_000_000, autoWindowAhead: 400_000 })).toBe(400_000)

  requesting()
  result()
  result("effort")
  size.model("opus")
  await settled()
  expect(sent).toHaveLength(1)

  size.model("haiku")
  await settled()
  expect(await answer({ maxTokens: 200_000 })).toBe(200_000)
  result("autocompact")
  await settled()
  expect(await answer({ maxTokens: 150_000 })).toBe(150_000)
  expect(sent).toHaveLength(3)
})

test("only the last answer counts, and a failed one leaves the model's window", async () => {
  const { sent, size, requesting, result, answer } = start()
  requesting()
  result("config")
  await settled()
  expect(await answer({ maxTokens: 400_000 })).toBe(400_000)
  sent[0]?.resolve({ maxTokens: 1_000_000 })
  expect(await answer(null)).toBe(400_000)

  result("config")
  await settled()
  expect(await answer(new Error("unknown subtype"))).toBeNull()

  // An exit fails the open asks; the size stays for the claude that starts next.
  result("config")
  await settled()
  expect(await answer({ maxTokens: 400_000 })).toBe(400_000)
  result("config")
  await settled()
  size.dispose()
  expect(await answer(new Error("Claude Code exited"))).toBe(400_000)
})
