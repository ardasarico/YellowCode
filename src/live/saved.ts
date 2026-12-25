// What /resume does with the project's saved sessions besides opening them: search, pin and delete.
import type { Found } from "../agent/agent.ts"
import type { SessionKind } from "../agent/registry.ts"
import type { SessionEntry, SessionRef } from "../agent/sessions.ts"
import { log } from "../log/log.ts"
import { sameSession } from "./live.ts"
import { errorText } from "../errors.ts"

export type SavedDeps = {
  kindOf(ref: SessionRef): SessionKind | undefined
  // The sessions open in any YellowCode window, this one's too.
  open(): SessionRef[]
  // Resolves once an agent that left the session has closed.
  left(ref: SessionRef): Promise<unknown>
  // The prompts of the session that have rewind backups.
  prompts(ref: SessionRef): Promise<ReadonlySet<string>>
  // Its backups go, but for those of the prompts a copy still has.
  forget(ref: SessionRef, shared: ReadonlySet<string>): Promise<void>
  // Its pin goes, and its mark as a copy.
  unpin(ref: SessionRef): void
}

export type Removal = { ok: true; loses: string } | { ok: false; problem: string }

export function createSaved(deps: SavedDeps) {
  // Whether the session can be deleted now, and what goes with it.
  async function removal({ ref }: SessionEntry): Promise<Removal> {
    const kind = deps.kindOf(ref)
    if (!kind?.remove) return { ok: false, problem: `${kind?.name ?? ref.agent} has no way to delete a session` }
    if (deps.open().some((other) => sameSession(other, ref)))
      return { ok: false, problem: "This session is open in another window. Close it there first" }
    await deps.left(ref)
    if (await kind.heldElsewhere?.(ref))
      return { ok: false, problem: `This session is open in another ${kind.name}. Close it there first` }
    const refusal = await kind.remove.refusal?.(ref)
    if (refusal) return { ok: false, problem: refusal }
    return { ok: true, loses: kind.remove.loses }
  }

  // Null once the session is deleted, else why it was not.
  async function remove(entry: SessionEntry): Promise<string | null> {
    const { ref } = entry
    try {
      const prompts = await deps.prompts(ref)
      const can = await removal(entry)
      if (!can.ok) return can.problem
      const way = deps.kindOf(ref)?.remove
      if (!way) return "not possible"
      // Asked first, as some agents know it only while the session is there. Without an answer the backups stay.
      const shared =
        prompts.size === 0 || !way.shared ? new Set<string>() : await way.shared(ref, prompts).catch(() => prompts)
      const done = await way.run(ref)
      log.info("session delete", { agent: ref.agent, id: ref.id, ok: done.ok })
      if (!done.ok) return done.problem
      try {
        deps.unpin(ref)
      } catch (error) {
        log.warn("the pin of a deleted session stays", String(error))
      }
      if (prompts.size > shared.size)
        void deps
          .forget(ref, shared)
          .catch((error: unknown) => log.warn("the backups of a deleted session stay", String(error)))
      return null
    } catch (error) {
      return errorText(error)
    }
  }

  // Every agent looks through its own sessions, all at once.
  async function search(query: string, entries: SessionEntry[], signal: AbortSignal, found: Found): Promise<void> {
    const byAgent = Map.groupBy(entries, (entry) => entry.ref.agent)
    await Promise.all(
      [...byAgent.values()].map(async (own) => {
        const refs = own.map((entry) => entry.ref)
        const [first] = refs
        try {
          await (first && deps.kindOf(first)?.search?.(query, refs, signal, found))
        } catch (error) {
          log.warn(`${first?.agent} sessions could not be searched`, String(error))
        }
      }),
    )
  }

  return { removal, remove, search }
}
