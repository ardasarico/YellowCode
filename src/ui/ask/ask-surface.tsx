import { createMemo, createSignal, Match, Switch } from "solid-js"
import type { AskReply, FormField, Matrix, QuestionPage } from "../../agent/ask.ts"
import type { Capabilities } from "../../agent/capabilities.ts"
import type { Ask, ChatImage, Session } from "../../session/types.ts"
import { itemsOf } from "../../session/walk.ts"
import { MatrixAsk } from "./matrix-ask.tsx"
import { PlanBand } from "./plan-band.tsx"
import { PermissionBand } from "./permission-band.tsx"
import { FormAsk } from "./form-ask.tsx"
import { QuestionAsk } from "./question-ask.tsx"
import { noteAnswer } from "./typing.ts"

// A view reads keys with its own useKeyboard. While it is open, App still takes Ctrl+C, the background, agents and
// sidebar actions, the page keys except in a plan, Esc for an open sidebar overlay, and every key while a mod pane has
// the focus; every other key reaches the view.
// The surface passes on only the first reply per ask; `answered` turns true once it is out, and the view then ignores
// keys.
export type AskViewProps = {
  ask: Ask
  width: number
  // The most rows the view may take; without it a view takes what its content needs.
  rows?: number
  // The agent's short name, for the notes' texts.
  agent: string
  answered: boolean
  onAnswer: (reply: AskReply) => void
  onOpenImages?: (images: ChatImage[], index: number) => void
  onOpenText?: (texts: { path: string; text: string; title?: string }[]) => void
  onPlanApproved?: () => void
}

export type AskSurfaceProps = Omit<AskViewProps, "onAnswer" | "answered"> & {
  caps: Pick<Capabilities, "askNote">
  onAnswer: (ask: Ask, reply: AskReply) => void
}

type Form = { title: string; fields: FormField[] }

export function pendingAsk(session: Session): Ask | null {
  const id = itemsOf(session, "ask").find((ask) => ask.status === "pending")?.id
  const ask = id === undefined ? undefined : session.byId[id]
  return ask?.kind === "ask" ? ask : null
}

export const asksQuestions = (ask: Pick<Ask, "toolKind">) => ask.toolKind === "question"

// An ask with no pages or matrix is shown as a plain permission with its options.
export function AskSurface(props: AskSurfaceProps) {
  const [answered, setAnswered] = createSignal(false)
  const answer = (reply: AskReply) => {
    if (answered()) return
    setAnswered(true)
    noteAnswer()
    props.onAnswer(props.ask, reply)
  }
  const view = createMemo((): { pages?: QuestionPage[]; matrix?: Matrix; form?: Form } | null => {
    const questions = props.ask.questions
    if (questions && "pages" in questions) return { pages: questions.pages }
    if (questions && "matrix" in questions) return { matrix: questions.matrix }
    // A form with nothing to fill in is a plain yes or no.
    if (questions && "form" in questions && questions.form.fields.some((field) => field.control.type !== "link"))
      return { form: questions.form }
    return null
  })
  return (
    <Switch
      fallback={
        <PermissionBand
          ask={props.ask}
          width={props.width}
          rows={props.rows}
          agent={props.agent}
          answered={answered()}
          onAnswer={answer}
          onOpenText={props.onOpenText}
          note={props.caps.askNote}
        />
      }
    >
      <Match when={props.ask.toolKind === "plan"}>
        <PlanBand
          ask={props.ask}
          width={props.width}
          agent={props.agent}
          answered={answered()}
          onAnswer={answer}
          onPlanApproved={props.onPlanApproved}
        />
      </Match>
      <Match when={view()?.form}>
        {(form) => (
          <FormAsk
            ask={props.ask}
            title={form().title}
            fields={form().fields}
            width={props.width}
            agent={props.agent}
            answered={answered()}
            onAnswer={answer}
          />
        )}
      </Match>
      <Match when={view()?.matrix}>
        {(matrix) => (
          <MatrixAsk
            ask={props.ask}
            matrix={matrix()}
            width={props.width}
            agent={props.agent}
            answered={answered()}
            onAnswer={answer}
          />
        )}
      </Match>
      <Match when={view()?.pages}>
        {(pages) => (
          <QuestionAsk
            ask={props.ask}
            pages={pages()}
            width={props.width}
            agent={props.agent}
            answered={answered()}
            onAnswer={answer}
            onOpenImages={props.onOpenImages}
          />
        )}
      </Match>
    </Switch>
  )
}
