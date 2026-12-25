// What /resume does with saved threads beyond listing them: the search in what was said, and the delete.
/* oxlint-disable no-await-in-loop -- one thread after the other on one app-server */
import { z } from "zod"
import type { Found } from "../../agent/agent.ts"
import type { Outcome, PromptId } from "../../agent/ids.ts"
import type { SessionRef } from "../../agent/sessions.ts"
import { finder } from "../shared/find-text.ts"
import { type Rpc } from "./transport.ts"
import { RpcError } from "../shared/json-rpc.ts"
import { page, resultOf, thread, turn } from "./wire/thread.ts"
import { errorText } from "../../errors.ts"

const LEGACY = -32601
const occurrences = z.looseObject({ data: z.array(z.looseObject({ snippet: z.string() })) })
const searched = z.looseObject({ thread: z.looseObject({ id: z.string() }) })
const readResult = z.looseObject({ thread })

// Every thread with the query anywhere in its file, which includes what Codex added to it.
async function mentions(rpc: Rpc, query: string, signal: AbortSignal): Promise<Set<string>> {
  const found = new Set<string>()
  let cursor: string | null = null
  do {
    const listed: unknown = await rpc.request("thread/search", {
      searchTerm: query,
      ...(cursor === null ? {} : { cursor }),
    })
    const reply = resultOf(listed, page, "thread/search")
    if (reply.kind !== "ok") break
    for (const row of reply.value.data) found.add(searched.safeParse(row).data?.thread.id ?? "")
    cursor = reply.value.nextCursor
  } while (cursor !== null && !signal.aborted)
  return found
}

// A thread with legacy history has no search of its own, so its turns are read.
async function lineIn(rpc: Rpc, threadId: string, find: ReturnType<typeof finder>, signal: AbortSignal) {
  let cursor: string | null = null
  do {
    const listed: unknown = await rpc.request("thread/turns/list", {
      threadId,
      limit: 20,
      itemsView: "full",
      ...(cursor === null ? {} : { cursor }),
    })
    const reply = resultOf(listed, page, "thread/turns/list")
    if (reply.kind !== "ok") break
    for (const item of reply.value.data.flatMap((row) => turn.safeParse(row).data?.items ?? [])) {
      const said =
        item.type === "userMessage"
          ? item.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n")
          : item.type === "agentMessage"
            ? item.text
            : ""
      const line = find(said)
      if (line) return line
    }
    cursor = reply.value.nextCursor
  } while (cursor !== null && !signal.aborted)
  return null
}

export async function searchThreads(
  rpc: Rpc,
  query: string,
  refs: SessionRef[],
  signal: AbortSignal,
  found: Found,
): Promise<void> {
  const find = finder(query)
  let mentioned: Promise<Set<string>> | null = null
  for (const ref of refs) {
    if (signal.aborted) return
    try {
      const params = { threadId: ref.id, searchTerm: query, limit: 1 }
      const reply = resultOf(
        await rpc.request("thread/searchOccurrences", params),
        occurrences,
        "thread/searchOccurrences",
      )
      const snippet = reply.kind === "ok" ? reply.value.data[0]?.snippet : undefined
      if (snippet !== undefined) found.hit({ ref, line: find(snippet) ?? { before: snippet, match: "", after: "" } })
    } catch (error) {
      if (!(error instanceof RpcError) || error.code !== LEGACY) throw error
      mentioned ??= mentions(rpc, query, signal)
      const line = (await mentioned).has(ref.id) ? await lineIn(rpc, ref.id, find, signal) : null
      if (line) found.hit({ ref, line })
    }
    found.done(ref)
  }
}

// Codex refuses a thread that runs in another app-server, and one whose turns a copy still reads.
export async function removeThread(rpc: Rpc, threadId: string): Promise<Outcome> {
  try {
    await rpc.request("thread/delete", { threadId })
    return { ok: true, note: null }
  } catch (error) {
    const said = errorText(error)
    if (said.includes("already has an active writer"))
      return { ok: false, problem: "This session is open in another Codex" }
    if (said.includes("still references it"))
      return { ok: false, problem: "A copy of this session still needs it. Delete the copy first" }
    return { ok: false, problem: said }
  }
}

// A copy reads its original's turns, which then cannot be deleted; only a copy of a legacy thread holds them itself, and
// nothing says which one does.
export async function sharedPrompts(
  rpc: Rpc,
  threadId: string,
  prompts: ReadonlySet<PromptId>,
): Promise<ReadonlySet<PromptId>> {
  const read = resultOf(await rpc.request("thread/read", { threadId }), readResult, "thread/read")
  return read.kind === "ok" && read.value.thread.historyMode === "paginated" ? new Set() : prompts
}
