import { type Accessor, createEffect, createMemo, createSignal, on, onCleanup, untrack } from "solid-js"
import type { ItemId, Session } from "../../session/types.ts"
import type { Row } from "../structure.ts"
import { findIn, type Found, type Opening, opensFor, patternOf } from "./matches.ts"

// The search reads a long chat in slices of this length, so the keys go on working meanwhile.
const SLICE_MS = 8
const TYPING_MS = 80
// How long after a change of the chat its matches are counted again.
const CHANGED_MS = 400
// The most parts of a saved conversation read at once.
const MOST_PARTS = 16

// What the chat marks. `at` is the match the search is at, the nth of its item; a new `seq` brings it into view.
export type FindMarks = {
  pattern: RegExp
  at: ({ id: ItemId; row: string; nth: number } & Pick<Opening, "before" | "inside">) | null
  seq: number
}

// `more`: part of a saved conversation is not read yet, so not counted.
export type FindState = { at: number; total: number; done: boolean; more: boolean }

const sum = (all: Found[]) => all.reduce((total, one) => total + one.count, 0)

export function useFind(chat: {
  open: Accessor<boolean>
  session: Accessor<Session>
  rows: Accessor<Row[]>
  expanded: Record<string, boolean>
  setExpanded: (id: string, open: boolean) => void
  // The last chat row in view, where the search starts.
  lastInView: () => string | null
  // Reads more of a long saved conversation; absent when there is none.
  onEarlier: Accessor<((parts: number) => void) | undefined>
}) {
  const [query, setQuery] = createSignal("")
  // Newest first, as are the matches.
  const [found, setFound] = createSignal<Found[]>([])
  const [done, setDone] = createSignal(true)
  const [at, setAt] = createSignal<{ found: Found; nth: number } | null>(null)
  let drawn: Pick<Opening, "before" | "inside"> = { before: [], inside: null }
  const [seq, setSeq] = createSignal(0)
  const pattern = createMemo(() => (chat.open() && query() ? patternOf(query()) : null))
  // What the search opened to show the match it is at; it folds again once the search moves on.
  let opened: string[] = []
  let startRow: string | null = null
  // While earlier parts of a saved conversation are read in search of a match: the chat's first row before the last one.
  let readFrom: string | null = null
  let parts = 1

  function foldBack(): void {
    for (const id of opened) chat.setExpanded(id, false)
    opened = []
  }

  let timer: ReturnType<typeof setTimeout> | undefined
  const stop = () => {
    clearTimeout(timer)
    timer = undefined
  }
  onCleanup(stop)

  function go(next: Found, nth: number): void {
    const now = pattern()
    if (!now) return
    const { opens, ...place } = opensFor(chat.session(), next, now, nth)
    drawn = place
    for (const id of opened) if (!opens.includes(id)) chat.setExpanded(id, false)
    opened = opens.filter((id) => opened.includes(id) || chat.expanded[id] !== true)
    for (const id of opens) if (chat.expanded[id] !== true) chat.setExpanded(id, true)
    setAt({ found: next, nth })
    setSeq((count) => count + 1)
  }

  // Reads on until a part has a match, or there is nothing more to read.
  function readOn(): void {
    const more = chat.onEarlier()
    const [first] = chat.rows()
    if (!more || !first) return void (readFrom = null)
    readFrom = first.id
    setDone(false)
    more(parts)
    parts = Math.min(parts * 2, MOST_PARTS)
  }

  function searchEarlier(): void {
    stop()
    const now = pattern()
    if (!now) return
    const rows = chat.rows()
    const part = rows.slice(
      0,
      rows.findIndex((row) => row.id === readFrom),
    )
    const older = [...findIn(chat.session(), part, now)].flatMap((one) => one ?? [])
    setDone(true)
    readFrom = null
    const [next] = older
    if (!next) return readOn()
    setFound((before) => [...before, ...older])
    go(next, next.count - 1)
  }

  // `fresh`: the matches show as they come, and the search goes to the first one at or above where the chat was.
  function scan(fresh: boolean): void {
    stop()
    const now = pattern()
    if (!now) return
    const rows = chat.rows()
    const order = new Map(rows.map((row, index) => [row.id, index]))
    const start = startRow === null ? rows.length : (order.get(startRow) ?? rows.length)
    const placed = (one: Found) => order.get(one.row) ?? order.get(one.opens[0] ?? "") ?? 0
    const search = findIn(chat.session(), rows, now)
    const list: Found[] = []
    let waiting = fresh
    setDone(false)
    const slice = () => {
      const until = performance.now() + SLICE_MS
      let next = search.next()
      while (!next.done) {
        const one = next.value
        if (one) list.push(one)
        if (waiting && one && placed(one) <= start) {
          waiting = false
          setFound([...list])
          go(one, one.count - 1)
        }
        if (performance.now() > until) break
        next = search.next()
      }
      if (fresh || next.done) setFound([...list])
      if (!next.done) return void (timer = setTimeout(slice, 0))
      stop()
      setDone(true)
      const last = list.at(-1)
      if (waiting && last) return go(last, last.count - 1)
      if (list.length === 0) {
        foldBack()
        return readOn()
      }
      // The match may have moved to another row, as when its turn's tools folded.
      const current = at()
      const same = current && list.find((one) => one.id === current.found.id)
      if (current) setAt(same ? { found: same, nth: Math.min(current.nth, same.count - 1) } : null)
    }
    slice()
  }

  createEffect(
    on(pattern, (now) => {
      stop()
      readFrom = null
      parts = 1
      setAt(null)
      setFound([])
      setDone(true)
      if (now) {
        setDone(false)
        timer = setTimeout(() => scan(true), TYPING_MS)
      } else foldBack()
    }),
  )
  // A reply grows while its row stays the same.
  const lastLength = () => {
    const item = chat.session().byId[chat.rows().at(-1)?.id ?? ""]
    return item?.kind === "text" ? item.markdown.length : 0
  }
  createEffect(
    on(
      () => [chat.rows(), chat.session().turn, pattern() && lastLength()] as const,
      () => {
        if (!untrack(pattern)) return
        if (readFrom !== null) {
          stop()
          // After the rest of the read, which says whether there is more.
          timer = setTimeout(searchEarlier, 0)
          return
        }
        if (!untrack(done) || timer) return
        timer = setTimeout(() => scan(untrack(at) === null), CHANGED_MS)
      },
      { defer: true },
    ),
  )
  createEffect(
    on(
      chat.open,
      (open) => {
        if (open) startRow = chat.lastInView()
        else setQuery("")
      },
      { defer: true },
    ),
  )

  // To the next match up (older) or down, and round at the ends. Above the first one, what was not read yet of a saved
  // conversation is read first.
  function step(direction: "up" | "down"): void {
    const list = found()
    const now = at()
    const index = now ? list.findIndex((one) => one.id === now.found.id) : -1
    const here = list[index]
    const older = direction === "up"
    if (now && here && older && now.nth > 0) return go(here, now.nth - 1)
    if (now && here && !older && now.nth < here.count - 1) return go(here, now.nth + 1)
    if (older && index === list.length - 1) {
      if (!done()) return
      if (chat.onEarlier()) return readOn()
    }
    const next = list[(index + (older ? 1 : -1) + list.length) % list.length]
    if (next) go(next, older ? next.count - 1 : 0)
  }

  const state = createMemo((): FindState => {
    const list = found()
    const now = at()
    const index = now ? list.findIndex((one) => one.id === now.found.id) : -1
    return {
      at: now && index >= 0 ? sum(list.slice(0, index)) + now.found.count - now.nth : 0,
      total: sum(list),
      done: done(),
      more: chat.onEarlier() !== undefined,
    }
  })

  const marks = createMemo((): FindMarks | null => {
    const now = pattern()
    const current = at()
    if (!now) return null
    return {
      pattern: now,
      at: current && { id: current.found.id, row: current.found.row, nth: current.nth, ...drawn },
      seq: seq(),
    }
  })

  return { query, setQuery, state, marks, step }
}
