import type { Questions } from "../../agent/ask.ts"
import { ownAskQuestions, pagesOf } from "../../own-tools/ask-input.ts"
import { OWN_ASK } from "../../own-tools/names.ts"
import { askUserQuestionInput } from "./wire/messages.ts"

// AskUserQuestion's pages, or our own ask's pages or matrix; null for input the views cannot show.
export function questionsOf(name: string, input: unknown): Questions | null {
  if (name === OWN_ASK) return ownAskQuestions(input)
  const stock = name === "AskUserQuestion" ? askUserQuestionInput.safeParse(input).data : undefined
  return stock ? pagesOf(stock.questions) : null
}
