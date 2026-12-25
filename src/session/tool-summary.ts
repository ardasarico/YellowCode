import { oneLine } from "../text.ts"
import type { Task, ToolCall } from "./types.ts"
import { cutSummary } from "../agent/tools.ts"

// A message to a subagent, named after it.
export function messageSummary(to: string, text: string, tasks: Record<string, { name: string } | undefined>): string {
  const line = oneLine(text.split("\n")[0])
  const summary = line ? `${tasks[to]?.name || to} · ${line}` : tasks[to]?.name || to
  return cutSummary(summary)
}

// The agent starts a shell in the background, or the user sends a running one there with Ctrl+B.
export function isBackgroundShell(tool: ToolCall, task: Pick<Task, "background"> | null): boolean {
  return tool.toolKind === "shell" && tool.taskId !== null && (tool.background || task?.background === true)
}
