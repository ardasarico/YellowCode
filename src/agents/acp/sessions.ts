// What is read of an ACP agent beside the session that runs: its models, the folder's sessions and their history.
import { mkdirSync } from "node:fs"
import type { AccountLimits, Found } from "../../agent/agent.ts"
import type { Outcome } from "../../agent/ids.ts"
import type { ModelGroup } from "../../agent/lists.ts"
import type { HistoryPage, SessionEntry, SessionRef } from "../../agent/sessions.ts"
import { withoutHandoff } from "../../session/handoff.ts"
import { oneLine } from "../../text.ts"
import { finder } from "../shared/find-text.ts"
import { asker, connect, type Deps, heldIn, NOTHING, ownFolder, signedOut } from "./connect.ts"
import { historyEvents } from "./history.ts"
import { readKept, removeKept } from "./kept.ts"
import { modelGroups, optionsOf } from "./options.ts"
import { BARE, type Profile } from "./profile.ts"
import type { AcpClient, Handlers } from "./rpc.ts"
import { modelState, opened, sessionList, sessionUpdate, type SessionUpdate } from "./wire.ts"

// A process in our own folder, for what needs no session of the user's to be open.
async function aside<T>(
  profile: Profile,
  deps: Deps,
  run: (client: AcpClient, meta: Record<string, unknown>, cwd: string) => Promise<T>,
  heard: Handlers["notification"] = () => {},
): Promise<T> {
  const cwd = ownFolder()
  mkdirSync(cwd, { recursive: true, mode: 0o700 })
  const { client, meta, fail } = await connect(profile, deps, cwd, profile.launch(cwd, BARE), {
    ...NOTHING,
    notification: heard,
  })
  try {
    const result = await run(client, meta, cwd)
    await client.close()
    return result
  } catch (error) {
    throw await fail(error)
  }
}

export const listModels = (profile: Profile, deps: Deps): Promise<ModelGroup[]> =>
  aside(profile, deps, async (client, meta, cwd) => {
    const known = modelState(meta["modelState"])
    if (known) return modelGroups(optionsOf(opened.parse({ models: known })))
    try {
      return modelGroups(optionsOf(opened.parse(await client.request("session/new", { cwd, mcpServers: [] }))))
    } catch (error) {
      if (!signedOut(error) || !profile.anyAccount) throw error
      const { id, name } = profile.anyAccount
      return modelGroups(optionsOf(opened.parse({ models: { availableModels: [{ modelId: id, name }] } })))
    }
  })

export const readLimits = (profile: Profile, deps: Deps): Promise<AccountLimits> =>
  aside(profile, deps, async (client) => {
    const limits = await profile.account?.(asker(profile, client))
    if (!limits) throw new Error(`${profile.shortName} did not answer`)
    return limits
  })

// The folder a saved session of the project is read in: ours, unless that would move it there.
const readsIn = (profile: Profile, own: string) => (profile.movesWhereOpened ? process.cwd() : own)

const MAX_PAGES = 10

// The folder's sessions that got a message, as the agent lists them.
export const listSessions = (profile: Profile, deps: Deps, cwd: string): Promise<SessionEntry[]> =>
  aside(profile, deps, async (client) => {
    const entries: SessionEntry[] = []
    let cursor: string | null = null
    for (let page = 0; page < MAX_PAGES; page++) {
      // oxlint-disable-next-line no-await-in-loop -- each page names the next
      const reply = await client.request("session/list", { cwd, ...(cursor === null ? {} : { cursor }) })
      const { sessions = [], nextCursor = null } = sessionList.parse(reply)
      for (const row of sessions) {
        if (readKept(row.sessionId).hidden) continue
        const title = oneLine(withoutHandoff(row.title ?? ""))
        entries.push({
          ref: { agent: profile.id, id: row.sessionId },
          title: title || "Untitled",
          firstPrompt: title,
          cwd: row.cwd ?? cwd,
          branch: profile.branchOf?.(row) ?? null,
          model: null,
          modified: Date.parse(row.updatedAt ?? "") || 0,
        })
      }
      if (nextCursor === null) break
      cursor = nextCursor
    }
    return entries.toSorted((a, b) => b.modified - a.modified)
  })

// What was said in a session read back, each text whole.
function textsIn(profile: Profile, updates: readonly SessionUpdate[], session: string): string[] {
  const texts: string[] = []
  let last = ""
  for (const { update, session: from, meta, kind } of updates) {
    const said = update?.sessionUpdate === "user_message_chunk" || update?.sessionUpdate === "agent_message_chunk"
    if (said && profile.subagentOf(meta, from, session) === null) {
      const { text = "" } = update.content
      if (kind === last) texts.push((texts.pop() ?? "") + text)
      else texts.push(text)
    }
    last = kind
  }
  return texts.map(withoutHandoff)
}

// Why the project's sessions cannot be read now, in the words of a single line; null when they can.
function heldShort(profile: Profile): string | null {
  const gate = profile.opensWhereMade || profile.movesWhereOpened ? heldIn(profile, process.cwd()) : null
  if (!gate) return null
  return gate.trust === "refused" ? "stays off here · /trust changes it" : "waits for your answer · /trust asks it"
}

// None of the agents keeps its sessions in a form of theirs to read, so each one is opened in turn. One that another process
// has open is passed over.
export async function searchSessions(
  profile: Profile,
  deps: Deps,
  query: string,
  refs: readonly SessionRef[],
  signal: AbortSignal,
  found: Found,
): Promise<void> {
  const why = heldShort(profile)
  if (why !== null) {
    found.skipped?.(`${profile.shortName}'s sessions were not searched, as it ${why}`)
    for (const ref of refs) found.done(ref)
    return
  }
  const find = finder(query)
  let updates: SessionUpdate[] = []
  await aside(
    profile,
    deps,
    async (client, _, cwd) => {
      const holding = (await profile.holding?.(asker(profile, client), query)) ?? null
      for (const ref of refs) {
        if (signal.aborted) return
        if (holding && !holding.has(ref.id)) {
          found.done(ref)
          continue
        }
        updates = []
        const params = { sessionId: ref.id, cwd: readsIn(profile, cwd), mcpServers: [] }
        // oxlint-disable-next-line no-await-in-loop -- one after the other, as the user may type on
        const loaded = await client.request("session/load", params).then(
          () => true,
          () => false,
        )
        const line = loaded ? textsIn(profile, updates, ref.id).flatMap((text) => find(text) ?? [])[0] : undefined
        if (line) found.hit({ ref, line })
        found.done(ref)
        if (loaded) client.request("session/close", { sessionId: ref.id }).catch(() => undefined)
      }
    },
    (method, params) => {
      const update = method === "session/update" ? sessionUpdate(params) : null
      if (update) updates.push(update)
    },
  )
}

// For good, the way the agent does it itself.
export const removeSession = (profile: Profile, deps: Deps, id: string): Promise<Outcome> =>
  aside(profile, deps, async (client) => {
    const gone = await profile.branches?.remove(asker(profile, client), id)
    if (!gone) return { ok: false, problem: `${profile.shortName} did not delete the session` }
    removeKept(id)
    return { ok: true, note: null }
  })

// One that another process has open is read from a copy, which goes again. `held` is told of it.
export async function readHistory(profile: Profile, deps: Deps, id: string, held: (yes: boolean) => void) {
  let updates: SessionUpdate[] = []
  let session = id
  const { branches } = profile
  const why = heldShort(profile)
  if (why !== null) throw new Error(`${profile.shortName} ${why}`)
  await aside(
    profile,
    deps,
    async (client, _, cwd) => {
      const load = () =>
        client.request("session/load", { sessionId: session, cwd: readsIn(profile, cwd), mcpServers: [] })
      try {
        await load()
        held(false)
      } catch (error) {
        if (!branches?.held(error)) throw error
        held(true)
        const copy = await branches.copy(asker(profile, client), id, process.cwd(), cwd)
        if (!copy) throw error
        session = copy
        updates = []
        try {
          await load()
        } finally {
          await branches.remove(asker(profile, client), copy)
        }
      }
    },
    (method, params) => {
      const update = method === "session/update" ? sessionUpdate(params) : null
      if (update) updates.push(update)
    },
  )
  const page: HistoryPage = {
    events: historyEvents(profile, updates, session, readKept(id), process.cwd()),
    earlier: null,
  }
  return page
}
