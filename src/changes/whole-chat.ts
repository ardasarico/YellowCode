import { olderPrompts } from "../rewind/live-rewind.ts"
import type { Session } from "../session/types.ts"
import { forWalk } from "../session/walk.ts"

// The session with the prompts of the chat that moved here from another provider ahead of its own. A rewind stays
// within the session, so this is only for showing files and putting one back.
export function wholeChat(session: Session, store: string): Session {
  const older = olderPrompts(session, store)
  if (older.length === 0) return session
  const { items, byId, ...rest } = forWalk(session)
  return {
    ...rest,
    items: [...older.map((item) => item.id), ...items],
    byId: { ...byId, ...Object.fromEntries(older.map((item) => [item.id, item])) },
  }
}
