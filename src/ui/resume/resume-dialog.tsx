import { useTerminalDimensions } from "@opentui/solid"
import { batch, createSignal, onCleanup, onMount, untrack } from "solid-js"
import type { Found } from "../../agent/agent.ts"
import type { SessionEntry, SessionHit } from "../../agent/sessions.ts"
import type { Removal } from "../../live/saved.ts"
import type { Missing } from "../../agent/registry.ts"
import { log } from "../../log/log.ts"
import { theme } from "../../theme/theme.ts"
import { Dialog, panelWidth } from "../dialog/dialog.tsx"
import type { DialogRow, DialogText } from "../dialog/list.ts"
import { PAD_X } from "../dialog/list-view.tsx"
import { formatAgo, NO_PROMPT, wrapLines } from "../format.ts"
import { cut } from "../../text.ts"
import { resumeSections, rowId, type SessionList, stillFound } from "./rows.ts"

const WIDTH = 88
// A search waits this long for the next key, and for this many characters.
const SEARCH_MS = 200
const SEARCH_FROM = 2
const SHOW_MS = 120

export type ResumeSessions = {
  list(): Promise<SessionList>
  open(entry: SessionEntry): void
  // What a saved conversation shown on its own has not.
  manage?: {
    search(query: string, entries: SessionEntry[], signal: AbortSignal, found: Found): Promise<void>
    // Null, or why it was not saved.
    pin(entry: SessionEntry, on: boolean): string | null
    removal(entry: SessionEntry): Promise<Removal>
    // Null once it is deleted, else why it was not.
    remove(entry: SessionEntry): Promise<string | null>
  }
}

const nameOf = (entry: SessionEntry) => `“${cut(entry.title || NO_PROMPT, 40)}”`

type Said = { text: string; bad?: boolean }

const line = (id: string, text: string, fg = theme.panelMuted): DialogText => ({ id, spans: [{ text, fg }] })

export function ResumeDialog(props: { sessions: ResumeSessions; onClose: () => void; onRemoved?: () => void }) {
  const dimensions = useTerminalDimensions()
  const inner = () => panelWidth(dimensions().width, WIDTH) - PAD_X * 2
  const [list, setList] = createSignal<SessionList | null>(null)
  const [failed, setFailed] = createSignal(false)
  // The agents whose sessions are still to come, and those whose sessions could not be read.
  const [slow, setSlow] = createSignal<string[]>([])
  const [unread, setUnread] = createSignal<string[]>([])
  const awaitMissing = ({ name, entries: late }: Missing) => {
    setSlow((names) => [...names, name])
    void late
      .then(
        (come) =>
          batch(() => {
            setSlow((names) => names.filter((one) => one !== name))
            // The row under the cursor stays the one Enter opens.
            const first = untrack(() => shown(query())).flatMap(({ rows }) => rows)[0]?.id
            setSelected((id) => id ?? first)
            setList(
              (now) =>
                now && { ...now, entries: [...now.entries, ...come].toSorted((a, b) => b.modified - a.modified) },
            )
          }),
        () =>
          batch(() => {
            setSlow((names) => names.filter((one) => one !== name))
            setUnread((names) => [...names, name])
          }),
      )
      .then(() => {
        if (!closed && untrack(removing) === null) search(untrack(query))
      })
  }
  const read = () =>
    props.sessions
      .list()
      .then((found) => {
        setList(found)
        found.missing?.forEach(awaitMissing)
      })
      .catch((error: unknown) => {
        log.warn("sessions could not be read", String(error))
        setFailed(true)
        setList({ entries: [], names: null })
      })
  onMount(() => void read().then(() => search(untrack(query))))

  const entries = () => list()?.entries ?? null
  const entryOf = (row: DialogRow | undefined) => entries()?.find((entry) => rowId(entry.ref) === row?.id)

  const [query, setQuery] = createSignal("")
  const [hits, setHits] = createSignal<SessionHit[]>([])
  // How many of the sessions a running search has looked through.
  const [looked, setLooked] = createSignal<number | null>(null)
  // Why an agent's sessions were left out of the last search.
  const [skipped, setSkipped] = createSignal<string[]>([])
  let searching = new AbortController()
  let waiting: ReturnType<typeof setTimeout> | undefined
  const stop = () => {
    searching.abort()
    clearTimeout(waiting)
  }
  let closed = false
  onCleanup(() => {
    closed = true
    stop()
  })
  const search = (text: string) => {
    stop()
    if (text !== untrack(query)) setSaid(null)
    setQuery(text)
    setHits((found) => (text.length < SEARCH_FROM ? [] : stillFound(found, text)))
    const manage = props.sessions.manage
    const all = untrack(entries)
    if (!manage || !all || text.trim().length < SEARCH_FROM) {
      batch(() => {
        setLooked(null)
        setSkipped([])
      })
      return
    }
    setLooked(0)
    const own = (searching = new AbortController())
    waiting = setTimeout(() => {
      // Shown a few times a second: a common word is in every session.
      let come: SessionHit[] = []
      let count = 0
      const left: string[] = []
      const show = () => {
        if (own.signal.aborted) return clearInterval(showing)
        const ids = new Set(come.map((hit) => rowId(hit.ref)))
        const fresh = come
        come = []
        batch(() => {
          setHits((before) => [...before.filter((hit) => !ids.has(rowId(hit.ref))), ...fresh])
          setLooked(count)
        })
      }
      const showing = setInterval(show, SHOW_MS)
      const found: Found = { hit: (hit) => come.push(hit), done: () => count++, skipped: (why) => left.push(why) }
      void manage.search(text, all, own.signal, found).then(() => {
        clearInterval(showing)
        show()
        if (own.signal.aborted) return
        batch(() => {
          setLooked(null)
          setSkipped(left)
        })
      })
    }, SEARCH_MS)
  }

  const [said, setSaid] = createSignal<Said | null>(null)
  const [selected, setSelected] = createSignal<string>()
  // The session a delete is asked about; the search it was found with comes back after.
  const [removing, setRemoving] = createSignal<{ entry: SessionEntry; loses: string; query: string } | null>(null)
  const [kept, setKept] = createSignal("")
  let busy = false

  const pin = (entry: SessionEntry) => {
    const now = list()
    if (!now || !props.sessions.manage) return
    const on = !now.pinned?.some((ref) => rowId(ref) === rowId(entry.ref))
    const problem = props.sessions.manage.pin(entry, on)
    if (problem !== null) {
      setSaid({ text: `Couldn't pin it: ${problem}`, bad: true })
      return
    }
    const others = (now.pinned ?? []).filter((ref) => rowId(ref) !== rowId(entry.ref))
    setList({ ...now, pinned: on ? [...others, entry.ref] : others })
  }

  const askRemove = async (entry: SessionEntry) => {
    const manage = props.sessions.manage
    if (!manage || busy) return
    busy = true
    const can = await manage
      .removal(entry)
      .catch((error: unknown): Removal => ({ ok: false, problem: String(error) }))
      .finally(() => (busy = false))
    if (!can.ok) {
      setSaid({ text: can.problem, bad: true })
      return
    }
    setSaid(null)
    setRemoving({ entry, loses: can.loses, query: untrack(query) })
  }

  const back = (to: string | undefined) =>
    batch(() => {
      setKept(removing()?.query ?? "")
      setSelected(to)
      setRemoving(null)
    })

  const remove = async () => {
    const asked = removing()
    const manage = props.sessions.manage
    if (!asked || !manage || busy) return
    busy = true
    setSaid({ text: "Deleting…" })
    const problem = await manage.remove(asked.entry).finally(() => (busy = false))
    const id = rowId(asked.entry.ref)
    if (problem !== null) {
      back(id)
      setSaid({ text: `Not deleted: ${problem}`, bad: true })
      return
    }
    const all = entries() ?? []
    const at = all.findIndex((entry) => rowId(entry.ref) === id)
    const next = all[at + 1] ?? all[at - 1]
    setList((now) => now && { ...now, entries: now.entries.filter((entry) => rowId(entry.ref) !== id) })
    setHits((found) => found.filter((hit) => rowId(hit.ref) !== id))
    back(next && rowId(next.ref))
    setSaid({ text: `Deleted ${nameOf(asked.entry)}` })
    props.onRemoved?.()
  }

  const question = (asked: { entry: SessionEntry; loses: string }) => {
    const { agent } = asked.entry.ref
    const backups = "Its rewind backups go too. The files in the project stay as they are."
    const wrapped = [asked.loses, backups].flatMap((text, part) =>
      wrapLines(text, inner(), 3).map((words, at) => line(`loses-${part}-${at}`, words)),
    )
    return [
      {
        title: "",
        rows: [
          line("title", cut(asked.entry.title || NO_PROMPT, inner()), theme.text),
          line(
            "when",
            [list()?.names?.[agent], formatAgo(asked.entry.modified, Date.now())].filter(Boolean).join(" · "),
          ),
          { id: "gap", spans: [] },
          ...wrapped,
          { id: "gap-2", spans: [] },
          { id: "cancel", label: "Cancel" },
          { id: "delete", label: "Delete" },
        ],
      },
    ]
  }

  const pinnedLines = (): DialogText[] => {
    const told = said()
    const count = removing() ? null : looked()
    const left = removing()
      ? []
      : [
          ...slow().map((name) => `Still reading the sessions of ${name}…`),
          ...unread().map((name) => `Couldn't read the sessions of ${name}`),
          ...skipped(),
        ]
    return [
      ...(told || count !== null || left.length > 0 ? [{ id: "gap-said", spans: [] }] : []),
      ...(told ? [line("said", cut(told.text, inner()), told.bad ? theme.warning : theme.panelMuted)] : []),
      ...left.map((why) => line(`skipped-${why}`, cut(why, inner()))),
      ...(count !== null ? [line("looked", `Searching the chats… ${count} of ${entries()?.length ?? 0}`)] : []),
    ]
  }

  const shown = (text: string) =>
    resumeSections(list() ?? { entries: [], names: null }, {
      query: text,
      hits: hits(),
      room: inner(),
      now: Date.now(),
    })

  const rows = () => {
    const asked = removing()
    return asked ? question(asked) : shown("")
  }

  const run = (row: DialogRow) => {
    const asked = removing()
    if (asked) return row.id === "delete" ? void remove() : back(rowId(asked.entry.ref))
    const entry = entryOf(row)
    if (!entry) return
    props.sessions.open(entry)
    props.onClose()
  }

  return (
    <Dialog
      title={removing() ? "Delete this session?" : "Resume"}
      width={WIDTH}
      sections={rows()}
      filter={(sections, text) => (removing() || text === "" ? sections : shown(text))}
      pinned={pinnedLines()}
      footer={
        removing()
          ? [
              { key: "↑↓", action: "select" },
              { key: "enter", action: "run", needsRow: true },
              { key: "esc", action: "back" },
            ]
          : [
              { key: "↑↓", action: "select", needsRow: true },
              { key: "enter", action: "open", needsRow: true },
              ...(props.sessions.manage
                ? [
                    { key: "ctrl+f", action: "pin", needsRow: true },
                    { key: "ctrl+d", action: "delete", needsRow: true },
                  ]
                : []),
              { key: "esc", action: "close" },
            ]
      }
      view={removing() ? "delete" : "resume"}
      search={!removing()}
      searchPlaceholder={props.sessions.manage ? "Search titles and chats" : "Search"}
      initialQuery={kept()}
      initialSelected={removing() ? "cancel" : selected()}
      onQuery={(text) => {
        if (!removing()) search(text)
      }}
      onEnter={run}
      onKey={(key, row) => {
        if (removing() || !key.ctrl || key.meta || key.shift) return false
        const entry = props.sessions.manage ? entryOf(row) : undefined
        if (!entry || (key.name !== "f" && key.name !== "d")) return false
        setSaid(null)
        setSelected(row?.id)
        if (key.name === "f") pin(entry)
        else void askRemove(entry)
        return true
      }}
      onEscape={() => {
        const asked = removing()
        if (asked) back(rowId(asked.entry.ref))
        else props.onClose()
      }}
      empty={(text) => {
        if (entries() === null) return "Reading the sessions…"
        if (failed()) return "Couldn't read the sessions."
        if (looked() !== null) return "Searching the chats…"
        if (text === "" && slow().length > 0) return "Reading the sessions…"
        return text === "" ? "No sessions in this folder." : `No sessions match "${text}".`
      }}
    />
  )
}
