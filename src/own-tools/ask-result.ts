// A question call's result text read back, for a call whose answer YellowCode did not see go out: an earlier session's, or
// one another program answered. It reads our own ask's and Claude's AskUserQuestion.
import type { AskOutcome } from "../agent/ask.ts"
import {
  DECLINED_WITH_NOTE,
  NOT_SHOWN,
  ownAskKeys,
  QUESTION_TO_CHAT,
  SUBAGENT_ASK,
  TOOL_DECLINED,
} from "./ask-answer.ts"

// `"<question>"="<answer>" notes: <note>` pairs, in stock's wording and ours; a matrix keys each pair by its row.
// The asked keys mark where each pair starts, so quotes, ". " and ", " may sit inside keys, answers and notes.
const CLOSING = /\. (?:You can now continue|Read the answers carefully)/g

export function answersInResult(
  text: string,
  keys: string[],
): { answers: Record<string, string>; notes: Record<string, string> } {
  const answers: Record<string, string> = {}
  const notes: Record<string, string> = {}
  const found = keys
    .map((key) => ({ key, from: text.indexOf(`"${key}"="`) }))
    .filter((entry) => entry.from >= 0)
    .toSorted((a, b) => a.from - b.from)
  found.forEach(({ key, from }, index) => {
    const start = from + key.length + 4
    const next = found[index + 1]
    let segment = next ? text.slice(start, next.from).replace(/, $/, "") : text.slice(start)
    if (!next) {
      const closing = [...segment.matchAll(CLOSING)].at(-1)
      segment = closing ? segment.slice(0, closing.index) : segment.replace(/\.$/, "")
    }
    const split = segment.indexOf('" notes: ')
    const answer = split >= 0 ? segment.slice(0, split) : segment.replace(/"$/, "")
    answers[key] = answer
    if (split >= 0 && split + 9 < segment.length) notes[key] = segment.slice(split + 9)
  })
  return { answers, notes }
}

// The words a no reached the model with, read back into why and the user's note.
export function denied(said: string): AskOutcome {
  if (said === QUESTION_TO_CHAT) return { status: "denied", said, why: "chat", note: "" }
  if (said === SUBAGENT_ASK) return { status: "denied", said, why: "subagent", note: "" }
  if (said.startsWith(NOT_SHOWN))
    return { status: "denied", said, why: "unshown", note: said.slice(NOT_SHOWN.length).replace(/\.$/, "") }
  const note = said.startsWith(DECLINED_WITH_NOTE)
    ? said.slice(DECLINED_WITH_NOTE.length)
    : said === TOOL_DECLINED
      ? ""
      : said
  return { status: "denied", said, why: "declined", note }
}

const isDenial = (said: string) =>
  said === QUESTION_TO_CHAT ||
  said === SUBAGENT_ASK ||
  said === TOOL_DECLINED ||
  said.startsWith(NOT_SHOWN) ||
  said.startsWith(DECLINED_WITH_NOTE)

// How a question call ended, read from its result alone, as for a call no live ask settled. An error in words of
// no denial is a failed call, not an answer.
export function resultOutcome(input: unknown, status: "done" | "error" | "stopped", result: string): AskOutcome | null {
  if (status === "stopped") return { status: "cancelled" }
  if (status === "error") return isDenial(result) ? denied(result) : null
  return { status: "answered", ...answersInResult(result, ownAskKeys(input)) }
}
