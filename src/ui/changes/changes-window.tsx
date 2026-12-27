import { infoStringToFiletype, type KeyEvent, TextAttributes } from "@opentui/core"
import { useKeyboard, useTerminalDimensions } from "@opentui/solid"
import { basename, extname } from "node:path"
import { createEffect, createMemo, createSignal, For, on, onCleanup, Show, untrack } from "solid-js"
import type { Changes } from "../../changes/changes.ts"
import { totals } from "../../changes/changed-file.ts"
import type { Losing, PutBack } from "../../changes/put-back.ts"
import { pressed } from "../../keys/keymap.ts"
import { log } from "../../log/log.ts"
import { settings } from "../../settings/settings.ts"
import type { ItemId, Session } from "../../session/types.ts"
import { theme } from "../../theme/theme.ts"
import { type DiffRow, diffRows } from "../diff.ts"
import { Frame, useViewPanel } from "../dialog/frame.tsx"
import { jumpStep, scrollWindow } from "../dialog/list.ts"
import { Footer, type FooterAction, Line as TextLine, PAD_X } from "../dialog/list-view.tsx"
import { editorName, openFile } from "../dialog/open-file.ts"
import { editText, usePastedLine } from "../dialog/typing.ts"
import { cutPath, plural } from "../format.ts"
import { cut } from "../../text.ts"
import { DiffLines, lineAt, moveLine } from "./diff-lines.tsx"
import { Counts, FileLine } from "./file-row.tsx"
import { type Loaded, loadTurns, loadUncommitted, pathsOf, type View, VIEWS } from "./load.ts"
import { type Line, type Note, noteAt, notesMessage, sameLine, withNote } from "./notes.ts"
import { PutBackQuestion } from "./put-back-question.tsx"
import { type FileRow, NO_LINES } from "./rows.ts"

export type ChangesStart = { view: View; turn?: ItemId; path?: string }

const LABELS: Record<View, string> = { turn: "This turn", session: "This session", uncommitted: "Not committed" }
const MARKS = { yours: "!", unsure: "?" } as const
const CONTEXT = 3
// Under this inner width the files and the diff take turns.
const NARROW = 90
const LIST_SHARE = 0.34
const LIST_MIN = 30
// The padding rows; the views, a rule, what is shown and a blank; a blank, a rule and the footer.
const FIXED_ROWS = 2 + 4 + 3
// The file's name over the diff, and a blank.
const HEAD_ROWS = 2
const NOTICE_MS = 4000
// A turn that runs is looked at with a snapshot, which in a large project takes a good part of a second.
const RUNNING_GAP_MS = 2000

type Shown = { file: FileRow; rows: DiffRow[]; left: number; none: string | null }
type Asking = { file: FileRow; bringing: boolean; losing: Losing; turn: readonly ItemId[] }

// What this turn, the session or the last commit onwards changed: the files, and the diff of the selected one beside
// them or, in a narrow terminal, in their place. A line of a diff takes a note for the agent.
export function ChangesWindow(props: {
  changes: Changes
  session: Session
  cwd: string
  branch: string | null
  // What the chat calls the agent in short texts.
  agent: string
  start: ChangesStart
  // Counts up whenever files may have changed.
  version: number
  // Kept by the app, so they outlive the window.
  notes: readonly Note[]
  onNotes: (notes: Note[]) => void
  // The agent waits for an answer behind the window.
  asked: boolean
  // A file was put back or brought back.
  onMoved: () => void
  onSend: (text: string) => void
  onClose: () => void
}) {
  const start = untrack(() => props.start)
  const dimensions = useTerminalDimensions()
  const framed = useViewPanel()
  const small = () => dimensions().width < NARROW
  const panel = () => (small() ? { x: 0, y: 0, width: dimensions().width, height: dimensions().height } : framed())
  const inner = () => Math.max(0, panel().width - PAD_X * 2)
  const beside = () => inner() >= NARROW
  const rows = () => Math.max(0, panel().height - FIXED_ROWS)
  const listWidth = () => (beside() ? Math.max(LIST_MIN, Math.floor(inner() * LIST_SHARE)) : inner())
  const diffWidth = () => (beside() ? inner() - listWidth() - 4 : inner())

  const [view, setView] = createSignal<View>(start.view)
  // Null follows the latest turn.
  const [turn, setTurn] = createSignal<ItemId | null>(start.turn ?? null)
  const [focus, setFocus] = createSignal<"files" | "diff">(start.path === undefined ? "files" : "diff")
  const [kept, setKept] = createSignal<Partial<Record<View, Loaded>>>({})
  const [failed, setFailed] = createSignal(false)
  const [notice, setNotice] = createSignal<string>()
  const [question, setQuestion] = createSignal<Asking | null>(null)
  let closed = false
  let clearNotice: ReturnType<typeof setTimeout> | undefined
  onCleanup(() => {
    closed = true
    clearTimeout(clearNotice)
  })
  const notify = (text: string) => {
    clearTimeout(clearNotice)
    setNotice(text)
    clearNotice = setTimeout(() => setNotice(undefined), NOTICE_MS)
  }

  // One read at a time. What was asked for meanwhile is read right after, so the last wish always wins.
  let reading = false
  let again = false
  let readAt = 0
  const load = async () => {
    if (reading) {
      again = true
      return
    }
    reading = true
    try {
      do {
        again = false
        const wanted = untrack(view)
        const from = untrack(() => ({
          changes: props.changes,
          session: props.session,
          cwd: props.cwd,
          branch: props.branch,
        }))
        // oxlint-disable-next-line no-await-in-loop
        const read = await (
          wanted === "uncommitted" ? loadUncommitted(from) : loadTurns(wanted, untrack(turn), from)
        ).catch((error: unknown) => {
          log.warn("changes not read", String(error))
          return null
        })
        if (closed) return
        readAt = Date.now()
        setFailed(read === null)
        if (read) setKept((all) => ({ ...all, [wanted]: read }))
      } while (again)
    } finally {
      reading = false
    }
  }
  createEffect(on([view, turn], () => void load()))
  let later: ReturnType<typeof setTimeout> | undefined
  onCleanup(() => clearTimeout(later))
  createEffect(
    on(
      () => [props.version, props.session.turn] as const,
      ([, running], previous) => {
        clearTimeout(later)
        const wait = running !== null && previous?.[1] === running ? readAt + RUNNING_GAP_MS - Date.now() : 0
        if (wait > 0) later = setTimeout(() => void load(), wait)
        else void load()
      },
      { defer: true },
    ),
  )

  const loaded = () => kept()[view()]
  const files = () => loaded()?.files ?? []
  // The selected file by its path, or what is in its place once it is gone.
  const [place, setPlace] = createSignal({ id: start.path ?? "", at: 0 })
  const selected = () => {
    const at = files().findIndex((file) => file.id === place().id)
    return at === -1 ? Math.min(place().at, files().length - 1) : at
  }
  const file = () => files()[selected()]
  const select = (at: number) => {
    const next = files()[at]
    if (next) setPlace({ id: next.id, at })
  }

  const [shown, setShown] = createSignal<Shown | null>(null)
  const [cursor, setCursor] = createSignal(0)
  const [draft, setDraft] = createSignal<string | null>(null)
  let diffs = 0
  createEffect(
    on(file, (now) => {
      const mine = ++diffs
      if (!now) {
        setShown(null)
        return
      }
      const before = untrack(shown)
      const same = before?.file.id === now.id && before.file.letter === now.letter
      if (!same) {
        setShown(null)
        setDraft(null)
        setCursor(0)
      }
      const known = now.why === null ? undefined : NO_LINES[now.why]
      if (known) {
        setShown({ file: now, rows: [], left: 0, none: known })
        return
      }
      now
        .read()
        .catch((error: unknown) => {
          log.warn("diff not read", String(error))
          return null
        })
        .then((diff) => {
          if (mine !== diffs || closed) return
          const next = diff ? diffRows(diff.hunks, CONTEXT) : []
          const none = diff === null ? "It can't be read any more." : next.length === 0 ? noLines(now) : null
          const line = same ? lineAt(before.rows, untrack(cursor)) : undefined
          const found = line ? next.findIndex((row) => row.kind !== "gap" && sameLine(row, line)) : -1
          setShown({ file: now, rows: next, left: diff?.left ?? 0, none })
          if (found !== -1) {
            setCursor(found)
            return
          }
          // The line a note is typed on is gone, and the note goes with it.
          if (same && untrack(draft) !== null) {
            setDraft(null)
            notify("The line changed, so the note was dropped")
          }
          setCursor((at) => Math.max(0, Math.min(at, next.length - 1)))
        })
        .catch((error: unknown) => log.warn("diff not shown", String(error)))
    }),
  )
  const lines = () => shown()?.rows ?? []
  const line = () => lineAt(lines(), cursor())
  // Nothing to read in the diff leaves the focus on the files.
  createEffect(() => {
    const now = shown()
    if (loaded() && (files().length === 0 || (now && now.rows.length === 0 && beside()))) setFocus("files")
  })

  const step = (by: 1 | -1) => {
    const now = loaded()
    if (!now || view() !== "turn") return
    const next = now.turns[now.turns.indexOf(now.shown ?? "") + by]
    if (next === undefined) return notify(by === 1 ? "That is the latest turn" : "No older turn changed files")
    setTurn(next === now.turns.at(-1) ? null : next)
  }

  let working = false
  const move = async (asking: Omit<Asking, "losing">, agreed?: Losing) => {
    if (working) return
    working = true
    const seen = view()
    const { file: moved, bringing, turn: from } = asking
    try {
      const all = view() === "session" ? { edited: [], unsure: [], ...agreed, later: Infinity } : agreed
      const done: PutBack = bringing
        ? await props.changes.bringBack(props.session, moved.id, agreed)
        : await props.changes.putBack(props.session, from, pathsOf(moved), all)
      if (closed) return
      if (done.kind === "asks") {
        const { edited, unsure, later: laterOnes } = done
        const losing = { edited, unsure, later: view() === "session" ? 0 : laterOnes }
        setNotice(undefined)
        setQuestion({ ...asking, losing })
        return
      }
      notify(movedText(done, bringing))
      if (done.kind !== "done") return
      // Its row says so before the files are read again, as the next x goes by the row.
      setKept((views) => {
        const now = views[seen]
        if (!now) return views
        const changed = now.files.map((one) => (one.id === moved.id ? { ...one, putBack: !bringing } : one))
        return { ...views, [seen]: { ...now, files: changed } }
      })
      props.onMoved()
      void load()
    } catch (error) {
      log.warn("file not put back", String(error))
      notify("Couldn't change the file. Try again.")
    } finally {
      working = false
    }
  }
  const putBack = () => {
    const now = file()
    const from = loaded()
    if (!now || !from || from.view === "uncommitted") return
    void move({ file: now, bringing: now.putBack, turn: from.turnOf(now) })
  }

  const open = () => {
    const now = file()
    if (!now) return
    if (now.letter === "D") return notify("The file is deleted")
    const at = focus() === "diff" ? line() : undefined
    void openFile(now.full, at && at.kind !== "del" ? at.number : undefined).then((inEditor) => {
      if (!inEditor) notify(`${editorName(settings.editor)} couldn't open it`)
    })
  }
  const send = () => {
    if (props.notes.length === 0) return notify("No notes yet")
    props.onSend(notesMessage(props.notes))
  }

  const typing = (key: KeyEvent, text: string) => {
    const now = line()
    const path = shown()?.file.path
    if (key.name === "return") {
      if (now && path !== undefined) props.onNotes(withNote(props.notes, { path, line: now, text }))
      setDraft(null)
    } else if (key.name === "escape") setDraft(null)
    else setDraft(editText(text, key) ?? text)
  }
  const startNote = () => {
    const now = line()
    const path = shown()?.file.path
    if (now && path !== undefined) setDraft(noteAt(props.notes, path, now))
  }

  const cycle = (by: 1 | -1) => {
    const next = VIEWS[(VIEWS.indexOf(view()) + by + VIEWS.length) % VIEWS.length]
    if (next) setView(next)
    setFocus("files")
  }
  const inFiles = (key: KeyEvent) => {
    const jump = jumpStep(key, rows() - 2)
    const by = key.name === "up" ? -1 : key.name === "down" ? 1 : jump
    if (by !== null) select(Math.max(0, Math.min(files().length - 1, selected() + by)))
    else if (key.name === "right" || key.name === "return") {
      if (file() && (!beside() || lines().length > 0)) setFocus("diff")
    } else if (key.sequence === "x") putBack()
    else if (key.name === "escape") props.onClose()
  }
  const inDiff = (key: KeyEvent) => {
    const jump = jumpStep(key, rows() - HEAD_ROWS - 2)
    const by = key.name === "up" ? -1 : key.name === "down" ? 1 : jump
    if (by !== null) setCursor((at) => moveLine(lines(), at, by))
    else if (key.sequence === "n" || key.name === "return") startNote()
    else if (key.name === "left" || key.name === "escape") setFocus("files")
  }
  useKeyboard((key) => {
    // The question over the window has the keys.
    if (question()) return
    key.stopPropagation()
    key.preventDefault()
    const text = draft()
    if (text !== null) return typing(key, text)
    if (pressed("changes", key)) return props.onClose()
    if (key.name === "tab") return cycle(key.shift ? -1 : 1)
    // Brackets need a modifier on many layouts, so they are told by what they type.
    if (key.sequence === "[" || (key.shift && key.name === "left")) return step(-1)
    if (key.sequence === "]" || (key.shift && key.name === "right")) return step(1)
    if (key.ctrl || key.meta || key.super) return
    if (key.sequence === "s") return send()
    if (key.sequence === "o") return open()
    if (focus() === "files") inFiles(key)
    else inDiff(key)
  })
  usePastedLine((pasted) => setDraft((text) => (text === null ? null : text + pasted)))

  const footer = (): FooterAction[] => {
    if (draft() !== null)
      return [
        { key: "enter", action: "keep note" },
        { key: "esc", action: "drop it" },
      ]
    const count = props.notes.length
    const notes = count > 0 ? [{ key: "s", action: `${plural(count, "note")} to prompt` }] : []
    const tab = { key: "tab", action: "view" }
    const turns = view() === "turn" && (loaded()?.turns.length ?? 0) > 1 ? [{ key: "[ ]", action: "turn" }] : []
    const close = { key: "esc", action: "close" }
    if (files().length === 0) return [tab, ...turns, ...notes, close]
    if (focus() === "diff")
      return [
        { key: "↑↓", action: "line" },
        { key: "n", action: "note" },
        ...notes,
        { key: "o", action: "open" },
        ...turns,
        { key: "esc", action: "files" },
      ]
    const back = view() === "uncommitted" ? [] : [{ key: "x", action: file()?.putBack ? "bring back" : "put back" }]
    return [
      { key: "↑↓", action: "file" },
      { key: "→", action: "diff" },
      tab,
      ...turns,
      ...back,
      ...notes,
      { key: "o", action: "open" },
      close,
    ]
  }

  const Tabs = () => (
    <box height={1} flexShrink={0} paddingLeft={PAD_X} paddingRight={PAD_X} flexDirection="row">
      <text fg={theme.text} attributes={TextAttributes.BOLD} wrapMode="none" flexShrink={0} marginRight={2}>
        Changes
      </text>
      <For each={VIEWS}>
        {(one) => (
          <text
            wrapMode="none"
            flexShrink={0}
            fg={view() === one ? theme.accent : theme.panelMuted}
            attributes={view() === one ? TextAttributes.BOLD : TextAttributes.NONE}
            onMouseDown={() => {
              setView(one)
              setFocus("files")
            }}
          >
            {` ${LABELS[one]} `}
          </text>
        )}
      </For>
      <box flexGrow={1} />
      <text fg={theme.panelMuted} wrapMode="none" flexShrink={0} onMouseDown={() => props.onClose()}>
        esc
      </text>
    </box>
  )
  const Rule = () => (
    <box height={1} flexShrink={0} paddingLeft={PAD_X}>
      <text fg={theme.frame} wrapMode="none">
        {"─".repeat(inner())}
      </text>
    </box>
  )
  const sum = createMemo(() => totals(files()))
  const About = () => {
    const right = () => (files().length === 0 ? "" : plural(sum().files, "file"))
    const room = () => inner() - Bun.stringWidth(`${right()} +${sum().plus} −${sum().minus}`) - 2
    return (
      <box height={1} flexShrink={0} paddingLeft={PAD_X} paddingRight={PAD_X} flexDirection="row">
        <text fg={theme.panelMuted} wrapMode="none">
          {cut(loaded()?.about ?? "", room())}
        </text>
        <box flexGrow={1} />
        <Show when={files().length > 0}>
          <text wrapMode="none" flexShrink={0}>
            <span style={{ fg: theme.text }}>{right()}</span>
            <Counts plus={sum().plus} minus={sum().minus} />
          </text>
        </Show>
      </box>
    )
  }

  const unheld = () => {
    const paths = loaded()?.notHeld ?? []
    return paths.length === 0
      ? ""
      : cut(`Text not kept: ${paths.map((path) => basename(path)).join(", ")}`, listWidth())
  }
  const listRows = () => rows() - (unheld() ? 2 : 0)
  const listed = createMemo<ReturnType<typeof scrollWindow>>((previous) => {
    const all = files().map((one) => ({ kind: "row" as const, row: { id: one.id, label: "" } }))
    const at = Math.max(0, selected())
    return scrollWindow(all, listRows(), at, at, previous?.start ?? 0)
  })
  const More = (more: { text: string }) => (
    <TextLine left={{ text: more.text, fg: theme.panelFaint }} width={listWidth()} pad={2} />
  )
  const Files = () => (
    <box width={listWidth() + 2} marginLeft={PAD_X - 2} flexDirection="column" flexShrink={0}>
      <Show when={listed().start > 0}>
        <More text={`↑ ${listed().above} more`} />
      </Show>
      <For each={files().slice(listed().start, listed().end)}>
        {(one, index) => {
          const at = () => index() + listed().start
          const current = () => at() === selected()
          return (
            <box
              height={1}
              flexDirection="row"
              onMouseDown={() => {
                setFocus("files")
                select(at())
              }}
            >
              <text width={2} flexShrink={0} fg={theme.warning}>
                {one.by === null ? " " : MARKS[one.by]}
              </text>
              <box width={listWidth()} backgroundColor={current() && focus() === "files" ? theme.accent : undefined}>
                <FileLine
                  file={one}
                  width={listWidth()}
                  faint={theme.panelFaint}
                  selected={current() && focus() === "files"}
                  marked={current() && focus() === "diff"}
                />
              </box>
            </box>
          )
        }}
      </For>
      <Show when={listed().end < files().length}>
        <More text={`↓ ${listed().below} more`} />
      </Show>
      <Show when={unheld()}>
        {(text) => (
          <>
            <box height={1} />
            <TextLine left={{ text: text(), fg: theme.panelMuted }} width={listWidth()} pad={2} />
          </>
        )}
      </Show>
    </box>
  )

  // What there is to say of the file next to its name.
  const remark = () => {
    const now = file()
    if (!now) return ""
    if (now.putBack) return "  put back"
    if (now.by === "yours") return "  ! holds other changes too"
    if (now.by === "unsure") return "  ? may hold other changes"
    return now.from ? `  was ${now.from.path}` : ""
  }
  const Diff = () => (
    <box width={diffWidth()} flexDirection="column">
      <box height={HEAD_ROWS} flexShrink={0}>
        <text wrapMode="none">
          <span style={{ fg: theme.text, bold: true }}>
            {cutPath(file()?.path ?? "", Math.max(10, diffWidth() - 16 - Bun.stringWidth(remark())))}
          </span>
          <Counts plus={file()?.plus ?? null} minus={file()?.minus ?? null} />
          <span style={{ fg: file()?.by && !file()?.putBack ? theme.warning : theme.panelMuted }}>
            {cut(remark(), Math.max(0, diffWidth() - 26))}
          </span>
        </text>
      </box>
      <Show when={shown()}>
        {(now) => (
          <Show when={now().none === null} fallback={<text fg={theme.panelMuted}>{now().none}</text>}>
            <DiffLines
              rows={now().rows}
              filetype={infoStringToFiletype(extname(now().file.path).slice(1))}
              width={diffWidth()}
              height={Math.max(0, rows() - HEAD_ROWS - (now().left > 0 ? 1 : 0))}
              cursor={focus() === "diff" ? cursor() : null}
              noteOf={(own: Line) => noteAt(props.notes, now().file.path, own)}
              draft={draft()}
              onPick={(at) => {
                if (draft() !== null) return
                setFocus("diff")
                setCursor(at)
              }}
            />
            <Show when={now().left > 0}>
              <text fg={theme.panelFaint}>{`… ${plural(now().left, "more line")} · o opens the file`}</text>
            </Show>
          </Show>
        )}
      </Show>
    </box>
  )

  const empty = () => {
    const now = loaded()
    if (!now) return failed() ? ["Git couldn't say what changed."] : []
    return view() === "uncommitted" || now.empty.length > 1
      ? now.empty
      : [...now.empty, "", "tab shows the other views"]
  }

  return (
    <>
      <Frame panel={panel()}>
        <Tabs />
        <Rule />
        <About />
        <box height={1} flexShrink={0} />
        <box height={rows()} flexShrink={0} flexDirection="row" overflow="hidden">
          <Show
            when={files().length > 0}
            fallback={
              <box paddingLeft={PAD_X} flexDirection="column">
                <For each={empty()}>
                  {(text, index) => <text fg={index() === 0 ? theme.text : theme.panelMuted}>{text}</text>}
                </For>
              </box>
            }
          >
            <Show when={beside() || focus() === "files"}>
              <Files />
            </Show>
            <Show when={beside()}>
              <box width={3} height={rows()} paddingLeft={1} flexShrink={0}>
                <text fg={theme.frame}>{"│\n".repeat(rows()).trimEnd()}</text>
              </box>
              <box width={1} flexShrink={0} />
            </Show>
            <Show when={beside() || focus() === "diff"}>
              <box paddingLeft={beside() ? 0 : PAD_X}>
                <Diff />
              </box>
            </Show>
          </Show>
        </box>
        <box height={1} flexShrink={0} />
        <Rule />
        <Footer
          items={footer()}
          notice={notice() ?? (props.asked ? `${props.agent} asks something · esc` : undefined)}
          width={inner()}
        />
      </Frame>
      {/* Over the window's own layers, so its dim covers the window. */}
      <Show when={question()} keyed>
        {(asking) => (
          <box position="absolute" top={0} left={0} width="100%" height="100%" zIndex={20}>
            <PutBackQuestion
              name={basename(asking.file.path)}
              bringing={asking.bringing}
              losing={asking.losing}
              agent={props.agent}
              onAnswer={(yes) => {
                setQuestion(null)
                if (yes) void move(asking, asking.losing)
              }}
            />
          </box>
        )}
      </Show>
    </>
  )
}

function noLines(file: FileRow): string {
  if (file.from !== null) return `Renamed from ${file.from.path}, nothing else changed.`
  return file.letter === "M" ? "Only its permissions changed." : "An empty file."
}

function movedText(done: Exclude<PutBack, { kind: "asks" }>, bringing: boolean): string {
  const not = bringing ? "Not brought back" : "Not put back"
  if (done.kind === "untracked") return `${not}: a later turn was not tracked`
  if (done.kind !== "done") return `${not}: ${done.reason}`
  if (bringing) return "Brought back"
  return done.undoable ? "Put back · x brings it back" : "Put back, but x can't bring it back"
}
