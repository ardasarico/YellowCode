// claude's ask for a YellowCode tool that asks the user itself, such as `run`, which asks which model a subagent runs
// on. It gives way to that question, so the user gets one and not two.
import type { ClientTool } from "../../../agent/agent.ts"
import { log } from "../../../log/log.ts"
import { OWN_SERVERS } from "../../../own-tools/names.ts"
import { ownAskCall, type ProtocolMessage } from "../wire/messages.ts"
import { allowTool } from "../wire/outgoing.ts"

type Request = Extract<ProtocolMessage, { type: "control_request" }>["request"]
export type ToolAsk = Extract<Request, { subtype: "can_use_tool" }>

// A provider may still be listing its models; past this the user sees claude's ask.
const DECIDE_MS = 10_000

const toolInput = (input: unknown): Record<string, unknown> | null =>
  typeof input === "object" && input !== null && !Array.isArray(input) ? { ...input } : null

// The tool, when it is one YellowCode serves itself and claude asks only because of the mode. A rule or a hook of the
// user's, or auto mode's safety check, wants this very ask.
function askingTool(request: ToolAsk, tools: readonly ClientTool[]): ClientTool | undefined {
  const { mcp_server: server, decision_reason_type: reason } = request
  if (server?.source !== "sdk" || !OWN_SERVERS.includes(server.name)) return undefined
  if (reason !== undefined && reason !== "mode") return undefined
  if (request.matched_ask_rule || request.auto_mode_unchecked || request.requires_user_interaction) return undefined
  if (request.server_policy_ask_only === false || request.plan_floor_ask_only === false) return undefined
  return tools.find(
    (tool) => tool.asks && tool.server === server.name && request.tool_name === `mcp__${tool.server}__${tool.name}`,
  )
}

export function createOwnQuestions(send: (line: string) => void, clientTools: () => readonly ClientTool[]) {
  // Asks not decided on yet, by request id.
  const open = new Set<string>()
  // The calls let through, by tool_use id. Their tool is held to its question when the call comes, each time it comes.
  const letThrough = new Set<string>()

  return {
    // True when claude's ask waits for the tool's word. `keep` shows it after all.
    take(requestId: string, request: ToolAsk, keep: () => void): boolean {
      const tool = askingTool(request, clientTools())
      const input = toolInput(request.input)
      if (!tool || !input) return false
      open.add(requestId)
      const { promise: late, resolve } = Promise.withResolvers<boolean>()
      const timer = setTimeout(() => resolve(false), DECIDE_MS)
      void Promise.race([Promise.try(() => tool.asks?.(input) ?? false), late])
        .catch((error: unknown) => {
          log.warn("cannot tell whether a tool asks the user itself", String(error))
          return false
        })
        .then((yes) => {
          clearTimeout(timer)
          // claude took the ask back meanwhile, or is gone.
          if (!open.delete(requestId)) return
          if (!yes) return keep()
          letThrough.add(request.tool_use_id)
          send(allowTool(requestId, request.input))
        })
        .catch((error: unknown) => log.error("cannot show claude's ask", error))
      return true
    },
    cancel: (requestId: string): void => void open.delete(requestId),
    // Whether claude's ask for this `tools/call` was left out. A call that does not say whose it is counts as one, once
    // there was any.
    mustAsk(params: unknown): boolean {
      const id = ownAskCall.safeParse(params).data?.toolUseId
      return id ? letThrough.has(id) : letThrough.size > 0
    },
    close(): void {
      open.clear()
    },
  }
}

export type OwnQuestions = ReturnType<typeof createOwnQuestions>
