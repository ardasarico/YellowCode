import { createEffect, createMemo, createSignal, on, onCleanup, untrack } from "solid-js"
import type { Changes, ReadUncommitted } from "../../changes/changes.ts"
import type { Totals } from "../../changes/changed-file.ts"
import { coalesced } from "../../changes/uncommitted.ts"
import { log } from "../../log/log.ts"
import { addListener } from "../../mods/registry.ts"
import { shownItems } from "../../session/rewind.ts"
import type { ItemId, Session } from "../../session/types.ts"
import { forWalk } from "../../session/walk.ts"
import type { Turn } from "../../changes/turns.ts"

// Calls that leave files alone.
const READING = new Set([
  "read",
  "search",
  "fetch",
  "websearch",
  "message",
  "question",
  "plan",
  "mode",
  "think",
  "todo",
])
// Calls that end in a row count as one.
const SETTLE_MS = 300

// What the sidebar and the turns' end rows show of the changed files, read again when they may have changed. `listed`
// says whether the uncommitted files are on the screen; while they are not, git is left alone.
export function useChanges(
  changes: () => Changes | undefined,
  session: () => Session,
  listed: () => boolean,
): {
  version: () => number
  touched: () => void
  uncommitted: () => ReadUncommitted | null
  changedBy: (turnEnds: readonly ItemId[]) => Totals | undefined
  promptOf: (turnEnds: readonly ItemId[]) => ItemId | undefined
} {
  const [version, setVersion] = createSignal(0)
  const touched = () => void setVersion((count) => count + 1)
  let settle: ReturnType<typeof setTimeout> | undefined
  const soon = () => {
    clearTimeout(settle)
    settle = setTimeout(touched, SETTLE_MS)
  }
  onCleanup(() => clearTimeout(settle))
  // The same news the mods get: a finished call, a turn's end, and the terminal's focus, as files may have been edited
  // elsewhere.
  onCleanup(addListener("yellowcode", "tool-done", ({ kind }) => (READING.has(kind) ? undefined : soon())))
  onCleanup(addListener("yellowcode", "turn-end", soon))
  onCleanup(addListener("yellowcode", "window-focused", soon))

  const [uncommitted, setUncommitted] = createSignal<ReadUncommitted | null>(null)
  const read = coalesced(async () => {
    const state = await untrack(changes)?.uncommitted()
    // Git that failed says nothing new.
    if (state && state.kind !== "failed") setUncommitted(state.kind === "read" ? state : null)
  })
  createEffect(
    on([version, listed, changes], ([, shown]) => {
      if (shown) read().catch((error: unknown) => log.warn("uncommitted files not read", String(error)))
    }),
  )

  // By each prompt of a turn.
  const [sums, setSums] = createSignal<ReadonlyMap<ItemId, Totals>>(new Map())
  // A turn's sum stays until the turn gets another part.
  const known = new Map<string, Totals>()
  const sumOf = async (source: Changes, turn: Turn): Promise<Totals> => {
    const key = `${turn.prompts.at(-1)} ${turn.segments.length}`
    const found = known.get(key) ?? (await source.summary(turn))
    known.set(key, found)
    return found
  }
  let asked = 0
  createEffect(
    on(
      () =>
        [changes(), session().turn === null, session().items[0], session().conversation, session().rewound] as const,
      ([source, idle]) => {
        const mine = ++asked
        if (!source || !idle) return
        const summed = async () => {
          const turns = (await source.turns(session()))?.turns ?? []
          const all = await Promise.all(turns.map(async (turn) => [turn, await sumOf(source, turn)] as const))
          if (mine !== asked) return
          setSums(new Map(all.flatMap(([turn, sum]) => turn.prompts.map((prompt) => [prompt, sum] as const))))
        }
        summed().catch((error: unknown) => log.warn("turns not summed up", String(error)))
      },
    ),
  )
  // The last end row of each prompt's turn, which shows the sum, and the prompt it answers.
  const ends = createMemo(() => {
    const { items, byId, rewound, moved = [] } = forWalk(session())
    const last = new Map<ItemId, ItemId>()
    let prompt: ItemId | undefined
    for (const id of [...moved, ...shownItems(items, rewound)]) {
      const item = byId[id]
      if (item?.kind === "user" && item.queue === null) prompt = id
      else if (item?.kind === "turn-end" && prompt !== undefined) last.set(prompt, id)
    }
    return new Map([...last].map(([from, end]) => [end, from]))
  })
  const promptOf = (turnEnds: readonly ItemId[]) =>
    turnEnds.map((id) => ends().get(id)).findLast((id) => id !== undefined)

  return {
    version,
    touched,
    uncommitted,
    promptOf,
    changedBy(turnEnds) {
      if (sums().size === 0) return undefined
      return sums().get(promptOf(turnEnds) ?? "")
    },
  }
}
