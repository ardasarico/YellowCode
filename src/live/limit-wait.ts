// When a limit cuts a turn off, the session waits for the reset and goes on by itself, behind a setting. The clock is
// read each second rather than set as one long timer, so a computer that slept goes on as soon as it is awake. The wait
// ends with the session: nothing is sent once its window is closed.
import { type Accessor, createEffect, createMemo, createSignal, on, onCleanup, untrack } from "solid-js"
import type { Prompt } from "../agent/agent.ts"
import { draftFromMessage, expandDraft } from "../input/draft.ts"
import type { Session, TurnEnd, Usage } from "../session/types.ts"

// Sent when the turn had begun its work, which the message again would start over.
export const GO_ON = "Continue where you stopped."

// The agent's clock and this one can differ a little.
const MARGIN_MS = 20_000
const TICK_MS = 1000
// A limit that is still out after its reset is tried again after this long, this many times.
const AGAIN_MS = 5 * 60_000
const MOST_TRIES = 3

export type LimitWait = { until: number }

// When the limit that stopped a turn is free again; null while none is out, or the agent gave no time.
function limitReset({ warning, limits }: Usage): number | null {
  if (warning?.status === "rejected" && warning.resetsAt > 0) return warning.resetsAt
  const full = [limits.fiveHour, limits.week].flatMap((window) =>
    window && window.utilization >= 1 && window.resetsAt > 0 ? [window.resetsAt] : [],
  )
  return full.length > 0 ? Math.max(...full) : null
}

// The turn a limit cut off, while nothing came after it.
function cutOff(session: Session): TurnEnd | null {
  if (session.status !== "idle" || session.turn !== null || session.rewound !== null) return null
  const id = session.items.findLast((one) => ["turn-end", "user"].includes(session.byId[one]?.kind ?? ""))
  const last = id === undefined ? undefined : session.byId[id]
  return last?.kind === "turn-end" && last.error !== null && !last.interrupted ? last : null
}

// The refused message again, or the word to go on when the turn had answered or used a tool.
function resumeWith(session: Session): Pick<Prompt, "text" | "images"> {
  const at = session.items.findLastIndex((id) => session.byId[id]?.kind === "user")
  const user = session.byId[session.items[at] ?? ""]
  // Claude Code tells of the limit in a text of its own, which is no answer.
  const begun = session.items.slice(at + 1).some((id) => {
    const item = session.byId[id]
    return item?.kind === "tool" || (item?.kind === "text" && !item.local)
  })
  if (user?.kind !== "user" || user.from || user.to || begun) return { text: GO_ON, images: [] }
  return expandDraft(draftFromMessage(user.text, user.images))
}

export function createLimitWait(deps: {
  on: () => boolean
  session: Accessor<Session>
  // The reset the agent tells now, for one that moved; null when the limit is free or it did not say.
  stillOut: () => Promise<number | null>
  send: (message: Pick<Prompt, "text" | "images">) => void
  gaveUp: () => void
  now?: () => number
}): { waiting: Accessor<LimitWait | null>; cancel: () => void; tick: () => void } {
  const now = deps.now ?? Date.now
  // The turn whose wait the user cancelled, or that was sent again.
  const [done, setDone] = createSignal<string | null>(null)
  const [until, setUntil] = createSignal<number | null>(null)
  let tries = 0
  let asking = false

  // The last turn end from before a turn ran here: one read back from a saved session was refused long ago, and its
  // message must not go out by itself.
  const [ranAfter, setRanAfter] = createSignal<{ session: Session; end: string | undefined } | null>(null)
  createEffect(() => {
    const session = deps.session()
    if (session.turn === null) return
    const isEnd = (id: string) => session.byId[id]?.kind === "turn-end"
    setRanAfter({ session, end: untrack(() => session.items.findLast(isEnd)) })
  })

  const turn = createMemo(() => {
    const session = deps.session()
    const ran = ranAfter()
    const end = deps.on() && ran?.session === session ? cutOff(session) : null
    return end && end.id !== done() && end.id !== ran?.end && limitReset(session.usage) !== null ? end.id : null
  })
  createEffect(
    on([turn, () => limitReset(deps.session().usage)], ([id, reset]) => {
      if (id === null || reset === null) setUntil(null)
      else if (reset > now()) setUntil(reset + MARGIN_MS)
      else if (tries < MOST_TRIES) setUntil(now() + AGAIN_MS)
      else {
        setDone(id)
        deps.gaveUp()
      }
    }),
  )
  // A turn that went well, or was stopped, ends the count.
  createEffect(() => {
    const { items, byId } = deps.session()
    const last = byId[items.at(-1) ?? ""]
    if (last?.kind === "turn-end" && last.error === null) tries = 0
  })

  async function goOn(id: string): Promise<void> {
    asking = true
    const reset = await deps.stillOut().catch(() => null)
    asking = false
    if (untrack(turn) !== id) return
    if (reset !== null && reset > now()) return void setUntil(reset + MARGIN_MS)
    tries++
    setDone(id)
    deps.send(resumeWith(untrack(deps.session)))
  }

  const tick = () => {
    const [id, at] = untrack(() => [turn(), until()] as const)
    if (id !== null && at !== null && !asking && now() >= at) void goOn(id)
  }
  createEffect(() => {
    if (until() === null) return
    const timer = setInterval(tick, TICK_MS)
    onCleanup(() => clearInterval(timer))
  })

  return {
    waiting: () => {
      const at = until()
      return at === null ? null : { until: at }
    },
    cancel: () => setDone(untrack(turn)),
    tick,
  }
}
