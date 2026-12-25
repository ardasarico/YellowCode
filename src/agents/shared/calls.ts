// What the adapters build a call's events from.
import type { ContextReport } from "../../agent/agent.ts"
import type { AgentEvent } from "../../agent/events.ts"
import type { ToolId } from "../../agent/ids.ts"
import { cutSummary } from "../../agent/tools.ts"
import { oneLine } from "../../text.ts"

type Ended = Extract<AgentEvent, { type: "tool.end" }>

// The first line of a text, for a call's row.
export const shortLine = (text: string): string => cutSummary(oneLine(text.split("\n")[0]))

// A path stays whole: the row cuts it from the start, so the file name stays. It is still drawn on one row.
export const pathLine = (path: string): string => (Bun.stripANSI(path).split("\n")[0] ?? "").replace(/\p{Cc}/gu, " ")

export const lineCount = (text: string): number => (text === "" ? 0 : text.replace(/\n$/, "").split("\n").length)

// The end of a call that wrote, ran and found nothing.
export function plainEnd(id: ToolId, status: Ended["status"], result: string): Ended {
  return {
    type: "tool.end",
    id,
    status,
    result,
    images: [],
    patch: null,
    created: false,
    content: null,
    unchanged: false,
    exitCode: null,
    count: null,
    outcome: null,
    background: false,
    task: null,
    files: [],
    at: 0,
  }
}

// For an agent with caps.context "total".
export const contextTotal = (model: string, used: number, window: number): ContextReport => ({
  model,
  used,
  window,
  categories: [],
  files: [],
  tools: [],
})
