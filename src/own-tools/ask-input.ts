// The input of our own ask, as a model gives it.
import { z } from "zod"
import type { QuestionPage, Questions } from "../agent/ask.ts"

const askPage = z.looseObject({
  question: z.string(),
  header: z.string(),
  multiSelect: z.boolean().optional(),
  gallery: z.boolean().optional(),
  options: z.array(
    z.looseObject({ label: z.string(), description: z.string().optional(), image: z.string().optional() }),
  ),
})

// Our own ask tool takes either question pages, in the shape of Claude's AskUserQuestion plus pictures, or one matrix.
// Counts and repeats are checked by ownAskProblem, so the model learns what to fix.
export const ownAskPages = z.looseObject({ questions: z.array(askPage) })
export const ownAskMatrix = z.looseObject({
  matrix: z.looseObject({
    question: z.string(),
    header: z.string(),
    rows: z.array(z.looseObject({ label: z.string() })),
    scale: z.array(z.string()),
  }),
})

const MOST_CHOICES = 4

const repeats = (texts: string[]) => new Set(texts).size < texts.length

const firstIssue = (error: z.ZodError) => {
  const issue = error.issues[0]
  return issue ? `${issue.path.join(".")}: ${issue.message}` : "the input does not match the schema"
}

// What the input breaks, in words for the model; null when it can be shown.
export function ownAskProblem(given: unknown): string | null {
  const input: object = typeof given === "object" && given !== null ? given : {}
  if (Object.hasOwn(input, "questions") === Object.hasOwn(input, "matrix"))
    return "give exactly one of questions or matrix"
  if (Object.hasOwn(input, "questions")) {
    const parsed = ownAskPages.safeParse(input)
    if (!parsed.success) return firstIssue(parsed.error)
    const questions = parsed.data.questions
    if (questions.length === 0) return "at least 1 question"
    if (questions.some((page) => page.options.length > MOST_CHOICES)) return "at most 4 options per question"
    if (questions.some((page) => page.options.length < 2)) return "at least 2 options per question"
    if (questions.some((page) => page.gallery && !page.options.every((option) => option.image)))
      return "every option in a gallery needs an image"
    if (repeats(questions.map((page) => page.question))) return "questions must be unique"
    return null
  }
  const parsed = ownAskMatrix.safeParse(input)
  if (!parsed.success) return firstIssue(parsed.error)
  const matrix = parsed.data.matrix
  if (matrix.scale.length > MOST_CHOICES) return "at most 4 steps in the scale"
  if (matrix.scale.length < 2) return "at least 2 steps in the scale"
  if (matrix.rows.length < 2) return "at least 2 rows"
  if (repeats(matrix.rows.map((row) => row.label))) return "row labels must be unique"
  return null
}

// The schemas are loose, so a field only the other tool declares may hold anything.
const textOf = (value: unknown) => (typeof value === "string" ? value : null)

type Page = {
  question: string
  header: string
  multiSelect?: boolean
  gallery?: boolean
  options: { label: string; description?: string; preview?: string; image?: string }[]
}

// Each page is filed under its question. Only our own ask's pages carry pictures, and only AskUserQuestion's previews.
export function pagesOf(pages: Page[]): Questions {
  return {
    pages: pages.map((page): QuestionPage => ({
      key: page.question,
      header: page.header,
      question: page.question,
      multi: page.multiSelect ?? false,
      gallery: page.gallery === true,
      custom: true,
      options: page.options.map((choice) => ({
        label: choice.label,
        description: choice.description ?? null,
        preview: textOf(choice.preview),
        image: textOf(choice.image),
      })),
    })),
  }
}

// The pages or the matrix; null for input the views cannot show.
export function ownAskQuestions(input: unknown): Questions | null {
  // A call that gets rejected is asked again, so only one that can be shown brings its context.
  const said = ownAskProblem(input) === null ? textOf(Reflect.get(Object(input), "context")) : null
  const context = said?.trim() ? { context: said.trim() } : {}
  const pages = ownAskPages.safeParse(input).data
  if (pages) return { ...pagesOf(pages.questions), ...context }
  const matrix = ownAskMatrix.safeParse(input).data?.matrix
  if (!matrix) return null
  const rows = matrix.rows.map((row) => row.label)
  return { matrix: { header: matrix.header, question: matrix.question, rows, scale: matrix.scale }, ...context }
}
