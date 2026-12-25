// The search in what was said in saved sessions. opencode's own search looks at titles only, so the messages are read:
// a session of 100 MB takes about half a second.
/* oxlint-disable no-await-in-loop -- each page names the next */
import { z } from "zod"
import type { Found } from "../../agent/agent.ts"
import type { SessionHit, SessionRef } from "../../agent/sessions.ts"
import { withoutHandoff } from "../../session/handoff.ts"
import { finder } from "../shared/find-text.ts"
import type { Transport } from "./transport.ts"
import { answerOf, rawPage } from "./wire/envelope.ts"

const PAGE = "20"
const READERS = 2

const spoken = z.looseObject({
  text: z.string().optional(),
  content: z.array(z.looseObject({ type: z.string(), text: z.string().optional() })).optional(),
})

async function lineIn(
  transport: Transport,
  id: string,
  type: "user" | "assistant",
  find: ReturnType<typeof finder>,
  signal: AbortSignal,
): Promise<SessionHit["line"] | null> {
  const path = `/api/session/${id}/message`
  let cursor: string | null | undefined
  do {
    const query = { type, limit: PAGE, ...(cursor ? { cursor } : { order: "asc" }) }
    const reply = await transport.request({ method: "GET", path, query }).catch(() => null)
    const page = reply ? answerOf(reply, rawPage, path) : null
    if (page?.kind !== "ok") return null
    for (const row of page.value.data) {
      const { text, content = [] } = spoken.safeParse(row).data ?? {}
      const parts = content.flatMap((part) => (part.type === "text" && part.text ? [part.text] : []))
      const line = find(text === undefined ? parts.join("\n") : withoutHandoff(text))
      if (line) return line
    }
    cursor = page.value.data.length < Number(PAGE) ? null : page.value.cursor.next
  } while (cursor && !signal.aborted)
  return null
}

export async function searchSessions(
  transport: Transport,
  query: string,
  refs: SessionRef[],
  signal: AbortSignal,
  found: Found,
): Promise<void> {
  const find = finder(query)
  let next = 0
  const reader = async () => {
    for (let ref = refs[next++]; ref && !signal.aborted; ref = refs[next++]) {
      const line =
        (await lineIn(transport, ref.id, "user", find, signal)) ??
        (await lineIn(transport, ref.id, "assistant", find, signal))
      if (signal.aborted) return
      if (line) found.hit({ ref, line })
      found.done(ref)
    }
  }
  await Promise.all(Array.from({ length: READERS }, reader))
}
