// What our own ask gives the model back, the same from every agent that hosts it: the answers, or the words of a no.
import type { Answers, AskOutcome, AskReply } from "../agent/ask.ts"
import { ownAskMatrix, ownAskPages } from "./ask-input.ts"

export const TOOL_DECLINED = "The user declined this tool call."
// A note on its own reads like the tool's output, so it goes out as what the user said.
export const DECLINED_WITH_NOTE = "The user declined this tool call and said:\n"
export const QUESTION_TO_CHAT =
  "The user wants to talk this over in the chat instead of answering. Stop and wait for their message."
// Our own ask turns these calls down unseen; the problem or the reason follows.
export const NOT_SHOWN = "Not shown to the user. Fix this and ask again: "
export const SUBAGENT_ASK =
  "Only the main agent can ask the user. Do not ask again: finish your task and put this question in your final " +
  "report, so the main agent can ask it."

// The model sees notes only under a question's own key, so an additional note joins the last question's notes.
export function withAdditionalNote(
  notes: Record<string, string>,
  last: string | undefined,
  additionalNote: string,
): Record<string, string> {
  if (additionalNote === "" || last === undefined) return notes
  const extra = `Additional note: ${additionalNote}`
  return { ...notes, [last]: notes[last] ? `${notes[last]}\n${extra}` : extra }
}

// The keys our own ask's answers go under: a matrix's row labels, else each page's question.
export function ownAskKeys(input: unknown): string[] {
  const matrix = ownAskMatrix.safeParse(input).data?.matrix
  if (matrix) return matrix.rows.map((row) => row.label)
  return (ownAskPages.safeParse(input).data?.questions ?? []).map((page) => page.question)
}

// The answers in the words stock AskUserQuestion gives Claude.
export function ownAskAnswerText(
  input: unknown,
  answers: Record<string, string>,
  notes: Record<string, string | undefined>,
): string {
  const pairs = ownAskKeys(input)
    .filter((key) => answers[key] !== undefined)
    .map((key) => `"${key}"="${answers[key]}"${notes[key] ? ` notes: ${notes[key]}` : ""}`)
    .join(", ")
  const matrix = ownAskMatrix.safeParse(input).data?.matrix
  const body = matrix ? `"${matrix.question}": ${pairs}` : pairs
  return `Your questions have been answered: ${body}. You can now continue with these answers in mind.`
}

// The answers as an adapter gives them for our own ask. A page's extra note joins the last question's notes.
function ownAskAnswered(
  input: unknown,
  given: Answers,
): { said: string; answers: Record<string, string>; notes: Record<string, string> } {
  const keys = ownAskKeys(input)
  const answered = keys.filter((key) => given.values[key] !== undefined)
  const answers = Object.fromEntries(answered.map((key) => [key, given.values[key]?.join(", ") ?? ""]))
  const typed = Object.fromEntries(Object.entries(given.notes).filter(([, note]) => note !== ""))
  const last = ownAskMatrix.safeParse(input).success ? undefined : keys.at(-1)
  const notes = withAdditionalNote(typed, last, given.note.trim())
  return {
    said: ownAskAnswerText(input, answers, notes),
    answers,
    notes: Object.fromEntries(answered.flatMap((key) => (notes[key] ? [[key, notes[key]]] : []))),
  }
}

// What a reply to our own ask gives the model as its call's result, and what the chat keeps of it.
export function replyToOwnAsk(
  input: unknown,
  reply: AskReply,
): { said: string; refused: boolean; outcome: AskOutcome } {
  if (reply.type === "answers") {
    const { said, answers, notes } = ownAskAnswered(input, reply.answers)
    return { said, refused: false, outcome: { status: "answered", answers, notes } }
  }
  const chat = reply.type === "declined" && reply.chat
  const said = chat ? QUESTION_TO_CHAT : TOOL_DECLINED
  return { said, refused: true, outcome: { status: "denied", said, why: chat ? "chat" : "declined", note: "" } }
}
