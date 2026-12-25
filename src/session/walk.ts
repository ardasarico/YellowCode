import { type Accessor, createComputed, createSignal, on, untrack } from "solid-js"
import { $RAW } from "solid-js/store"
import type { Item, ItemId, Session } from "./types.ts"

type Kinds = { [K in Item["kind"]]: Extract<Item, { kind: K }>[] }
// `kinds` is right while the count and the items are as they were.
type Walk = { changes: Accessor<number>; kinds?: { count: number; items: ItemId[]; length: number; found: Kinds } }

const walks = new WeakMap<Session, Walk>()

// A store gives the object it was made of under $RAW; a plain one has nothing there.
const rawOf = (session: Session & { [$RAW]?: Session }): Session => session[$RAW] ?? session

// One signal for all changes of a session. Its store calls what comes back after each one, but not for what streams in
// (see STREAMED in session.ts).
export function countChanges(session: Session): () => void {
  const [changes, setChanges] = createSignal(0)
  walks.set(rawOf(session), { changes })
  return () => void setChanges((count) => count + 1)
}

// The session for a walk over its whole chat: plain objects under that one signal. Through the store each field of
// each item is a subscription of its own, taken again on every run, so a new row would cost as much as the chat is
// long. An item that goes on to a view must be read from the store again, or the view does not see it change.
export function forWalk(session: Session): Session {
  const raw = rawOf(session)
  const walk = walks.get(raw)
  if (!walk) return session
  walk.changes()
  return raw
}

function sorted({ items, byId }: Session): Kinds {
  const found: Kinds = {
    user: [],
    text: [],
    thinking: [],
    tool: [],
    ask: [],
    "turn-end": [],
    system: [],
    "shell-end": [],
  }
  for (const id of items) {
    const item = byId[id]
    // SAFETY: the list under an item's own kind holds items of that kind.
    if (item) (found[item.kind] as Item[]).push(item)
  }
  return found
}

// The chat's items of one kind in order, plain as `forWalk` gives them. Many look for a few items in a long chat, and
// share one walk after each change.
export function itemsOf<K extends Item["kind"]>(session: Session, kind: K): Kinds[K] {
  const chat = forWalk(session)
  const walk = walks.get(chat)
  if (!walk) return sorted(chat)[kind]
  const count = untrack(walk.changes)
  const { items } = chat
  const known = walk.kinds
  if (known?.count === count && known.items === items && known.length === items.length) return known.found[kind]
  const found = sorted(chat)
  walk.kinds = { count, items, length: items.length, found }
  return found[kind]
}

// A memo over such a walk, for every row of the chat to read. Solid marks all that hangs on a memo each time the memo may
// have changed; this way the rows hear of it only when it did.
export function forRows<T>(memo: Accessor<T>): Accessor<T> {
  const [changed, setChanged] = createSignal(undefined, { equals: false })
  createComputed(on(memo, () => setChanged(), { defer: true }))
  return () => {
    changed()
    return untrack(memo)
  }
}
