// What the agents ask besides permission, each in a form of its own: Copilot's questions come as an ACP form, Grok's
// questions and finished plans as requests of its own.
import { type Ask, type AskOutcome, type AskReply, onceOption, type QuestionPage } from "../../agent/ask.ts"
import { formAnswers } from "../shared/form-answers.ts"
import { schemaFields } from "../shared/elicitation.ts"
import { at, listAt, stringAt } from "./wire.ts"
import { isRecord } from "../../json.ts"

const DECLINED: AskOutcome = { status: "denied", said: "", why: "declined", note: "" }
const CHAT: AskOutcome = { ...DECLINED, why: "chat" }

export type Question = {
  // The call it belongs to, by the agent's id.
  call: string | null
  ask: Pick<Ask, "kind" | "tool" | "title" | "input" | "target" | "options" | "questions" | "plan">
  settle(reply: AskReply): { result: unknown; outcome: AskOutcome }
  // What the agent hears when the turn is stopped over it.
  cancelled: unknown
}
// One YellowCode turns down unseen, with what the chat says about it.
export type TurnedDown = { now: unknown; notice: string }

// ACP's `elicitation/create`, a form with a JSON schema.
export function elicitation(params: unknown, agent: string): Question | TurnedDown {
  const title = stringAt(params, "message") ?? "A question"
  const schema = at(params, "requestedSchema")
  const fields = stringAt(params, "mode") === "url" ? [] : schemaFields(schema)
  if (fields === null)
    return {
      now: { action: "decline" },
      notice: `${agent} asked for a secret in a form. YellowCode does not take secrets, so it said no.`,
    }
  return {
    call: stringAt(params, "toolCallId"),
    ask: {
      kind: "question",
      tool: { name: "ask_user", kind: "question", mcp: null },
      title: "question",
      input: { message: title, requestedSchema: schema ?? null },
      target: title,
      options: [...(fields.length > 0 ? [] : [onceOption("yes", "allow", "Yes")]), onceOption("no", "deny", "No")],
      questions: { form: { title, fields } },
      plan: null,
    },
    settle(reply) {
      if (reply.type === "option" && reply.option === "yes")
        return { result: { action: "accept", content: {} }, outcome: { status: "allowed" } }
      if (reply.type !== "answers") {
        const chat = reply.type === "declined" && reply.chat
        return { result: { action: "decline" }, outcome: chat ? CHAT : DECLINED }
      }
      const content = reply.answers.fields
      const outcome: AskOutcome = { status: "answered", answers: formAnswers(content), notes: {} }
      return { result: { action: "accept", content }, outcome }
    },
    cancelled: { action: "cancel" },
  }
}

// Grok's question tool; its answers go by the question's own text.
export function grokQuestions(params: unknown): Question {
  const questions = listAt(params, "questions").filter(isRecord)
  const pages = questions.map((question): QuestionPage => {
    const text = stringAt(question, "question") ?? ""
    return {
      key: text,
      header: stringAt(question, "header") ?? "Question",
      question: text,
      multi: question["multiSelect"] === true,
      gallery: false,
      custom: true,
      options: listAt(question, "options").flatMap((option) => {
        const label = stringAt(option, "label")
        const description = stringAt(option, "description")
        return label === null ? [] : [{ label, description: description || null, preview: null, image: null }]
      }),
    }
  })
  return {
    call: stringAt(params, "toolCallId"),
    ask: {
      kind: "question",
      tool: { name: "ask_user_question", kind: "question", mcp: null },
      title: "question",
      input: { questions },
      target: pages.map((page) => page.question).join("\n"),
      options: [],
      questions: { pages },
      plan: null,
    },
    settle(reply) {
      if (reply.type !== "answers") {
        const chat = reply.type === "declined" && reply.chat
        return { result: { outcome: chat ? "chat_about_this" : "cancelled" }, outcome: chat ? CHAT : DECLINED }
      }
      const { values, notes } = reply.answers
      const given = pages.flatMap(({ key }): [string, string[]][] => {
        const note = notes[key]?.trim()
        const all = [...(values[key] ?? []), ...(note ? [note] : [])]
        return all.length > 0 ? [[key, all]] : []
      })
      return {
        result: { outcome: "accepted", answers: Object.fromEntries(given) },
        outcome: {
          status: "answered",
          answers: Object.fromEntries(given.map(([key, all]) => [key, all.join(", ")])),
          notes: {},
        },
      }
    },
    cancelled: { outcome: "cancelled" },
  }
}

// The plan's own data goes ahead of its text.
const FRONT = /^---\n[\s\S]*?\n---\n+/

// A yes leaves plan mode and builds in the same turn; a no stays in it, with what the user typed or a question back.
export function grokPlan(params: unknown): Question {
  const text = (stringAt(params, "planContent") ?? "").replace(FRONT, "")
  return {
    call: stringAt(params, "toolCallId"),
    ask: {
      kind: "plan",
      tool: { name: "exit_plan_mode", kind: "plan", mcp: null },
      title: "plan",
      input: null,
      target: "",
      options: [
        { ...onceOption("yes", "allow", ""), label: null },
        { ...onceOption("no", "deny", ""), label: null, note: true },
      ],
      questions: null,
      plan: { text, path: null, fixed: true },
    },
    settle(reply) {
      if (reply.type === "option" && reply.option === "yes")
        return { result: { outcome: "approved" }, outcome: { status: "allowed" } }
      const note = (reply.type === "option" ? reply.note : null)?.trim() ?? ""
      const result = note === "" ? { outcome: "cancelled" } : { outcome: "revise", feedback: note }
      return { result, outcome: { ...DECLINED, said: note, note } }
    },
    cancelled: { outcome: "cancelled" },
  }
}
