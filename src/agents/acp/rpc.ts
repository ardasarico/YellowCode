// The client side of ACP on a transport: requests both ways, paired by id. Everything the agent writes is handled in the
// order it came, a reply included, so a turn never ends ahead of its last output.
import { z } from "zod"
import { log } from "../../log/log.ts"
import { RpcError, type RpcId } from "../shared/json-rpc.ts"
import { type Exit, type Transport } from "../shared/stdio.ts"

// For everything but a prompt, which takes as long as its turn.
const REQUEST_MS = 60_000
const NOT_FOUND = -32601

const id = z.union([z.number(), z.string()])
const envelope = z.looseObject({
  id: id.nullish(),
  method: z.string().optional(),
  params: z.unknown().optional(),
  result: z.unknown().optional(),
  error: z.looseObject({ code: z.number(), message: z.string(), data: z.unknown().optional() }).optional(),
})

export type Reply = { ok: true; result: unknown } | { ok: false; error: Error }

export type Handlers = {
  notification(method: string, params: unknown): void
  // False: YellowCode has nothing for that method, and the agent hears so.
  request(id: RpcId, method: string, params: unknown): boolean
  // A line that is no message.
  unreadable(): void
  // The agent's output ended; every open request has failed by then.
  ended(): void
}

export type AcpClient = {
  request(method: string, params: unknown, timeoutMs?: number): Promise<unknown>
  // `done` runs in the order of the agent's messages, and there is no time limit.
  call(method: string, params: unknown, done: (reply: Reply) => void): void
  notify(method: string, params: unknown): void
  respond(id: RpcId, result: unknown): void
  exited: Promise<Exit>
  close(): Promise<void>
}

export function acpClient(transport: Transport, name: string, handlers: Handlers): AcpClient {
  let next = 0
  let done = false
  const pending = new Map<RpcId, { method: string; done: (reply: Reply) => void }>()
  const send = (message: Record<string, unknown>) => transport.send({ jsonrpc: "2.0", ...message })

  function fail(to: RpcId, code: number, message: string): void {
    try {
      send({ id: to, error: { code, message } })
    } catch {
      // The agent is gone, and with it the one who asked.
    }
  }

  function take(raw: unknown): void {
    const parsed = envelope.safeParse(raw)
    if (!parsed.success) {
      log.warn(`${name}: a line that is no message`)
      return handlers.unreadable()
    }
    const message = parsed.data
    const own = message.id ?? null
    if (message.method !== undefined) {
      if (own === null) return handlers.notification(message.method, message.params)
      if (!handlers.request(own, message.method, message.params)) fail(own, NOT_FOUND, "Method not found")
      return
    }
    const waiting = own === null ? undefined : pending.get(own)
    if (!waiting || own === null) return
    pending.delete(own)
    waiting.done(
      message.error
        ? {
            ok: false,
            error: new RpcError(waiting.method, message.error.code, message.error.message, message.error.data),
          }
        : { ok: true, result: message.result },
    )
  }

  void (async () => {
    for await (const raw of transport.messages) {
      try {
        take(raw)
      } catch (error) {
        log.error(`${name}: cannot handle a message`, error)
        const asked = envelope.safeParse(raw).data
        if (asked?.method !== undefined && asked.id !== undefined && asked.id !== null)
          fail(asked.id, -32603, "Internal error")
        handlers.unreadable()
      }
    }
    done = true
    const left = [...pending.values()]
    pending.clear()
    for (const waiting of left) waiting.done({ ok: false, error: new Error(`${name} is not running`) })
    handlers.ended()
  })()

  function call(method: string, params: unknown, then: (reply: Reply) => void): number | null {
    if (done) {
      then({ ok: false, error: new Error(`${name} is not running`) })
      return null
    }
    const own = next++
    pending.set(own, { method, done: then })
    try {
      send({ id: own, method, params })
      return own
    } catch (error) {
      pending.delete(own)
      then({ ok: false, error: error instanceof Error ? error : new Error(String(error)) })
      return null
    }
  }

  return {
    call: (method, params, then) => void call(method, params, then),
    request(method, params, timeoutMs = REQUEST_MS) {
      let timer: ReturnType<typeof setTimeout> | undefined
      return new Promise<unknown>((resolve, reject: (error: Error) => void) => {
        const own = call(method, params, (reply) => (reply.ok ? resolve(reply.result) : reject(reply.error)))
        timer = setTimeout(() => {
          if (own !== null) pending.delete(own)
          reject(new Error(`${name} did not answer ${method}`))
        }, timeoutMs)
      }).finally(() => clearTimeout(timer))
    },
    notify: (method, params) => send({ method, params }),
    respond(to, result) {
      send({ id: to, result })
    },
    exited: transport.exited,
    close: () => transport.close(),
  }
}
