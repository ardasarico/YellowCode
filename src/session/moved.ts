// The part of a chat from before it moved to another provider. It stays above the new session's items, with ids of its
// own, and nothing in it goes on: what still ran there stopped with that session.
import type { ToolKind } from "../agent/tools.ts"
import { type Between, buildHandoff, type Handoff, HEADS, leftOutLine } from "./handoff.ts"
import { shownItems } from "./rewind.ts"
import { toolItem } from "./tool-item.ts"
import type { ChatImage, Item, ItemId, Session, SystemEvent, ToolCall } from "./types.ts"
import { forWalk } from "./walk.ts"

// `ids` are the top-level ones; `byId` has the steps of subagents too.
export type Moved = { ids: ItemId[]; byId: Record<ItemId, Item> }

const PREFIX = "moved-"

export const isMoved = (id: ItemId): boolean => id.startsWith(PREFIX)

const parts = new WeakMap<ItemId[], Session>()

// The older part as a chat of its own, for what walks over a chat; null when nothing moved here.
export function movedPart(session: Session): Session | null {
  const { moved, turnFrom: _, ...rest } = forWalk(session)
  if (!moved) return null
  const known = parts.get(moved)
  if (known) return known
  const part: Session = { ...rest, items: moved, carried: [], unfinished: [], rewound: null, turn: null }
  parts.set(moved, part)
  return part
}

const partOf = (list: Item[]): Moved => ({
  ids: list.map((item) => item.id),
  byId: Object.fromEntries(list.map((item) => [item.id, item])),
})

const withLast = ({ ids, byId }: Moved, item: Item): Moved => ({
  ids: [...ids, item.id],
  byId: { ...byId, [item.id]: item },
})

function stopped(tool: ToolCall): ToolCall {
  const agent = tool.agent?.state === "running" ? { ...tool.agent, state: "stopped" as const } : tool.agent
  return {
    ...tool,
    agent,
    status: tool.status === "running" ? "stopped" : tool.status,
    taskId: null,
    ...(tool.local ? { local: { told: true } } : {}),
  }
}

// The older part as it is, for a session that starts in this one's place.
export function movedOf(session: Session): Moved {
  const { byId, moved = [] } = forWalk(session)
  const kept: Moved = { ids: [...moved], byId: {} }
  const keep = (id: ItemId): void => {
    const item = byId[id]
    if (!item) return
    kept.byId[id] = item
    if (item.kind === "tool") for (const child of item.children) keep(child)
  }
  for (const id of moved) keep(id)
  return kept
}

// The older part as text once more, for a session whose first prompt, which it went out with, is taken back.
export const movedAgain = ({ byId, moved }: Session, window: number, cwd: string): Handoff =>
  buildHandoff({ items: [], byId, moved, rewound: null }, window, cwd)

// What a session leaves for the one that takes its place: its own older part, and the chat it shows now. `from` is the
// provider the chat comes from, which is not `name`, the session's own, when nothing was said there.
export function leaving(session: Session, name: string): { moved: Moved; from: string } {
  const { items, byId, rewound, moved: before = [] } = forWalk(session)
  const own = shownItems(items, rewound).flatMap((id) => byId[id] ?? [])
  // A message the provider never took is no chat.
  const said = own.some(
    (item) => (item.kind === "user" && !item.held && item.queue !== "not sent") || (item.kind === "tool" && item.local),
  )
  const kept = movedOf(session)
  const last = byId[before.at(-1) ?? ""]
  if (!said) {
    if (last?.kind !== "system" || !last.moved || last.moved.left !== undefined) return { moved: kept, from: name }
    kept.ids.pop()
    delete kept.byId[last.id]
    return { moved: kept, from: last.moved.from }
  }
  const idOf = (id: ItemId) => `${PREFIX}${before.length}-${id}`
  // False for one that says nothing without its session.
  const add = (item: Item): boolean => {
    const id = idOf(item.id)
    if (item.kind === "tool") {
      const children = item.children.filter((child) => byId[child] && add(byId[child]))
      kept.byId[id] = { ...stopped(item), id, children: children.map(idOf) }
    } else if (item.kind === "user") {
      if (item.held) return false
      const { uuid, ...message } = item
      const was = item.queue === null && uuid !== undefined ? { was: uuid } : {}
      kept.byId[id] = { ...message, ...was, id, queue: item.queue === null ? null : "not sent" }
    } else if (item.kind === "text" || item.kind === "thinking") kept.byId[id] = { ...item, id, streaming: false }
    else if (item.kind === "ask") {
      if (!byId[item.toolUseId]) return false
      const { mcp: _, ownPlan: __, ...ask } = item
      const status = item.status === "pending" ? "cancelled" : item.status
      kept.byId[id] = { ...ask, id, toolUseId: idOf(item.toolUseId), status }
    } else if (item.kind === "shell-end" || (item.kind === "system" && item.retry)) return false
    else kept.byId[id] = { ...item, id }
    return true
  }
  for (const item of own) if (add(item)) kept.ids.push(idOf(item.id))
  return { moved: kept, from: name }
}

// The chat of `leaving` with the line under it that says where it moved.
export const movedTo = (moved: Moved, line: string, between: Between): Moved =>
  withLast(moved, {
    kind: "system",
    id: `${PREFIX}${moved.ids.length}-line`,
    text: line,
    level: "info",
    moved: { from: between.from, to: between.to },
  })

const KINDS: Record<string, [ToolKind, string]> = {
  Edited: ["edit", "Edit"],
  Wrote: ["write", "Write"],
  Deleted: ["delete", "Delete"],
  Moved: ["move", "Move"],
  Read: ["read", "Read"],
  Search: ["search", "Search"],
}

function callOf(line: string, id: ItemId): ToolCall {
  const [name = "", ...rest] = line.split(" ")
  const [kind, title] = KINDS[name] ?? (["other", name] as const)
  const call = toolItem({ id, name: title, kind, title, mcp: null })
  return { ...call, status: "done", input: null, summary: rest.join(" "), lineOnly: true }
}

type Entry = { head: string; text: string }

// The entries of a block. One saved before they were marked has only its messages' heads to go by.
function entriesIn(body: string, token: string | null): Entry[] {
  const mark = ` [${token}]`
  const lines = body.split("\n")
  const known = token !== null && lines.some((line) => line.endsWith(mark))
  const found: { head: string; lines: string[] }[] = []
  lines.forEach((line, at) => {
    const old = lines[at - 1] === "" && (line === HEADS.user || line === HEADS.text)
    if (known ? line.endsWith(mark) : old) found.push({ head: known ? line.slice(0, -mark.length) : line, lines: [] })
    else found.at(-1)?.lines.push(line)
  })
  return found.map(({ head, lines: text }) => ({ head, text: text.join("\n").trimEnd() }))
}

const LABEL = /\[Image (\d+)\]/g

// The conversations that went ahead of a prompt, as far as their text tells: messages whole, calls as one line. `own`
// are the prompt's images that did not come along with them.
export function readMoved(
  blocks: { token: string | null; body: string }[],
  images: ChatImage[],
): Moved & { own: ChatImage[] } {
  const list: Item[] = []
  let first = images.length + 1
  const id = () => `${PREFIX}text-${list.length}`
  // Its images are numbered after the prompt's own, and in the message after each other.
  const user = (text: string): Item => {
    const mine: ChatImage[] = []
    const labelled = text.trim().replace(LABEL, (_, n: string) => {
      first = Math.min(first, Number(n))
      const image = images[Number(n) - 1]
      const name = `Image ${mine.length + 1}`
      mine.push(image ? { ...image, name } : { name, mediaType: "", data: null, path: null })
      return `[${name}]`
    })
    return { kind: "user", id: id(), text: labelled, images: mine, to: null, queue: null }
  }
  const line = (text: string, moved: SystemEvent["moved"]): Item => ({
    kind: "system",
    id: id(),
    text,
    level: "info",
    ...(moved && { moved }),
  })
  const shell = (summary: string, own: boolean): Item => ({
    ...toolItem({ id: id(), name: "Bash", kind: "shell", title: "Bash", mcp: null }),
    status: "done",
    input: { command: summary },
    summary,
    ...(own ? { local: { told: true } } : {}),
  })
  for (const { token, body } of blocks)
    for (const { head, text } of entriesIn(body, token)) {
      const last = list.at(-1)
      if (head === HEADS.user) list.push(user(text))
      else if (head === HEADS.text) list.push({ kind: "text", id: id(), markdown: text, streaming: false })
      else if (head === HEADS.shell || head === HEADS.own) list.push(shell(text, head === HEADS.own))
      else if (head === HEADS.output) {
        if (last?.kind === "tool") last.result = text
      } else if (head === HEADS.moved) {
        const [, from = "", to = ""] = /^(.*?) → (.*?) · /.exec(text) ?? []
        list.push(line(text, { from, to }))
      } else {
        const left = Number(/^\[(\d+) earlier/.exec(head)?.[1])
        list.push(head === leftOutLine(left) ? line(head.slice(1, -1), { left }) : callOf(head, id()))
      }
    }
  return { ...partOf(list), own: images.slice(0, first - 1) }
}
