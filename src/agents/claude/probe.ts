// A claude that keeps no session and runs no turn, for what it tells of itself. No model request goes out.
// Customizations stay off, and no SDK MCP server is named, so claude starts no hook or server and writes no MCP log.
// The settings' env and apiKeyHelper still count: what it reads goes to the API address they name, a project's too once
// its folder is trusted.
import { z } from "zod"
import { hostEnv, projectArgs } from "./connection/cli.ts"
import { stdioTransport } from "../shared/stdio.ts"
import { createReplies } from "../shared/replies.ts"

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
  const replies = createReplies<unknown>({
    ended: (subtype) => `claude did not answer ${subtype}`,
    late: (subtype) => `claude did not answer ${subtype}`,
  })
  void (async () => {
    for await (const raw of claude.messages) {
      const answer = reply.safeParse(raw)
      if (answer.success) {
        const { request_id: id, subtype, response } = answer.data.response
        const waiting = replies.take(Number(id))
        if (typeof waiting !== "object") continue
        if (subtype === "success") waiting.resolve(response)
        else waiting.reject(new Error(`claude did not answer ${waiting.what}`))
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
    replies.end()
  })()
  const ask: AskClaude = (subtype, fields = {}) =>
    replies.ask(subtype, null, (id) =>
      claude.send({ type: "control_request", request_id: String(id), request: { subtype, ...fields } }),
    )
  const timer = setTimeout(() => void claude.close(), limitMs)
  try {
    return await use(ask)
  } finally {
    clearTimeout(timer)
    await claude.close()
  }
}
