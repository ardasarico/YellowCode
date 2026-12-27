import { existsSync } from "node:fs"
import { resolve } from "node:path"
import { movedPart } from "./moved.ts"
import { patchCounts, shownItems } from "./rewind.ts"
import type { Hunk, ItemId, Session, ToolCall } from "./types.ts"

function changeCounts(patch: Hunk[]): string {
  const { plus, minus } = patchCounts(patch)
  return plus + minus > 0 ? ` +${plus} −${minus}` : ""
}

// The end of a long `!` output is enough for the replies about it.
const SHELL_LINES = 100

// A fence longer than any in the text, so the text cannot close it.
function fenced(text: string): string {
  const longest = Math.max(2, ...(text.match(/`+/g) ?? []).map((run) => run.length))
  const fence = "`".repeat(longest + 1)
  return `${fence}\n${text}\n${fence}`
}

function shellPart(tool: ToolCall): string {
  const lines = Bun.stripANSI(tool.result).trimEnd().split("\n")
  const left = lines.length - SHELL_LINES
  const shown = left > 0 ? [`… ${left} earlier ${left === 1 ? "line" : "lines"}`, ...lines.slice(left)] : lines
  const output = shown.join("\n")
  return `! ${tool.summary}${output === "" ? "" : `\n\n${fenced(output)}`}`
}

const FAILED_LINES = 8
const FAILED_WIDTH = 200

function failedOutput(tool: ToolCall, cwd: string): string {
  const text = cwd ? tool.result.replaceAll(`${cwd}/`, "") : tool.result
  const lines = text
    .trimEnd()
    .split("\n")
    .slice(-FAILED_LINES)
    .map((line) => line.trimEnd().slice(0, FAILED_WIDTH))
  return lines.some((line) => line !== "") ? `\n\`\`\`\n${lines.join("\n")}\n\`\`\`` : ""
}

function toolLine(tool: ToolCall, cwd: string, answered: boolean): string {
  const summary = cwd && tool.summary.startsWith(`${cwd}/`) ? tool.summary.slice(cwd.length + 1) : tool.summary
  const call = summary ? `${tool.name}(${summary})` : tool.name
  const counts = tool.patch ? changeCounts(tool.patch) : ""
  // A denied call's result is the agent's own wording, which the chat does not show either.
  const failed = tool.status === "error" ? ` · failed${answered ? failedOutput(tool, cwd) : ""}` : ""
  return `- ${call}${counts}${failed}`
}

// The shown conversation as Markdown: the user's messages, the agent's replies and one line per tool call. Thinking,
// quiet lines and tool output stay out, except the output of the user's `!` commands and the last lines of a failed
// call. What moved here from another provider comes first, under that one's name.
export function conversationMarkdown(
  session: Session,
  meta: { title: string; model: string; cwd: string; date: Date; agent: string },
): string {
  const { title, model, cwd, date, agent } = meta
  const day = date.toISOString().slice(0, 10)
  const parts = [`# ${title}`, `Exported from YellowCode on ${day}${model ? ` · ${model}` : ""}`]
  let speaker: string | null = null
  let tools: string[] = []
  const flushTools = () => {
    if (tools.length > 0) parts.push(tools.join("\n"))
    tools = []
  }
  const say = (who: string) => {
    flushTools()
    if (speaker !== who) parts.push(`## ${who}`)
    speaker = who
  }
  const write = ({ items, byId, rewound }: Session, ids: ItemId[], replies: string) => {
    // A call's last ask decides: one asked again leaves its earlier ask cancelled.
    const answers = new Map(
      items.flatMap((id) => {
        const item = byId[id]
        return item?.kind === "ask" ? [[item.toolUseId, item.status] as const] : []
      }),
    )
    for (const id of shownItems(ids, rewound)) {
      const item = byId[id]
      if (item?.kind === "user") {
        say("You")
        parts.push(item.to ? `To @${item.to.name}: ${item.text}` : item.text)
      } else if (item?.kind === "text" && !item.quiet && item.markdown.trim()) {
        say(replies)
        parts.push(item.markdown.trim())
      } else if (item?.kind === "tool" && item.local) {
        say("You")
        parts.push(shellPart(item))
      } else if (item?.kind === "tool" && !item.quiet) {
        if (speaker !== replies) say(replies)
        const answer = answers.get(item.id)
        tools.push(toolLine(item, cwd, answer !== "denied" && answer !== "cancelled"))
      } else if (item?.kind === "system" && item.moved) {
        flushTools()
        parts.push(`*${item.text}*`)
        speaker = null
      }
    }
  }
  const older = movedPart(session)
  let from = 0
  older?.items.forEach((id, at) => {
    const item = older.byId[id]
    if (item?.kind !== "system" || !item.moved || item.moved.left !== undefined) return
    write(older, older.items.slice(from, at + 1), item.moved.from || agent)
    from = at + 1
  })
  if (older) write(older, older.items.slice(from), agent)
  write(session, session.items, agent)
  flushTools()
  return `${parts.join("\n\n")}\n`
}

export function exportFileName(title: string, date: Date): string {
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48)
  return `${slug || "chat"}-${date.toISOString().slice(0, 10)}.md`
}

// The name, or the first `<stem>-<n><ext>` from 2 on that no file in `cwd` has.
export function freeExportName(cwd: string, name: string): string {
  const dot = name.lastIndexOf(".")
  const [stem, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ""]
  let free = name
  for (let n = 2; existsSync(resolve(cwd, free)); n++) free = `${stem}-${n}${ext}`
  return free
}
