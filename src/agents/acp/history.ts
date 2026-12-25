// A session as the agent gives it back when it opens: the same updates as live ones, with the prompts among them.
import type { PromptImage } from "../../agent/agent.ts"
import type { AgentEvent } from "../../agent/events.ts"
import { withoutHandoff } from "../../session/handoff.ts"
import { identify, type Kept, type Past } from "./kept.ts"
import type { Profile } from "./profile.ts"
import { createTranslator } from "./translate.ts"
import { numberAt, type SessionUpdate } from "./wire.ts"

const MEDIA: PromptImage["mediaType"][] = ["image/png", "image/jpeg", "image/gif", "image/webp"]

type Given = { text: string; images: PromptImage[]; hidden: boolean }

// The prompts in the updates, each with the place of its first part. A prompt with an image comes in parts.
function promptsIn(updates: readonly SessionUpdate[], session: string): Map<number, Given> {
  const given = new Map<number, Given>()
  let last: { at: number; id: unknown } | null = null
  updates.forEach(({ update, session: from, meta }, at) => {
    if (from !== session || update?.sessionUpdate !== "user_message_chunk") return
    const { type, text = "", data, mimeType } = update.content
    const known = last && last.at === at - 1 && last.id === meta["messageId"] ? [...given.values()].at(-1) : undefined
    const one = known ?? { text: "", images: [], hidden: meta["hideFromScrollback"] === true }
    if (!known) given.set(at, one)
    const mediaType = MEDIA.find((media) => media === mimeType)
    if (type === "text") one.text += text
    else if (type === "image" && data && mediaType) one.images.push({ mediaType, base64: data })
    last = { at, id: meta["messageId"] }
  })
  return given
}

export function pastOf(profile: Profile, updates: readonly SessionUpdate[], session: string, kept: Kept): Past[] {
  const given = [...promptsIn(updates, session).values()].filter(({ hidden }) => !hidden)
  return identify(
    profile.id,
    given.map(({ text }) => text),
    kept,
  )
}

export function historyEvents(
  profile: Profile,
  updates: readonly SessionUpdate[],
  session: string,
  kept: Kept,
  cwd: string,
): AgentEvent[] {
  const translator = createTranslator(profile, cwd)
  const given = promptsIn(updates, session)
  const past = pastOf(profile, updates, session, kept)
  const events: AgentEvent[] = []
  let time = 0
  let timed = false
  let next = 0
  updates.forEach((one, at) => {
    const told = numberAt(one.meta, "agentTimestampMs")
    timed ||= told !== null
    const prompt = given.get(at)
    if (prompt) events.push(...translator.pastEnd(time, timed))
    time = told ?? time
    if (prompt) {
      const known = prompt.hidden ? null : past[next++]
      events.push(
        ...translator.past(
          known ? { id: known.id, text: withoutHandoff(known.text), images: prompt.images } : null,
          time,
        ),
      )
    } else if (one.update?.sessionUpdate !== "user_message_chunk") events.push(...translator.update(one, session, time))
  })
  events.push(...translator.pastEnd(time, timed))
  // The lists and the counts are the running session's to tell.
  return events.filter(({ type }) => type !== "seen" && type !== "lists" && !type.startsWith("context."))
}
