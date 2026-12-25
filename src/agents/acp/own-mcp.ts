// YellowCode's own tools for one session: its ask, the memory, the subagents and other sessions, and the mods' tools.
// Both agents take them as MCP servers over HTTP, so they are served on 127.0.0.1 at a free port, one path per server,
// behind a key made for this session. The user's answer is the ask's result; while a call waits, a sign of life goes
// out, as Copilot gives a silent one up after three minutes.
import { randomBytes, timingSafeEqual } from "node:crypto"
import { z } from "zod"
import type { ClientTool } from "../../agent/agent.ts"
import type { Ask, AskOutcome, AskReply } from "../../agent/ask.ts"
import type { AgentEvent } from "../../agent/events.ts"
import type { AskId, ToolId } from "../../agent/ids.ts"
import { appVersion } from "../../build-info.ts"
import { log } from "../../log/log.ts"
import { callClientTool, mcpToolEntry } from "../../protocol/mcp-tools.ts"
import { OWN_ASK, OWN_ASK_SERVER } from "../../protocol/messages.ts"
import { NOT_SHOWN, QUESTION_TO_CHAT, SUBAGENT_ASK, TOOL_DECLINED } from "../../protocol/outgoing.ts"
import { ownAskAnswered, ownAskKeys } from "../../protocol/own-ask-text.ts"
import { OWN_ASK_DESCRIPTION, OWN_ASK_SCHEMA, OWN_ASK_TOOL } from "../../source/own-ask-tool.ts"
import { ownAskProblem, questionsOf } from "../claude/ask-input.ts"
import { ASK } from "./tools.ts"
import { at, stringAt } from "./wire.ts"

const PROTOCOL = "2025-06-18"
const ALIVE_MS = 20_000
const METHOD_NOT_FOUND = -32601

const ASK_TOOL = {
  name: ASK,
  description: OWN_ASK_DESCRIPTION.replaceAll("AskUserQuestion", "your own question tool"),
  inputSchema: OWN_ASK_SCHEMA,
  annotations: OWN_ASK_TOOL.annotations,
}

const request = z.looseObject({
  id: z.union([z.string(), z.number()]).optional(),
  method: z.string(),
  params: z.unknown().optional(),
})
const callOf = z.looseObject({ name: z.string(), arguments: z.unknown().optional() })

type Result = { content: { type: string; text: string }[]; isError: boolean }
const text = (said: string, isError = false): Result => ({ content: [{ type: "text", text: said }], isError })

// The call an ask came with, and the row it has in the chat.
export type Caller = { by: "main" | "subagent"; call: ToolId }

export type OwnTools = ReturnType<typeof serveOwnTools>

export function serveOwnTools(deps: {
  tools: readonly ClientTool[]
  // Who made the call; null while the agent has not told of it.
  caller(input: unknown, id: string | undefined): Caller | null
  tell(events: AgentEvent[]): void
  aliveMs?: number
}) {
  const key = Buffer.from(`Bearer ${randomBytes(32).toString("hex")}`)
  const servers = Map.groupBy(deps.tools, (tool) => tool.server)
  const names = [OWN_ASK_SERVER, ...servers.keys()]
  const open = new Map<AskId, { input: unknown; reply(result: Result): void }>()
  let asked = 0

  function settle(id: AskId, result: Result, outcome: AskOutcome): void {
    const known = open.get(id)
    if (!known) return
    open.delete(id)
    known.reply(result)
    deps.tell([{ type: "ask.close", id, outcome, at: Date.now() }])
  }

  function openAsk(input: unknown, call: string | undefined, signal: AbortSignal): Promise<Result> {
    const caller = deps.caller(input, call)
    if (caller?.by === "subagent") return Promise.resolve(text(SUBAGENT_ASK, true))
    const problem = ownAskProblem({ toolName: OWN_ASK, input: input ?? null })
    if (problem !== null) return Promise.resolve(text(`${NOT_SHOWN}${problem}.`, true))
    const id = `own-ask-${++asked}`
    const ask: Ask = {
      id,
      kind: "question",
      call: caller?.call ?? null,
      tool: { name: ASK, kind: "question", mcp: null },
      title: ASK,
      input,
      target: ownAskKeys(input).join("\n"),
      preview: null,
      writes: [],
      detail: "",
      reason: "",
      options: [],
      questions: questionsOf(OWN_ASK, input),
      plan: null,
      defaultNo: false,
      safety: false,
      by: null,
      own: { handle: id },
    }
    return new Promise((reply) => {
      open.set(id, { input, reply })
      signal.addEventListener("abort", () => settle(id, text(TOOL_DECLINED, true), { status: "cancelled" }))
      deps.tell([{ type: "ask.open", ask, at: Date.now() }])
    })
  }

  function run(server: string, params: unknown, signal: AbortSignal): Promise<Result> {
    if (server !== OWN_ASK_SERVER) return callClientTool(servers.get(server) ?? [], params)
    const call = callOf.safeParse(params).data
    const id = stringAt(params, "_meta", "com.github.copilot/toolCallId") ?? undefined
    return call?.name === ASK ? openAsk(call.arguments, id, signal) : Promise.resolve(text("Unknown tool", true))
  }

  // The answer to a call as an event stream, with a sign of life until it is there.
  function streamed(id: string | number, params: unknown, result: Promise<Result>, gone: () => void): Response {
    const token = at(params, "_meta", "progressToken")
    const encoder = new TextEncoder()
    const event = (body: object) =>
      encoder.encode(`event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", ...body })}\n\n`)
    let timer: ReturnType<typeof setInterval> | undefined
    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        let progress = 0
        timer = setInterval(() => {
          controller.enqueue(
            token === undefined
              ? encoder.encode(": waiting\n\n")
              : event({ method: "notifications/progress", params: { progressToken: token, progress: ++progress } }),
          )
        }, deps.aliveMs ?? ALIVE_MS)
        const answer = await result
        clearInterval(timer)
        try {
          controller.enqueue(event({ id, result: answer }))
          controller.close()
        } catch {
          // The agent gave the call up.
        }
      },
      cancel() {
        clearInterval(timer)
        gone()
      },
    })
    return new Response(stream, { headers: { "content-type": "text/event-stream", "cache-control": "no-store" } })
  }

  async function handle(server: string, given: Request): Promise<Response> {
    const message = request.safeParse(await given.json().catch(() => null)).data
    if (!message) return new Response(null, { status: 400 })
    const { id, method, params } = message
    if (id === undefined) return new Response(null, { status: 202 })
    const reply = (body: object) => Response.json({ jsonrpc: "2.0", id, ...body })
    if (method === "initialize") {
      const wanted = z.looseObject({ protocolVersion: z.string() }).safeParse(params).data?.protocolVersion
      return reply({
        result: {
          protocolVersion: wanted ?? PROTOCOL,
          capabilities: { tools: {} },
          serverInfo: { name: server, version: appVersion },
        },
      })
    }
    if (method === "ping") return reply({ result: {} })
    if (method === "tools/list")
      return reply({
        result: { tools: server === OWN_ASK_SERVER ? [ASK_TOOL] : (servers.get(server) ?? []).map(mcpToolEntry) },
      })
    if (method !== "tools/call")
      return reply({ error: { code: METHOD_NOT_FOUND, message: `Method not found: ${method}` } })
    const stopped = new AbortController()
    given.signal.addEventListener("abort", () => stopped.abort())
    const result = run(server, params, stopped.signal)
    return given.headers.get("accept")?.includes("text/event-stream")
      ? streamed(id, params, result, () => stopped.abort())
      : reply({ result: await result })
  }

  const http = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    // An answer may take the user as long as they like.
    idleTimeout: 0,
    fetch(given) {
      const said = Buffer.from(given.headers.get("authorization") ?? "")
      if (said.length !== key.length || !timingSafeEqual(said, key)) return new Response(null, { status: 401 })
      const server = new URL(given.url).pathname.slice(1)
      if (!names.includes(server)) return new Response(null, { status: 404 })
      return given.method === "POST" ? handle(server, given) : new Response(null, { status: 405 })
    },
    error(error) {
      log.error("a tool of YellowCode failed", error)
      return new Response(null, { status: 500 })
    },
  })

  return {
    names,
    // As ACP's `mcpServers`.
    servers: () =>
      names.map((name) => ({
        type: "http",
        name,
        url: `http://127.0.0.1:${http.port}/${name}`,
        headers: [{ name: "Authorization", value: key.toString() }],
      })),
    // False for an ask that is not one of these.
    answer(id: AskId, reply: AskReply): boolean {
      const known = open.get(id)
      if (!known) return false
      if (reply.type === "answers") {
        const { said, answers, notes } = ownAskAnswered(known.input, reply.answers)
        settle(id, text(said), { status: "answered", answers, notes })
        return true
      }
      const chat = reply.type === "declined" && reply.chat
      const said = chat ? QUESTION_TO_CHAT : TOOL_DECLINED
      settle(id, text(said, true), { status: "denied", said, why: chat ? "chat" : "declined", note: "" })
      return true
    },
    // The turn is over or stopped, so nobody waits for these any more.
    cancel(): void {
      for (const id of open.keys()) settle(id, text(TOOL_DECLINED, true), { status: "cancelled" })
    },
    close(): Promise<void> {
      return http.stop(true)
    },
  }
}
