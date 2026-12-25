// `codex app-server` speaks JSON-RPC 2.0 over stdio, one JSON object per line, without the "jsonrpc" field.
// A Transport moves whole messages (the stdio one, or a replay of a fixture); `rpcClient` pairs requests with their
// responses on top of it.
import { z } from "zod"
import { parseJson } from "../../json.ts"
import { log } from "../../log/log.ts"
import { holdsSecret } from "../../memory/store.ts"
import type { SessionEnd } from "../../session/types.ts"
import { describeExit } from "../claude/connection/process.ts"
import { LINE_LIMIT, splitLines } from "../shared/lines.ts"
import { printable } from "../../text.ts"

// `stderr`: the last lines the process wrote there, for the screen only, as they can quote the conversation.
export type Exit = { code: number | null; signal: string | null; stderr?: string[] }

const EXIT_MS = 1000
const DYING_MS = 500
const STDERR_WAIT_MS = 200
const STDERR_TAIL = 5
const STDERR_WIDTH = 500
// Beside what memory refuses: a sign-in header, and a line of a key's body.
const CREDENTIAL = /\b(?:authorization|cookie)\b["']?\s*[:=]|^(?=.*\d)[A-Za-z0-9+/]{40,}={0,2}$/i

// How the chat says that an agent's process went away on its own.
export async function crashOf(name: string, exited: Promise<Exit>): Promise<SessionEnd> {
  const exit = await Promise.race([exited, Bun.sleep(EXIT_MS).then(() => null)])
  if (!exit) return { text: `${name} stopped responding`, detail: [] }
  return describeExit({ code: exit.code, signal: exit.signal, stderr: exit.stderr ?? [] }, name)
}

// What a failed start throws: when the process died under it, how it went. A write to one that has just ended fails
// in its own words, so the exit is asked for, not the error.
export async function startFailure(name: string, exited: Promise<Exit>, error: unknown): Promise<unknown> {
  const dead = await Promise.race([exited.then(() => true), Bun.sleep(DYING_MS).then(() => false)])
  return dead ? new Crashed(await crashOf(name, exited)) : error
}

// A start that failed because the process died. The message is safe to log; `end` also has its last lines, kept
// private so that logging the error whole leaves them out.
export class Crashed extends Error {
  readonly #end: SessionEnd
  constructor(end: SessionEnd) {
    super(end.text)
    this.#end = end
  }
  get end(): SessionEnd {
    return this.#end
  }
}

export type Transport = {
  // Each line of stdout as JSON (a line that is not JSON as a string). Ends when the process exits or `close` runs.
  messages: AsyncIterable<unknown>
  send(message: unknown): void
  exited: Promise<Exit>
  close(): Promise<void>
}

export type RpcId = number | string

export type Incoming =
  // `at` is when app-server sent it (`emittedAtMs`).
  | { type: "notification"; method: string; params: unknown; at: number | null }
  | { type: "request"; id: RpcId; method: string; params: unknown }
  // A line app-server wrote that is not a JSON-RPC message.
  | { type: "unreadable" }

export class RpcError extends Error {
  constructor(
    readonly method: string,
    readonly code: number,
    message: string,
    readonly data?: unknown,
  ) {
    super(`${method}: ${message} (${code})`)
  }
}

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

export type Queue<T> = { push(item: T): void; end(): void; items: AsyncIterable<T> }

export function queue<T>(): Queue<T> {
  const items: T[] = []
  let ended = false
  let wake: (() => void) | null = null
  const notify = () => {
    wake?.()
    wake = null
  }
  async function* read(): AsyncIterable<T> {
    for (;;) {
      const item = items.shift()
      if (item !== undefined) yield item
      else if (ended) return
      // oxlint-disable-next-line no-await-in-loop -- waits for the next item
      else await new Promise<void>((resolve) => (wake = resolve))
    }
  }
  return {
    push(item) {
      items.push(item)
      notify()
    },
    end() {
      ended = true
      notify()
    },
    items: read(),
  }
}

export type SpawnOptions = {
  command: string[]
  cwd: string
  env: Record<string, string>
  // stderr is the agent's log, never protocol.
  onStderr?: (text: string) => void
  // Who the log lines and errors name; codex app-server when not given.
  name?: string
}

export function stdioTransport(options: SpawnOptions): Transport & { pid: number } {
  const name = options.name ?? "codex app-server"
  const child = Bun.spawn(options.command, {
    cwd: options.cwd,
    env: options.env,
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
  })
  const tail: string[] = []
  const lines = queue<unknown>()
  let open = true

  void (async () => {
    const decoder = new TextDecoder()
    let buffer = ""
    let scanned = 0
    for await (const chunk of child.stdout) {
      buffer += decoder.decode(chunk, { stream: true })
      for (let end = buffer.indexOf("\n", scanned); end >= 0; end = buffer.indexOf("\n")) {
        const line = buffer.slice(0, end).trim()
        buffer = buffer.slice(end + 1)
        if (line === "") continue
        const json = parseJson(line)
        lines.push(json.ok ? json.value : line)
      }
      scanned = buffer.length
      if (buffer.length > LINE_LIMIT) {
        log.warn(`${name} wrote a line over the limit`, { limit: LINE_LIMIT })
        child.kill("SIGKILL")
        break
      }
    }
    lines.end()
  })()

  const errors = (async () => {
    let count = 0
    for await (const line of splitLines(child.stderr)) {
      // Its text can quote the conversation, so only debug logging keeps it.
      if (count++ === 0) log.warn(`${name} wrote to stderr`)
      log.debug(`${name} stderr`, line)
      options.onStderr?.(line)
      // A progress line redraws itself after each \r, so only its last state is kept.
      const shown = printable(line.slice(line.lastIndexOf("\r") + 1)).replaceAll("\t", " ")
      if (!shown.trim() || holdsSecret(shown) || CREDENTIAL.test(shown.trim())) continue
      tail.push(shown.slice(0, STDERR_WIDTH))
      if (tail.length > STDERR_TAIL) tail.shift()
    }
  })().catch((error: unknown) => log.warn(`cannot read ${name} stderr`, error))

  const exited = child.exited.then(async (): Promise<Exit> => {
    // Its last lines can still be on the way, and a process it left behind can hold the pipe open.
    await Promise.race([errors, Bun.sleep(STDERR_WAIT_MS)])
    return { code: child.exitCode, signal: child.signalCode, ...(tail.length > 0 ? { stderr: [...tail] } : {}) }
  })

  // A process that has just ended takes no more: a write throws, or rejects later for a large message. Its exit says
  // what happened, so either is only logged.
  const lost = (error: unknown) => log.warn(`cannot write to ${name}`, String(error))
  const write = (step: () => unknown) => {
    try {
      Promise.resolve(step()).catch(lost)
    } catch (error) {
      lost(error)
    }
  }

  return {
    pid: child.pid,
    messages: lines.items,
    send(message) {
      if (!open) throw new Error(`${name} is closed`)
      const line = JSON.stringify(message) + "\n"
      write(() => child.stdin.write(line))
      write(() => child.stdin.flush())
    },
    exited,
    async close() {
      if (open) {
        open = false
        write(() => child.stdin.end())
      }
      // Ending stdin asks app-server to exit; it gets a moment before it is killed.
      const done = await Promise.race([exited.then(() => true), Bun.sleep(2_000).then(() => false)])
      if (!done) child.kill("SIGKILL")
      await exited
    },
  }
}

// An app-server that stays up but stops answering must not hold a turn, a send or the messages after them.
const REQUEST_MS = 60_000

export function rpcClient(transport: Transport): Rpc {
  let next = 0
  const pending = new Map<RpcId, { method: string; resolve(value: unknown): void; reject(error: Error): void }>()
  const incoming = queue<Incoming>()
  const seen = new Set<string>()
  let done = false

  void (async () => {
    for await (const raw of transport.messages) {
      const parsed = envelope.safeParse(raw)
      if (!parsed.success) {
        log.warn("codex: unreadable message from app-server")
        incoming.push({ type: "unreadable" })
        continue
      }
      const message = parsed.data
      if (message.method !== undefined) {
        if (message.id === undefined)
          incoming.push({
            type: "notification",
            method: message.method,
            params: message.params,
            at: message.emittedAtMs ?? null,
          })
        else incoming.push({ type: "request", id: message.id, method: message.method, params: message.params })
        continue
      }
      const waiting = message.id === undefined ? undefined : pending.get(message.id)
      if (!waiting || message.id === undefined) {
        const key = String(message.id)
        if (!seen.has(key)) log.warn(`codex: a response to no request (${key})`)
        seen.add(key)
        continue
      }
      pending.delete(message.id)
      if (message.error)
        waiting.reject(new RpcError(waiting.method, message.error.code, message.error.message, message.error.data))
      else waiting.resolve(message.result)
    }
    done = true
    for (const waiting of pending.values()) waiting.reject(new Error(`${waiting.method}: codex app-server ended`))
    pending.clear()
    incoming.end()
  })()

  const send = (message: unknown) => transport.send(message)

  return {
    request(method, params) {
      if (done) return Promise.reject(new Error(`${method}: codex app-server ended`))
      const own = next++
      let timer: ReturnType<typeof setTimeout> | undefined
      return new Promise((resolve, reject: (error: Error) => void) => {
        pending.set(own, { method, resolve, reject })
        timer = setTimeout(() => {
          pending.delete(own)
          // Its answer may still come; it is no surprise then.
          seen.add(String(own))
          reject(new Error(`${method}: codex app-server did not answer`))
        }, REQUEST_MS)
        try {
          send(params === undefined ? { id: own, method } : { id: own, method, params })
        } catch (error) {
          pending.delete(own)
          reject(error instanceof Error ? error : new Error(String(error)))
        }
      }).finally(() => clearTimeout(timer))
    },
    notify: (method, params) => send(params === undefined ? { method } : { method, params }),
    respond: (to, result) => send({ id: to, result }),
    fail: (to, code, message) => send({ id: to, error: { code, message } }),
    incoming: incoming.items,
    exited: transport.exited,
    close: () => transport.close(),
  }
}
