import { z } from "zod"
import { shownItems } from "./rewind.ts"
import type { ItemId, Session, ToolCall } from "./types.ts"
import { forWalk, itemsOf } from "./walk.ts"

export type TodoState = "pending" | "active" | "done"
export type Todo = { id: string; text: string; state: TodoState }

const fields = z.record(z.string(), z.unknown())
const record = (value: unknown): Record<string, unknown> => fields.safeParse(value).data ?? {}
const text = (value: unknown) => (typeof value === "string" ? value : "")

function stateOf(status: unknown): TodoState | null {
  if (status === "in_progress") return "active"
  if (status === "completed") return "done"
  if (status === "pending") return "pending"
  return null
}

// Reads Claude's TodoWrite / TaskCreate / TaskUpdate inputs; an agent that sends todo events never gets here.
function apply(list: Todo[], tool: ToolCall): Todo[] {
  const input = record(tool.input)
  if (tool.name === "TodoWrite" && Array.isArray(input.todos))
    return input.todos.map((entry, index) => {
      const todo = record(entry)
      return { id: String(index + 1), text: text(todo.content), state: stateOf(todo.status) ?? "pending" }
    })
  if (tool.name === "TaskCreate") {
    // The id comes with the result; until then the call stands in for it.
    const id = /Task #(\S+) created/.exec(tool.result)?.[1] ?? tool.id
    return [...list, { id, text: text(input.subject), state: "pending" }]
  }
  if (tool.name === "TaskUpdate") {
    const id = text(input.taskId)
    if (input.status === "deleted") return list.filter((todo) => todo.id !== id)
    return list.map((todo) =>
      todo.id === id
        ? { ...todo, text: text(input.subject) || todo.text, state: stateOf(input.status) ?? todo.state }
        : todo,
    )
  }
  return list
}

function mainTodoCalls(session: Session): ToolCall[] {
  const { items, rewound } = forWalk(session)
  const calls = itemsOf(session, "tool").filter((tool) => tool.toolKind === "todo" && tool.status !== "error")
  if (calls.length === 0 || !rewound) return calls
  const shown = new Set(shownItems(items, rewound))
  return calls.filter((call) => shown.has(call.id))
}

// An agent that tells its steps as a list has them in the session; the others' come from their todo calls.
export function todoList(session: Session): Todo[] {
  if (session.todos)
    return session.todos.map((todo) => ({ ...todo, state: todo.state === "running" ? "active" : todo.state }))
  return mainTodoCalls(session).reduce(apply, [])
}

export type TodoChange =
  | { kind: "planned"; count: number }
  | { kind: "started" | "finished" | "added"; text: string; more: number }

// What each call changed, for its line in the chat. Creations in a row read as one line on the last of them.
export function todoChanges(session: Session): Map<ItemId, TodoChange> {
  const calls = mainTodoCalls(session)
  const changes = new Map<ItemId, TodoChange>()
  let before: Todo[] = []
  let created = 0
  for (const [at, call] of calls.entries()) {
    created = call.name === "TaskCreate" ? created + 1 : 0
    const after = apply(before, call)
    const change = changeOf(call, before, after, calls[at + 1], created)
    if (change) changes.set(call.id, change)
    before = after
  }
  return changes
}

export const todoChange = (session: Session, id: ItemId): TodoChange | null => todoChanges(session).get(id) ?? null

function changeOf(
  call: ToolCall,
  before: Todo[],
  after: Todo[],
  next: ToolCall | undefined,
  created: number,
): TodoChange | null {
  if (call.name === "TaskList" || call.name === "TaskGet") return null
  if (call.name === "TaskCreate") return next?.name === "TaskCreate" ? null : { kind: "planned", count: created }
  if (before.length === 0) return { kind: "planned", count: after.length }
  const was = new Map(before.map((todo) => [todo.id, todo.state]))
  const started = after.filter((todo) => todo.state === "active" && was.get(todo.id) !== "active")
  const finished = after.filter((todo) => todo.state === "done" && was.get(todo.id) !== "done")
  const added = after.filter((todo) => !was.has(todo.id))
  const ordered = [
    ...started.map((todo) => ({ kind: "started" as const, text: todo.text })),
    ...finished.map((todo) => ({ kind: "finished" as const, text: todo.text })),
    ...added.map((todo) => ({ kind: "added" as const, text: todo.text })),
  ]
  const head = ordered[0]
  return head ? { ...head, more: ordered.length - 1 } : null
}
