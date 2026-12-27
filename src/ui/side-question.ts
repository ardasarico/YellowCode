// /btw: a question on the side goes to a copy of the session the agent does not keep; the conversation never sees it.
import { createSignal } from "solid-js"
import type { SideTurn } from "./btw-band.tsx"
import type { AppProps } from "./app.tsx"
import { log } from "../log/log.ts"
import { SAVED_NOTICE } from "./format.ts"
import type { SessionRef } from "../agent/sessions.ts"
import { settings } from "../settings/settings.ts"
import { modelRef } from "../models/choices.ts"

const SIDE_MS = 120_000
// Each question goes to a fresh copy of the session, which knows nothing of the ones before it.
const sidePrompt = (question: string, earlier: SideTurn[]) => {
  const before = earlier.flatMap((turn) =>
    turn.answer ? [`Side question: ${turn.question}\nYour answer: ${turn.answer}`] : [],
  )
  return (
    `A side question from the user, asked while the conversation goes on. Answer it briefly from what the conversation ` +
    `already holds, and change nothing. Your answer stays out of the conversation.\n\n` +
    (before.length > 0 ? `It follows these:\n\n${before.join("\n\n")}\n\nThe question now: ` : "") +
    question
  )
}

type SideProps = Pick<AppProps, "session" | "agent" | "oneShot" | "sessionRef" | "model" | "replay" | "readOnly">

export function useSideQuestion(
  props: SideProps,
  // `fresh`: the welcome screen, which has no band to show an answer in. `shown`: the band with the answers opens,
  // or goes.
  deps: { fresh: () => boolean; say: (text: string) => void; shown: (open: boolean) => void },
) {
  const [side, setSide] = createSignal<SideTurn[] | null>(null)
  const askNext = (question: string, earlier: SideTurn[]) => {
    const asked: SideTurn = { question, answer: undefined }
    setSide([...earlier, asked])
    let why = ""
    const failed = (reason: string) => (why = reason)
    void askSide(question, earlier, failed).then((said) => {
      // Nothing but blanks would leave the question with an empty space under it.
      if (said !== null && !said.trim()) log.warn("a side question got an empty answer")
      const answer = said?.trim() ? said : null
      setSide((shown) => shown?.map((turn) => (turn === asked ? { question, answer, why } : turn)) ?? null)
    })
  }
  const sideQuestion = (question: string): boolean => {
    if (!question) {
      deps.say("Type the question after /btw")
      return false
    }
    if (deps.fresh() && !props.readOnly && props.oneShot) {
      deps.say("Nothing to ask about yet")
      return false
    }
    if (!props.oneShot || props.replay !== null || props.readOnly || !sideRef()) {
      deps.say(props.readOnly ? SAVED_NOTICE : `Not available with ${props.agent.name} yet`)
      return false
    }
    // The prompt clears first; the band takes its place after.
    queueMicrotask(() => {
      askNext(question, [])
      deps.shown(true)
    })
    return true
  }
  const closeSide = () => {
    setSide(null)
    deps.shown(false)
  }
  // The id the session reports, which a /clear changes, else the one the agent started with.
  const sideRef = (): SessionRef | null => {
    const id = props.session.info?.id
    return id ? { agent: props.agent.id, id } : (props.sessionRef?.() ?? null)
  }
  const askSide = (question: string, earlier: SideTurn[], failed: (reason: string) => void): Promise<string | null> => {
    const from = sideRef()
    const model = settings.model ?? props.model()
    if (!props.oneShot || !from) return Promise.resolve(null)
    return props.oneShot(sidePrompt(question, earlier), process.cwd(), {
      from,
      model: model ? modelRef(model) : null,
      timeoutMs: SIDE_MS,
      failed,
    })
  }

  return { turns: side, ask: sideQuestion, next: askNext, close: closeSide }
}
