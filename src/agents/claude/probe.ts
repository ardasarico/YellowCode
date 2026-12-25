// A claude that keeps no session and runs no turn, for what it tells of itself. No model request goes out.
// Customizations stay off, and no SDK MCP server is named, so claude starts no hook or server and writes no MCP log.
// The settings' env and apiKeyHelper still count: what it reads goes to the API address they name, a project's too once
// its folder is trusted.
import { z } from "zod"
import { hostEnv, projectArgs } from "../../source/claude-cli.ts"
import { stdioTransport } from "../codex/transport.ts"

const ARGS = [
  "-p",
  "--input-format=stream-json",
  "--output-format=stream-json",
  "--verbose",
  "--safe-mode",
  "--no-session-persistence",
]

const reply = z.looseObject({
  type: z.literal("control_response"),
  response: z.looseObject({ subtype: z.string(), request_id: z.string(), response: z.unknown().optional() }),
})
const request = z.looseObject({ type: z.literal("control_request"), request_id: z.string() })

export type AskClaude = (subtype: string, fields?: Record<string, unknown>) => Promise<unknown>

// Closed once `use` is done, and after `limitMs` whatever it does; its open questions fail then.
export async function probing<T>(cwd: string, limitMs: number, use: (ask: AskClaude) => Promise<T>): Promise<T> {
  const claude = stdioTransport({
    command: ["claude", ...projectArgs(cwd), ...ARGS],
    cwd,
    env: hostEnv(),
    name: "claude",
  })
  const waiting = new Map<string, (answer: { ok: boolean; response: unknown } | null) => void>()
  void (async () => {
    for await (const raw of claude.messages) {
      const answer = reply.safeParse(raw)
      if (answer.success) {
        const { request_id: id, subtype, response } = answer.data.response
        waiting.get(id)?.({ ok: subtype === "success", response })
        waiting.delete(id)
        continue
      }
      // Nothing is served here; an answer keeps claude from waiting on it.
      const asked = request.safeParse(raw)
      if (asked.success)
        claude.send({
          type: "control_response",
          response: { subtype: "error", request_id: asked.data.request_id, error: "not served" },
        })
    }
    for (const done of waiting.values()) done(null)
    waiting.clear()
  })()
  let next = 0
  const ask: AskClaude = (subtype, fields = {}) =>
    new Promise<unknown>((resolve, reject) => {
      const id = `probe-${++next}`
      waiting.set(id, (answer) =>
        answer?.ok ? resolve(answer.response) : reject(new Error(`claude did not answer ${subtype}`)),
      )
      try {
        claude.send({ type: "control_request", request_id: id, request: { subtype, ...fields } })
      } catch (error) {
        waiting.delete(id)
        reject(error instanceof Error ? error : new Error(String(error)))
      }
    })
  const timer = setTimeout(() => void claude.close(), limitMs)
  try {
    return await use(ask)
  } finally {
    clearTimeout(timer)
    await claude.close()
  }
}
