import type { ProtocolMessage } from "./wire/messages.ts"
import { readAgentMessage } from "../../session/agent-message.ts"
import { imagesOf, textOf } from "./draft.ts"
import type { EventDraft } from "../../agent/events.ts"

const numbered = (index: number) => `Image ${index + 1}`

const SHELL_CONTEXT_BLOCK =
  /^<bash-input>[\s\S]*?<\/bash-input>\n<bash-stdout>[\s\S]*?<\/bash-stdout><bash-stderr>[\s\S]*?<\/bash-stderr>$/

// Walks back one block at a time; a regex over all of them backtracks exponentially.
export function stripShellContext(text: string): string {
  let rest = text
  for (;;) {
    const trimmed = rest.trimEnd()
    if (!trimmed.endsWith("</bash-stderr>")) return rest
    let start = trimmed.lastIndexOf("<bash-input>")
    while (start >= 0 && !SHELL_CONTEXT_BLOCK.test(trimmed.slice(start)))
      start = start === 0 ? -1 : trimmed.lastIndexOf("<bash-input>", start - 1)
    if (start < 0) return rest
    rest = trimmed.slice(0, start).trimEnd()
  }
}

// A user line as the chat shows it. `!` commands that went out after the message are shown on their own rows.
export function userOf(
  message: Extract<ProtocolMessage, { type: "user" }>,
): Omit<Extract<EventDraft, { type: "user" }>, "type"> {
  const content = message.message.content
  const raw = typeof content === "string" ? content : textOf(content)
  const images = typeof content === "string" ? [] : imagesOf(content, numbered)
  const text = stripShellContext(raw)
  const envelope = readAgentMessage(text)
  return {
    prompt: message.uuid ?? null,
    text: envelope ? envelope.text : text,
    images,
    to: envelope ? { task: envelope.id, name: envelope.name } : null,
    history: message.isReplay === true,
    cutPoint: message.uuid !== undefined,
  }
}
