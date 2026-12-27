import { expect, test } from "bun:test"
import type { ClientTool } from "../../agent/agent.ts"
import type { AgentEvent } from "../../agent/events.ts"
/* oxlint-disable no-await-in-loop -- each wait is for the event to come */
import { type Caller, serveOwnTools } from "./own-mcp.ts"

const PAGE = { question: "Tea or coffee?", header: "Drink", options: [{ label: "Tea" }, { label: "Coffee" }] }
const INPUT = { context: "", questions: [PAGE] }

const echo: ClientTool = {
  server: "mod-x",
  name: "echo",
  description: "",
  inputSchema: {},
  annotations: null,
  run: (input) => Promise.resolve({ text: JSON.stringify(input), error: false }),
}

function serve(caller: () => Caller | null = () => ({ by: "main", call: "c1" })) {
  const events: AgentEvent[] = []
  const own = serveOwnTools({ tools: [echo], caller, tell: (more) => events.push(...more), aliveMs: 20 })
  const call = (
    server: string,
    name: string,
    input: unknown,
    headers: Record<string, string> = {},
    abort?: AbortSignal,
  ) => {
    const at = own.servers().find((one) => one.name === server)
    return fetch(at?.url ?? "", {
      method: "POST",
      headers: {
        Authorization: at?.headers[0]?.value ?? "",
        Accept: "application/json, text/event-stream",
        ...headers,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 7,
        method: "tools/call",
        params: { name, arguments: input, _meta: { progressToken: 3 } },
      }),
      ...(abort ? { signal: abort } : {}),
    })
  }
  const asked = async () => {
    while (!events.some(({ type }) => type === "ask.open")) await Bun.sleep(1)
    return events.flatMap((one) => (one.type === "ask.open" ? [one.ask] : [])).at(-1)
  }
  return { own, call, events, asked }
}

test("only the session's agent reaches the tools", async () => {
  const { own, call } = serve()
  expect((await call("mod-x", "echo", {}, { Authorization: "Bearer other" })).status).toBe(401)
  expect(await (await call("mod-x", "echo", { a: 1 })).text()).toContain('{\\"a\\":1}')
  await own.close()
})

test("the ask waits for the user with signs of life, and their answer is its result", async () => {
  const { own, call, asked, events } = serve()
  const { body } = await call("yellowcode", "ask", INPUT)
  const ask = await asked()
  expect(ask).toMatchObject({ kind: "question", call: "c1" })
  const answers = { fields: {}, values: { "Tea or coffee?": ["Tea"] }, notes: {}, note: "" }
  let said = ""
  let answered = false
  for await (const part of body?.pipeThrough(new TextDecoderStream()) ?? []) {
    said += part
    // Answered once the second sign of life is there, however long that takes.
    if (answered || !said.includes('"method":"notifications/progress","params":{"progressToken":3,"progress":2}'))
      continue
    answered = own.answer(ask?.id ?? "", { type: "answers", answers })
  }
  expect(answered).toBe(true)
  expect(said).toContain('\\"Tea or coffee?\\"=\\"Tea\\"')
  expect(events.at(-1)).toMatchObject({ type: "ask.close", outcome: { status: "answered" } })
  await own.close()
})

test("an ask the agent gives up, or a stopped turn, closes it", async () => {
  const { own, call, asked, events } = serve()
  const stop = new AbortController()
  const gone = call("yellowcode", "ask", INPUT, {}, stop.signal).catch(() => null)
  await asked()
  stop.abort()
  await gone
  while (events.at(-1)?.type !== "ask.close") await Bun.sleep(1)
  events.length = 0
  const reply = call("yellowcode", "ask", INPUT).then((response) => response.text())
  await asked()
  own.cancel()
  expect(await reply).toContain('"isError":true')
  expect(events.at(-1)).toMatchObject({ type: "ask.close", outcome: { status: "cancelled" } })
  await own.close()
})

test("a subagent's ask is turned down unseen", async () => {
  const { own, call, events } = serve(() => ({ by: "subagent", call: "c2" }))
  expect(await (await call("yellowcode", "ask", INPUT)).text()).toContain("Only the main agent can ask")
  expect(events).toEqual([])
  await own.close()
})
