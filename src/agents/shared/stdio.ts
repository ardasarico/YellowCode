// An agent's own process that speaks JSON on its stdin and stdout, one message a line, and how it went when it ends.
import { constants } from "node:os"
import { parseJson } from "../../json.ts"
import { log } from "../../log/log.ts"
import { holdsSecret } from "../../memory/store.ts"
import type { SessionEnd } from "../../session/types.ts"
import { printable } from "../../text.ts"
import { splitLines } from "./lines.ts"
import { createQueue } from "./queue.ts"

// `stderr`: the last lines the process wrote there, for the screen only, as they can quote the conversation.
export type Exit = { code: number | null; signal: string | null; stderr?: string[] }

const EXIT_MS = 1000
const DYING_MS = 500
const STDERR_WAIT_MS = 200
const STDERR_TAIL = 5
const STDERR_WIDTH = 500
// Beside what memory refuses: a sign-in header, and a line of a key's body.
const CREDENTIAL = /\b(?:authorization|cookie)\b["']?\s*[:=]|^(?=.*\d)[A-Za-z0-9+/]{40,}={0,2}$/i

// An agent such as claude ends on some signals by exiting with 128 + its number themselves.
function signalName(code: number | null): string | null {
  if (code === null || code <= 128 || code >= 160) return null
  return Object.entries(constants.signals).find(([, number]) => number === code - 128)?.[0] ?? null
}

export function describeExit(name: string, exit: Exit): SessionEnd {
  const signal = exit.signal ?? signalName(exit.code)
  const text = signal
    ? `${name} stopped (${signal})`
    : exit.code
      ? `${name} exited with code ${exit.code}`
      : `${name} exited`
  return { text, detail: exit.stderr ?? [] }
}

// How the chat says that an agent's process went away on its own.
export async function crashOf(name: string, exited: Promise<Exit>): Promise<SessionEnd> {
  const exit = await Promise.race([exited, Bun.sleep(EXIT_MS).then(() => null)])
  if (!exit) return { text: `${name} stopped responding`, detail: [] }
  return describeExit(name, exit)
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

type SpawnOptions = {
  command: string[]
  cwd: string
  // An undefined value leaves the variable out.
  env: Record<string, string | undefined>
  // stderr is the agent's log, never protocol.
  onStderr?: (text: string) => void
  // Who the log lines and errors name.
  name: string
}

export function stdioTransport(options: SpawnOptions): Transport & { pid: number } {
  const { name } = options
  const child = Bun.spawn(options.command, {
    cwd: options.cwd,
    env: options.env,
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
  })
  const tail: string[] = []
  const lines = createQueue<unknown>()
  let open = true

  void (async () => {
    // One that died in the middle of a line did not finish it.
    for await (const line of splitLines(child.stdout, { unfinished: false })) {
      const json = parseJson(line)
      lines.push(json.ok ? json.value : line)
    }
  })()
    .catch((error: unknown) => {
      log.warn(`cannot read ${name} output`, error)
      child.kill("SIGKILL")
    })
    .finally(() => lines.end())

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
    messages: lines,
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
