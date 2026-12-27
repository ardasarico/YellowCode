import { useTerminalDimensions } from "@opentui/solid"
import { createMemo, createSignal, onCleanup, onMount, untrack } from "solid-js"
import { log } from "../../log/log.ts"
import { type RewindDry, type RewindPoint, type RewindRecheck, type Rewound, undone } from "../../session/rewind.ts"
import { theme } from "../../theme/theme.ts"
import { Dialog, panelWidth } from "../dialog/dialog.tsx"
import { PAD_X } from "../dialog/list-view.tsx"
import type { DialogText } from "../dialog/list.ts"
import { plural } from "../format.ts"
import { cut, printable } from "../../text.ts"
import { blank, enterGuard, type Guard, fileLines, muted, named } from "./parts.ts"

const WIDTH = 72
// Files listed by name before a rewind that loses them; the rest are counted.
const MAX_LOST = 8

const MOVED = "The chat before this moved here and can't be rewound"

const flat = (text: string) => printable(text).replace(/\s+/g, " ").trim()

// What a subagent or another session sent is told apart from the user's own prompts.
const labelOf = (point: RewindPoint | undefined) => {
  const text = flat(point?.text ?? "") || "(image)"
  return point?.from ? `← ${flat(point.from)}: ${text}` : text
}

export type RewindLook = {
  points: RewindPoint[]
  // Works out what a rewind to another prompt would restore; the dialog asks for every shown prompt in turn.
  dryRun?: (prompt: number) => Promise<RewindDry | null>
}

const restoresOf = (points: RewindPoint[]) =>
  new Map(points.flatMap((point, at) => (point.restores ? [[at, point.restores] as const] : [])))

// The timeline: the prompts newest first, and the chat follows the selected one. Under them, one line on what rewinding
// to it undoes, notes on what it deletes, cannot undo or will stop, and one for work of the user's it loses. Enter opens
// what can be done with the prompt; `r` rewinds the code and the conversation at once, `c` only the conversation. A
// rewind that loses work asks first.
export function RewindDialog(
  props: RewindLook & {
    // What the chat calls the agent in short texts.
    agent: string
    // The chat above the oldest prompt moved here from another provider.
    moved?: boolean
    // What the snapshots know, when it came too late for the dialog to open with it.
    late?: Promise<RewindLook | null>
    // Resolves once the rewind is done, or with what it would do when it loses work not in `seen`; then it stays open.
    onRewind: (rewound: Rewound, seen: string[]) => Promise<RewindRecheck | null>
    // The chat shows the selected prompt; Go here leaves it there.
    onFocus: (userId: string) => void
    onGo: () => void
    onCopy: (text: string) => void
    // A copy of the session up to before the prompt opens in its place; absent where the agent makes none.
    onFork?: (userId: string) => void
    onClose: () => void
  },
) {
  const dimensions = useTerminalDimensions()
  const inner = () => panelWidth(dimensions().width, WIDTH) - PAD_X * 2
  // The points change only once, when a late preview lands; the prompts stay the same.
  const [points, setPoints] = createSignal(untrack(() => props.points))
  const shown = untrack(points).filter((point) => !point.hidden)
  const [selected, setSelected] = createSignal(shown.at(-1)?.userId)
  const index = () => points().findIndex((point) => point.userId === selected())
  // Dry run results by prompt index; until a prompt's lands, its summary counts the chat's files.
  const [restores, setRestores] = createSignal(restoresOf(untrack(points)))
  // Prompts whose dry run has run; until then a live dialog shows no ⚠ for the prompt.
  const [done, setDone] = createSignal(new Set(untrack(restores).keys()))
  let dryRun = untrack(() => props.dryRun)
  // The files the question names, while it is open: the go-ahead covers only these.
  const [losing, setLosing] = createSignal<{ paths: string[]; asked: number; early: Guard } | null>(null)
  let asked = 0
  const ask = (paths: string[]) => setLosing({ paths, asked: asked++, early: enterGuard() })
  const files = createMemo(() => (index() < 0 ? [] : undone(points(), index(), restores().get(index())?.paths ?? null)))

  const work = { closed: false }
  onCleanup(() => {
    work.closed = true
  })
  // Prompts whose last dry run failed; Enter still checks the files itself.
  const [unchecked, setUnchecked] = createSignal(new Set<number>())
  // Enter waits for a late preview or a dry run.
  const [waiting, setWaiting] = createSignal(false)
  const runDry = async (at: number) => {
    let failed = false
    const found = dryRun
      ? await dryRun(at).catch((error: unknown) => {
          log.warn("rewind dry run failed", { prompt: at, error: String(error) })
          failed = true
          return null
        })
      : null
    setUnchecked((previous) => {
      const next = new Set(previous)
      if (failed) next.add(at)
      else next.delete(at)
      return next
    })
    setDone((previous) => new Set(previous).add(at))
    if (found) setRestores((previous) => new Map(previous).set(at, found))
  }
  // The selected prompt first, then the others nearest to it, one at a time.
  const runAll = () => {
    if (!dryRun) return
    const ready = untrack(done)
    const all = untrack(points)
    const left = new Set(
      shown.map((point) => all.findIndex((found) => found.userId === point.userId)).filter((at) => !ready.has(at)),
    )
    const next = () => {
      const at = untrack(index)
      if (left.has(at)) return at
      return [...left].toSorted((a, b) => Math.abs(a - at) - Math.abs(b - at))[0]
    }
    void (async () => {
      for (let at = next(); at !== undefined && !work.closed; at = next()) {
        left.delete(at)
        // oxlint-disable-next-line no-await-in-loop -- one at a time, so a new selection goes next
        await runDry(at)
      }
    })()
  }
  onMount(runAll)
  const late = untrack(() => props.late)?.then((look) => {
    if (!look || work.closed) return
    setPoints(look.points)
    setRestores(restoresOf(look.points))
    setDone(new Set(restoresOf(look.points).keys()))
    dryRun = look.dryRun
    runAll()
  })

  // Files with work of the user's that the rewind would lose; without a dry run's result yet, none.
  const conflicts = (): string[] => {
    const at = index()
    if (at < 0 || (dryRun && !done().has(at))) return []
    const changed = files().flatMap((file) => (file.conflict ? [file.path] : []))
    return [...new Set([...changed, ...(restores().get(at)?.edited ?? [])])]
  }

  const summary = (): DialogText[] => {
    const at = index()
    if (at < 0) return []
    const prompts = plural(points().length - at, "prompt")
    const changed = files().length > 0 ? plural(files().length, "file") : "no file changes"
    const lines: DialogText[] = [
      { id: "gap", spans: [] },
      {
        id: "summary",
        spans: [{ text: `Goes back to before this prompt · ${prompts}, ${changed}`, fg: theme.panelMuted }],
      },
    ]
    const later = points().slice(at)
    const note = (id: string, text: string) => lines.push(muted(id, cut(text, inner())))
    const dry = restores().get(at)
    if (dry && dry.deletes.length > 0)
      note("deletes", named(`Deletes ${plural(dry.deletes.length, "file")}`, dry.deletes, inner()))
    if (later.some((point) => point.untracked)) {
      const why = later.find((point) => point.untrackedWhy)?.untrackedWhy
      note("untracked", why ? `Files not tracked: ${why}` : "Files not tracked here")
    }
    if (later.some((point) => point.imported)) note("imported", `Only ${props.agent}'s own edits can be undone here`)
    const tasks = later.flatMap((point) => point.tasks)
    if (tasks.length > 0) note("tasks", `Stops ${plural(tasks.length, "background task")}: ${tasks.join(", ")}`)
    const shells = later.flatMap((point) => point.shells)
    if (shells.length > 0)
      note("shells", `Keeps later changes from ${plural(shells.length, "background shell")}: ${shells.join(", ")}`)
    const outside = [...new Set(later.flatMap((point) => point.outside))]
    if (dry && dry.stays.length > 0)
      note("stays", named(`Can't bring back ${plural(dry.stays.length, "file")}`, dry.stays, inner()))
    else if (!dry && outside.length > 0)
      note("outside", `Keeps ${plural(outside.length, "file")} outside the project: ${outside.join(", ")}`)
    if (dry && dry.unsure.length > 0) {
      const text = named(`${plural(dry.unsure.length, "file")} may hold your changes too`, dry.unsure, inner() - 2)
      lines.push({
        id: "unsure",
        spans: [
          { text: "? ", fg: theme.warning },
          { text, fg: theme.text },
        ],
      })
    }
    const lost = conflicts()
    if (lost.length > 0)
      lines.push({
        id: "conflicts",
        spans: [
          { text: named(`⚠ Loses your changes in ${plural(lost.length, "file")}`, lost, inner()), fg: theme.warning },
        ],
      })
    if (unchecked().has(at)) {
      const text = "Couldn't check the files · Enter checks them again"
      lines.push({ id: "unchecked", spans: [{ text: cut(text, inner()), fg: theme.warning }] })
    }
    if (waiting()) note("waiting", "Checking files…")
    return lines
  }

  const rewound = (keptFiles: boolean): Rewound | null => {
    const at = index()
    const point = points()[at]
    if (!point) return null
    return { userId: point.userId, prompts: points().length - at, files: files(), keptFiles }
  }

  // Waits for what the dialog does not know yet: a late preview, the selected prompt's dry run, and the files as they
  // are now. `agreed` are the files the user agreed to lose; any other stops it with the question.
  let entering = false
  const enter = async (agreed: string[] = []) => {
    if (entering) return
    entering = true
    const at = index()
    try {
      setWaiting(true)
      await late
      if (dryRun && !untrack(done).has(at)) await runDry(at)
      setWaiting(false)
      if (work.closed || index() !== at) return
      const lost = conflicts()
      if (lost.some((path) => !agreed.includes(path))) return void ask(lost)
      const going = rewound(false)
      if (!going) return
      const answer = await props.onRewind(going, agreed)
      if (work.closed) return
      if (!answer) return props.onClose()
      // Enter checked the files itself.
      setUnchecked((previous) => new Set([...previous].filter((prompt) => prompt !== at)))
      setRestores((previous) => new Map(previous).set(at, answer))
      ask(answer.edited)
    } finally {
      setWaiting(false)
      entering = false
    }
  }

  const keep = () => {
    const going = rewound(true)
    if (!going) return
    props.onRewind(going, []).catch((error: unknown) => log.warn("rewind failed", String(error)))
    props.onClose()
  }

  // The actions view is open for the selected prompt.
  const [acting, setActing] = createSignal(false)
  const promptText = () => labelOf(points()[index()])
  const fileCount = () => (files().length > 0 ? plural(files().length, "file") : "no files")
  const sections = () => {
    const lost = losing()
    if (lost)
      return [
        {
          title: "",
          rows: [
            muted("who", `These hold changes ${props.agent} did not make:`),
            ...fileLines(lost.paths, MAX_LOST, inner()),
            blank("gap"),
            { id: "cancel", label: "Cancel" },
            { id: "keep", label: "Rewind, keep files", value: "chat only" },
            { id: "lose", label: "Rewind and lose them", value: "/redo until your next message" },
          ],
        },
      ]
    return acting()
      ? [
          {
            title: "",
            rows: [
              { id: "rewind", label: "Rewind", value: `chat and ${fileCount()}` },
              { id: "keep", label: "Rewind, keep files", value: "chat only" },
              // Before the first prompt there is nothing to copy.
              ...(props.onFork && index() > 0
                ? [{ id: "fork", label: "Open a copy from here", value: "files stay as they are now" }]
                : []),
              { id: "go", label: "Go here", value: "scroll the chat to it" },
              { id: "copy", label: "Copy", value: "prompt text" },
            ],
          },
        ]
      : [
          {
            title: "",
            rows: [
              ...shown.toReversed().map((point) => ({
                id: point.userId,
                label: cut(labelOf(point), inner() - 2),
                labelColor: point.from ? theme.panelMuted : undefined,
              })),
              ...(props.moved ? [muted("moved", cut(MOVED, inner()))] : []),
            ],
          },
        ]
  }

  const act = (id: string) => {
    const userId = selected()
    if (id === "rewind") void enter()
    else if (id === "cancel") setLosing(null)
    else if (id === "lose") void enter(losing()?.paths)
    else if (id === "keep") {
      if (!entering) keep()
    } else if (id === "fork" && userId) props.onFork?.(userId)
    else if (id === "go" && userId) props.onGo()
    else if (id === "copy") props.onCopy(points()[index()]?.text ?? "")
  }

  // Asked again, the question starts over on Cancel.
  const view = () => (losing() ? `losing-${losing()?.asked}` : acting() ? "actions" : "list")
  const back = () => {
    if (losing()) setLosing(null)
    else if (acting()) setActing(false)
    else props.onClose()
  }

  return (
    <Dialog
      title={
        losing() ? "Rewind loses your changes" : acting() ? cut(`Timeline › ${promptText()}`, inner()) : "Timeline"
      }
      width={WIDTH}
      sections={sections()}
      pinned={losing() ? (waiting() ? [muted("waiting", "Checking files…")] : []) : summary()}
      footer={
        view() === "list"
          ? [
              { action: "actions", key: "enter", needsRow: true },
              { action: "rewind", key: "r", needsRow: true },
              { action: "keep files", key: "c", needsRow: true },
              { action: "close", key: "esc" },
            ]
          : [
              { action: "select", key: "↑↓" },
              { action: "run", key: "enter", needsRow: true },
              { action: "back", key: "esc" },
            ]
      }
      view={view()}
      initialSelected={losing() ? "cancel" : acting() ? "rewind" : selected()}
      search={false}
      onSelect={(row) => {
        if (view() !== "list") return
        setSelected(row.id)
        props.onFocus(row.id)
      }}
      onEnter={(row) => (view() === "list" ? setActing(true) : act(row.id))}
      onKey={(key) => {
        const lost = losing()
        if (lost) return lost.early(key)
        if (acting() || key.ctrl || key.meta) return false
        if (key.name === "r") void enter()
        else if (key.name === "c") {
          if (!entering) keep()
        } else return false
        return true
      }}
      onEscape={back}
      empty={() => "No prompts yet."}
    />
  )
}
