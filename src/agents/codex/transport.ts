// `codex app-server` speaks JSON-RPC 2.0 over stdio, one JSON object per line, without the "jsonrpc" field.
// `rpcClient` pairs requests with their responses on top of a Transport: the stdio one, or a replay of a fixture.
import { z } from "zod"
import { log } from "../../log/log.ts"
import { type RpcId, RpcError } from "../shared/json-rpc.ts"
import type { Exit, Transport } from "../shared/stdio.ts"
import { type ReplyErrors, createReplies } from "../shared/replies.ts"
import { createQueue } from "../shared/queue.ts"

export type Incoming =
  // `at` is when app-server sent it (`emittedAtMs`).
  | { type: "notification"; method: string; params: unknown; at: number | null }
  | { type: "request"; id: RpcId; method: string; params: unknown }
  // A line app-server wrote that is not a JSON-RPC message.
  | { type: "unreadable" }

export type Rpc = {
  request(method: string, params?: unknown): Promise<unknown>
  notify(method: string, params?: unknown): void
  respond(id: RpcId, result: unknown): void
  fail(id: RpcId, code: number, message: string): void
  // Notifications and server requests, in order. Ends when the transport does.
  incoming: AsyncIterable<Incoming>
  exited: Promise<Exit>
  close(): Promise<void>
}

const id = z.union([z.number(), z.string()])
const envelope = z.looseObject({
  id: id.optional(),
  method: z.string().optional(),
  params: z.unknown().optional(),
  emittedAtMs: z.number().optional(),
  result: z.unknown().optional(),
  error: z.looseObject({ code: z.number(), message: z.string(), data: z.unknown().optional() }).optional(),
})

// An app-server that stays up but stops answering must not hold a turn, a send or the messages after them.
const REQUEST_MS = 60_000

const ERRORS: ReplyErrors = {
  ended: (method) => `${method}: codex app-server ended`,
  late: (method) => `${method}: codex app-server did not answer`,
}

export function rpcClient(transport: Transport): Rpc {
  const replies = createReplies<unknown>(ERRORS)
  const incoming = createQueue<Incoming>()
  const strays = new Set<string>()

  void (async () => {
    for await (const raw of transport.messages) {
      const parsed = envelope.safeParse(raw)
      if (!parsed.success) {
        log.warn("codex: unreadable message from app-server")
        incoming.push({ type: "unreadable" })
        continue
      }
      const { id: own, method, params, emittedAtMs, result, error } = parsed.data
      if (method !== undefined) {
        if (own === undefined) incoming.push({ type: "notification", method, params, at: emittedAtMs ?? null })
        else incoming.push({ type: "request", id: own, method, params })
        continue
      }
      const waiting = typeof own === "number" ? replies.take(own) : undefined
      if (waiting === "late") continue
      if (!waiting) {
        const key = String(own)
        if (!strays.has(key)) log.warn(`codex: a response to no request (${key})`)
        strays.add(key)
        continue
      }
      if (error) waiting.reject(new RpcError(waiting.what, error.code, error.message, error.data))
      else waiting.resolve(result)
    }
    replies.end()
    incoming.end()
  })()

  const send = (message: unknown) => transport.send(message)

  return {
    request: (method, params) =>
      replies.ask(method, REQUEST_MS, (own) =>
        send(params === undefined ? { id: own, method } : { id: own, method, params }),
      ),
    notify: (method, params) => send(params === undefined ? { method } : { method, params }),
    respond: (to, result) => send({ id: to, result }),
    fail: (to, code, message) => send({ id: to, error: { code, message } }),
    incoming,
    exited: transport.exited,
    close: () => transport.close(),
  }
}
