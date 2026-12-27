import type { AgentEvent } from "../agent/events.ts"
import type { ToolCall } from "./types.ts"

// A call as it starts.
export function toolItem(
  start: Pick<Extract<AgentEvent, { type: "tool.start" }>, "id" | "name" | "kind" | "title" | "mcp">,
): ToolCall {
  return {
    kind: "tool",
    id: start.id,
    name: start.name,
    toolKind: start.kind,
    title: start.title,
    server: start.mcp?.server ?? null,
    inputText: "",
    input: undefined,
    summary: "",
    detail: null,
    background: false,
    status: "running",
    result: "",
    children: [],
    patch: null,
    createdFile: false,
    content: null,
    images: [],
    unchanged: false,
    count: null,
    files: [],
    questions: null,
    outcome: null,
    agent: null,
    taskId: null,
  }
}
