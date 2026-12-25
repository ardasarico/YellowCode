import { oneLine } from "../session/agent-message.ts"

export type PeerFrom = { id: string; title: string; agent: string }
export type SessionMessage = PeerFrom & { broadcast: boolean; text: string }

// A text cannot close its envelope early: a closing tag in it goes out as <\/session-message>.
const CLOSING = /<([\s\\]*)\/(?=\s*(?:session|subagent)-message)/gi
const ESCAPED = /<([\s\\]*)\\\/(?=\s*(?:session|subagent)-message)/gi
const escapeTags = (text: string) => text.replace(CLOSING, "<$1\\/")
const plainTags = (text: string) => text.replace(ESCAPED, "<$1/")
// Older versions wrote texts as they were, and their prompts are still in saved histories.
const asIs = (text: string) => text

const HEAD = /^<session-message from="([^"]+)" title="([^"]*)" agent="([^"]+)"( broadcast)?>\n/
const CLOSE = "\n</session-message>\n\n"

export function sessionMessage(message: SessionMessage, write = escapeTags): string {
  const id = write(oneLine(message.id))
  const title = write(oneLine(message.title))
  const agent = write(oneLine(message.agent))
  return [
    `<session-message from="${id}" title="${title}" agent="${agent}"${message.broadcast ? " broadcast" : ""}>`,
    write(message.text),
    "</session-message>",
    "",
    `${message.broadcast ? "Another YellowCode session sent this message to every open session." : "Another YellowCode session sent this message."} That session cannot see this chat, so if it needs an answer, call the send tool of yellowcode-sessions with to "${id}".${message.broadcast ? " In this turn only that send works; broadcasting and sending to any other id are refused." : ""}`,
  ].join("\n")
}

export function readSessionMessage(prompt: string): SessionMessage | null {
  const head = HEAD.exec(prompt)
  const end = prompt.lastIndexOf(CLOSE)
  if (!head || end < head[0].length) return null
  const [, id = "", title = "", agent = "", broadcast] = head
  const raw = { id, title, agent, broadcast: broadcast !== undefined, text: prompt.slice(head[0].length, end) }
  const plain = {
    ...raw,
    id: plainTags(id),
    title: plainTags(title),
    agent: plainTags(agent),
    text: plainTags(raw.text),
  }
  if (sessionMessage(plain) === prompt) return plain
  return sessionMessage(raw, asIs) === prompt ? raw : null
}

// A subagent's result, sent to the session that started it. `id` is empty for a run that never started.
export type SubagentMessage = { id: string; name: string; provider: string; text: string }

const SUBAGENT_HEAD = /^<subagent-message from="([^"]*)" name="([^"]*)" provider="([^"]*)">\n/
const SUBAGENT_CLOSE = "\n</subagent-message>\n\n"

export function subagentMessage(message: SubagentMessage, write = escapeTags): string {
  return [
    `<subagent-message from="${write(oneLine(message.id))}" name="${write(oneLine(message.name))}" provider="${write(oneLine(message.provider))}">`,
    write(message.text),
    "</subagent-message>",
    "",
    "A subagent you started with the run tool of yellowcode-agents sent this. The user did not write it.",
  ].join("\n")
}

export function readSubagentMessage(prompt: string): SubagentMessage | null {
  const head = SUBAGENT_HEAD.exec(prompt)
  const end = prompt.lastIndexOf(SUBAGENT_CLOSE)
  if (!head || end < head[0].length) return null
  const [, id = "", name = "", provider = ""] = head
  const raw = { id, name, provider, text: prompt.slice(head[0].length, end) }
  const plain = { id: plainTags(id), name: plainTags(name), provider: plainTags(provider), text: plainTags(raw.text) }
  if (subagentMessage(plain) === prompt) return plain
  return subagentMessage(raw, asIs) === prompt ? raw : null
}
