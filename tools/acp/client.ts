// The client side of ACP (JSON-RPC 2.0, one message per line) for recordings: requests paired by id, permission asks
// answered by a scenario's policy, files served from disk, everything else refused.
import { readFile, writeFile } from "node:fs/promises"
import { parseJson } from "../../src/json.ts"
import { pick } from "../opencode/driver.ts"

export type Message = Record<string, unknown>
// The kind of the option to pick, or the whole answer to a request of the agent's own; undefined leaves it unanswered.
export type Answer = (method: string, params: unknown) => string | { result: unknown } | undefined

export type Connection = {
  request(method: string, params: unknown, timeoutMs?: number): Promise<Message>
  notify(method: string, params: unknown): void
  // The next message `match` accepts after the last one this returned, already arrived or not.
  until(what: string, match: (message: Message) => boolean, timeoutMs?: number): Promise<Message>
  onAsk(answer: Answer): void
  close(): Promise<void>
}

export type Line =
  | { kind: "out"; c: number; n: number; t: number; msg: unknown }
  | { kind: "in"; c: number; t: number; after: number; msg: unknown }
  | { kind: "exit"; c: number; t: number; after: number; code: number | null; signal: string | null }

const isMessage = (value: unknown): value is Message =>
  typeof value === "object" && value !== null && !Array.isArray(value)

const allowOnce: Answer = () => "allow_once"

const never = (what: string, ms: number) =>
  Bun.sleep(ms).then(() => {
    throw new Error(`nothing after ${ms} ms: ${what}`)
  })

export function connect(options: {
  command: string[]
  cwd: string
  env: Record<string, string | undefined>
  index: number
  started: number
  lines: Line[]
}): Connection {
  const { command, cwd, env, index: c, started, lines } = options
  const child = Bun.spawn(command, { cwd, env, stdin: "pipe", stdout: "pipe", stderr: "inherit" })
  const t = () => Date.now() - started
  const waiting = new Map<number, (reply: Message) => void>()
  const seen: Message[] = []
  let cursor = 0
  let sent = 0
  let next = 0
  let closing = false
  let policy = allowOnce

  const send = (message: Message) => {
    const msg = { jsonrpc: "2.0", ...message }
    lines.push({ kind: "out", c, n: sent, t: t(), msg })
    sent += 1
    void child.stdin.write(`${JSON.stringify(msg)}\n`)
    void child.stdin.flush()
  }

  async function reply(method: string, params: unknown): Promise<Message | undefined> {
    if (method === "fs/read_text_file")
      return { result: { content: await readFile(String(pick(params, "path")), "utf8") } }
    if (method === "fs/write_text_file") {
      await writeFile(String(pick(params, "path")), String(pick(params, "content")))
      return { result: null }
    }
    const answer = policy(method, params)
    if (typeof answer === "object") return answer
    if (method !== "session/request_permission") return { error: { code: -32601, message: "Method not found" } }
    if (answer === undefined) return undefined
    const rows = pick(params, "options")
    const row: unknown = Array.isArray(rows) ? rows.find((option) => pick(option, "kind") === answer) : undefined
    if (!row) throw new Error(`no ${answer} option`)
    return { result: { outcome: { outcome: "selected", optionId: pick(row, "optionId") } } }
  }

  function take(message: Message): void {
    seen.push(message)
    const id = message["id"]
    if (typeof message["method"] !== "string") {
      if (typeof id === "number") waiting.get(id)?.(message)
    } else if (id !== undefined)
      void reply(message["method"], message["params"]).then((answer) => answer && send({ id, ...answer }))
  }

  void (async () => {
    const decoder = new TextDecoder()
    let rest = ""
    for await (const chunk of child.stdout) {
      const rows = (rest + decoder.decode(chunk, { stream: true })).split("\n")
      rest = rows.pop() ?? ""
      for (const row of rows) {
        if (row.trim() === "") continue
        const json = parseJson(row)
        const msg = json.ok ? json.value : row
        lines.push({ kind: "in", c, t: t(), after: sent, msg })
        if (isMessage(msg)) take(msg)
      }
    }
    await child.exited
    if (!closing) lines.push({ kind: "exit", c, t: t(), after: sent, code: child.exitCode, signal: child.signalCode })
  })()

  return {
    request(method, params, timeoutMs = 60_000) {
      const id = next++
      const answered = new Promise<Message>((resolve) => waiting.set(id, resolve))
      send({ id, method, params })
      return Promise.race([answered, never(method, timeoutMs)])
    },
    notify: (method, params) => send({ method, params }),
    async until(what, match, timeoutMs = 60_000) {
      const end = Date.now() + timeoutMs
      while (Date.now() < end) {
        const at = seen.findIndex((message, index) => index >= cursor && match(message))
        const found = seen[at]
        if (found) {
          cursor = at + 1
          return found
        }
        // oxlint-disable-next-line no-await-in-loop -- polling a live agent
        await Bun.sleep(50)
      }
      throw new Error(`nothing after ${timeoutMs} ms: ${what}`)
    },
    onAsk(answer) {
      policy = answer
    },
    async close() {
      closing = true
      await child.stdin.end()
      const kill = setTimeout(() => child.kill(), 5000)
      await child.exited
      clearTimeout(kill)
    },
  }
}
