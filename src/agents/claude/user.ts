import type { ProtocolMessage } from "./wire/messages.ts"
import { readAgentMessage } from "../../session/agent-message.ts"
import { imagesOf, textOf } from "./draft.ts"
import type { EventDraft } from "../../agent/events.ts"

const numbered = (index: number) => `Image ${index + 1}`

const SHELL_CONTEXT_BLOCK =
  /^<bash-input>([\s\S]*?)<\/bash-input>\n<bash-stdout>([\s\S]*?)<\/bash-stdout><bash-stderr>([\s\S]*?)<\/bash-stderr>$/

type Shell = { command: string; output: string }

// The text without the `!` commands after it, and those commands, oldest first.
// Walks back one block at a time; a regex over all of them backtracks exponentially.
export function splitShellContext(text: string): { text: string; shells: Shell[] } {
  const shells: Shell[] = []
  let rest = text
  for (;;) {
    const trimmed = rest.trimEnd()
    if (!trimmed.endsWith("</bash-stderr>")) return { text: rest, shells }
    let start = trimmed.lastIndexOf("<bash-input>")
    let block = start < 0 ? null : SHELL_CONTEXT_BLOCK.exec(trimmed.slice(start))
    while (start > 0 && !block) {
      start = trimmed.lastIndexOf("<bash-input>", start - 1)
      block = start < 0 ? null : SHELL_CONTEXT_BLOCK.exec(trimmed.slice(start))
    }
    if (!block) return { text: rest, shells }
    const [, command = "", stdout = "", stderr = ""] = block
    shells.unshift({ command, output: stdout + stderr })
    rest = trimmed.slice(0, start).trimEnd()
  }
}

export const stripShellContext = (text: string): string => splitShellContext(text).text

// A user line as the chat shows it. A live session has the rows of its `!` commands already; one read back gets them
// from here.
export function userOf(
  message: Extract<ProtocolMessage, { type: "user" }>,
): Omit<Extract<EventDraft, { type: "user" }>, "type"> {
  const content = message.message.content
  const raw = typeof content === "string" ? content : textOf(content)
  const images = typeof content === "string" ? [] : imagesOf(content, numbered)
  const { text, shells } = splitShellContext(raw)
  const history = message.isReplay === true
  const envelope = readAgentMessage(text)
  return {
    prompt: message.uuid ?? null,
    text: envelope ? envelope.text : text,
    images,
    to: envelope ? { task: envelope.id, name: envelope.name } : null,
    history,
    cutPoint: message.uuid !== undefined,
    ...(history && shells.length > 0 ? { shells } : {}),
  }
}
