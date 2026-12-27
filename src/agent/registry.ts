import { log } from "../log/log.ts"
import type { AgentKind, Detection } from "./agent.ts"
import type { AgentKindId } from "./ids.ts"
import type { SessionEntry, SessionRef } from "./sessions.ts"

// What the app uses of an installed agent outside a running session: the session lists and a saved session's view.
export type SessionKind = Pick<
  AgentKind,
  | "id"
  | "name"
  | "shortName"
  | "caps"
  | "sessions"
  | "history"
  | "heldElsewhere"
  | "remove"
  | "search"
  | "settingChange"
  | "settingMessage"
>

// So that an agent whose service is slow to come up does not hold back the others' sessions.
const LIST_MS = 3_000

class TooSlow extends Error {}

const within = <T>(list: Promise<T>, ms: number): Promise<T> =>
  Promise.race([
    list,
    Bun.sleep(ms).then(() => {
      throw new TooSlow(`no answer in ${ms} ms`)
    }),
  ])

// An agent whose sessions are not in the list: `entries` settles once it answered, or failed to.
export type Missing = { name: string; entries: Promise<SessionEntry[]> }

// The agents installed here.
export function createRegistry(kinds: SessionKind[], waitMs = LIST_MS) {
  return {
    // Every installed agent's sessions for the folder, merged newest first. An agent whose list cannot be read, or
    // takes longer than `waitMs`, is left out and goes to `missed`, unless none can be read. The running agent's list is
    // waited for.
    async sessions(
      cwd: string,
      running: AgentKindId | null = null,
      missed?: (missing: Missing) => void,
    ): Promise<SessionEntry[]> {
      const asked = kinds.map((kind) => kind.sessions(cwd))
      const lists = await Promise.allSettled(
        asked.map((list, i) => (kinds[i]?.id === running ? list : within(list, waitMs))),
      )
      const read = lists.flatMap((list) => (list.status === "fulfilled" ? [list.value] : []))
      const [first] = lists
      const slow = lists.some((list) => list.status === "rejected" && list.reason instanceof TooSlow)
      if (read.length === 0 && first?.status === "rejected" && !(missed && slow)) throw first.reason
      lists.forEach((list, i) => {
        const kind = kinds[i]
        const entries = asked[i]
        if (list.status !== "rejected" || !kind || !entries) return
        log.warn(`${kind.id} sessions could not be read`, String(list.reason))
        missed?.({ name: kind.name, entries })
      })
      return read.flat().toSorted((a, b) => b.modified - a.modified)
    },
    kindOf(ref: SessionRef): SessionKind {
      const kind = kinds.find((candidate) => candidate.id === ref.agent)
      if (!kind) throw new Error(`no installed agent ${ref.agent}`)
      return kind
    },
  }
}

// One that cannot tell counts as not installed.
export const detectSafely = (kind: Pick<AgentKind, "id" | "detect">): Promise<Detection> =>
  kind.detect().catch((error: unknown) => {
    log.warn(`${kind.id} detection failed`, String(error))
    return { installed: false }
  })
