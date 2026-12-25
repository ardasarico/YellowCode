// A session YellowCode does not keep carries a marker with the pid of the YellowCode that made it, as the end of its
// title. Closing deletes it; one whose YellowCode is gone (a crash) is deleted by the next one that starts opencode.
/* oxlint-disable no-await-in-loop -- each page names the next */
import { z } from "zod"
import { log } from "../../log/log.ts"
import type { Query, Transport } from "./transport.ts"
import { dataOf, rawPage, rowsOf } from "./wire/envelope.ts"
import { session } from "./wire/session.ts"
import { alive } from "../../process.ts"
import { act, get } from "./ask.ts"

const SEARCH = "yc-child:"
const MARKED = /\(yc-child:(\d+)\)$/
const PAGE = "50"
const MAX_PAGES = 20

export const childTitle = (title = "YellowCode subagent", pid = process.pid) => `${title} (${SEARCH}${pid})`

export const isChild = (title: string | undefined) => title !== undefined && MARKED.test(title)

export async function deleteSession(transport: Transport, id: string): Promise<boolean> {
  return (await act(transport, { method: "DELETE", path: `/api/session/${id}` }))?.kind === "ok"
}

const active = dataOf(z.record(z.string(), z.unknown()))

// Whether a turn runs in the session, in any window. opencode does not say where an idle one is open.
export async function works(transport: Transport, id: string): Promise<boolean> {
  const path = "/api/session/active"
  const answer = await get(transport, path, active)
  return answer?.kind === "ok" && id in answer.value.data
}

// Whether no one has said anything in the session: no message, nothing running. What cannot be read counts as use.
export async function unused(transport: Transport, id: string): Promise<boolean> {
  const path = `/api/session/${id}/message`
  const answer = await get(transport, path, rawPage, { limit: "1" })
  return answer?.kind === "ok" && answer.value.data.length === 0 && !(await works(transport, id))
}

// Every folder's marked sessions whose YellowCode no longer runs.
export async function deleteLeftovers(transport: Transport): Promise<void> {
  const left: string[] = []
  let query: Query = { search: SEARCH, limit: PAGE }
  for (let count = 0; count < MAX_PAGES; count++) {
    const answer = await get(transport, "/api/session", rawPage, query)
    if (answer?.kind !== "ok") return
    for (const row of rowsOf(answer.value.data, session, "session")) {
      const pid = MARKED.exec(row.title ?? "")?.[1]
      if (pid !== undefined && !alive(Number(pid))) left.push(row.id)
    }
    const cursor = answer.value.cursor.next
    if (!cursor || answer.value.data.length < Number(PAGE)) break
    query = { cursor, limit: PAGE }
  }
  for (const id of left) if (!(await deleteSession(transport, id))) log.warn("opencode: a leftover session stayed")
  if (left.length > 0) log.info("opencode: leftover sessions deleted", { count: left.length })
}
