import type { OptimizedBuffer, Renderable, ScrollBoxRenderable } from "@opentui/core"
import { useRenderer } from "@opentui/solid"
import {
  type Accessor,
  batch,
  createComputed,
  createEffect,
  createMemo,
  createSignal,
  For,
  Match,
  on,
  onCleanup,
  onMount,
  Show,
  Switch,
  untrack,
} from "solid-js"
import type { SettingChange } from "../agent/settings.ts"
import type { Totals } from "../changes/changed-file.ts"
import type { Command } from "../input/commands.ts"
import { keyHint } from "../keys/keymap.ts"
import { settings } from "../settings/settings.ts"
import { movedPart } from "../session/moved.ts"
import { type TodoChange, todoChanges } from "../session/todos.ts"
import { shellNodeId } from "../session/shells.ts"
import type { Ask, Item, ItemId, Session } from "../session/types.ts"
import { forRows, forWalk, itemsOf } from "../session/walk.ts"
import { theme } from "../theme/theme.ts"
import { AgentRow } from "./agent.tsx"
import { pendingAsk } from "./ask/ask-surface.tsx"
import { ConversationHeader } from "./conversation-header.tsx"
import { invertCells } from "./invert.ts"
import { drawnMatches, markMatches } from "./find/marks.ts"
import type { FindMarks } from "./find/use-find.ts"
import { EDGE_GAP } from "./layout.ts"
import { Markdown } from "./markdown/markdown.tsx"
import { refTarget } from "./markdown/refs.ts"
import { MoreAbovePill } from "./new-lines-pill.tsx"
import { RewoundBand } from "./rewind/rewound-band.tsx"
import { ShellEndRow } from "./shell-end-row.tsx"
import { asksByTool, buildRows, foldRuns, REWOUND_ROW, type Row, RUN_SUFFIX, splitGroups } from "./structure.ts"
import { Divider, SystemRow } from "./system-row.tsx"
import { ThinkingRow } from "./thinking.tsx"
import { TodoRow } from "./todos/todo-row.tsx"
import { isPeerSend, PeerSendRow } from "./peer-send-row.tsx"
import { ToolCallRow } from "./tool-call.tsx"
import { ToolGroupRow, ToolRunRow } from "./tool-group.tsx"
import { TurnEndRow } from "./turn-end.tsx"
import { WorkingRow } from "./working-row.tsx"
import { isShell } from "../session/shells.ts"
import { UserMessageRow } from "./user-message.tsx"
import type { Workspace } from "./welcome.tsx"

export type ScrollState = { atBottom: boolean; newLines: number }

const sameList = <T,>(a: T[], b: T[]) => a.length === b.length && a.every((one, index) => b[index] === one)

type ChatProps = {
  session: Session
  commands: Command[]
  settingChange?: (text: string) => SettingChange | null
  width: number
  selected: string | null
  expanded: Record<string, boolean>
  onOverflow: (id: string, overflowing: boolean) => void
  onToggle: (id: string) => void
  onOpenAgent: (id: string) => void
  onOpenImage: (id: string) => void
  onOpenRef: (id: string) => void
  // Whether a running agent or workflow shows its progress in the agent panel instead of its chat row.
  docked: (id: string) => boolean
  // The keys for a message still waiting for the agent.
  waitingHint?: (id: string) => string | null
  // See `imagesBefore` in markdown/refs.ts.
  imagesBefore: (id: string) => number
  // What the turn that ends with these items did to files, while there is anything to show.
  changedBy?: (turnEnds: readonly string[]) => Totals | undefined
  onChanges?: (turnEnds: readonly string[]) => void
}

type ChatViewProps = ChatProps & {
  rows: Accessor<Row[]>
  workspace: Workspace
  model: string | null
  earlier: boolean
  onReachTop: () => void
  onScrollState: (state: ScrollState) => void
  scrollRef: (scroll: ScrollBoxRenderable) => void
  onRedo: () => void
  find?: FindMarks | null
  // Given a way to ask for the last row in view.
  lastInViewRef?: (read: () => string | null) => void
}

function isKind<K extends Item["kind"]>(item: Item, kind: K): item is Extract<Item, { kind: K }> {
  return item.kind === kind
}

type RowProps = ChatProps & {
  row: Row
  ask: Ask | null
  askOf: (id: string) => Ask | null
  todoChange: (id: string) => TodoChange | null
  previous: Row["kind"] | undefined
  agentIndex: number
  // The row belongs to an open run of a finished turn.
  nested: boolean
  waiting: number
  shells: string[]
  // The row's call waits behind another call's question.
  behind: boolean
  viewport: () => ScrollBoxRenderable["viewport"] | undefined
  // The file of the plan the user is asked about. The ask shows its text, so its row here is one line meanwhile.
  askedPlan: string | null
  // The height a row far off screen keeps while it draws nothing.
  frozen: number | undefined
  onBox: (box: Renderable) => void
}

function RowView(props: RowProps) {
  const item = <K extends Item["kind"]>(kind: K) => {
    const found = props.session.byId[props.row.id]
    return found && isKind(found, kind) ? found : undefined
  }
  const peerSend = () => {
    const tool = item("tool")
    return tool && isPeerSend(tool) ? tool : undefined
  }

  const turnEnds = () =>
    props.row.kind === "end"
      ? props.row.turnEnds.flatMap((id) => {
          const found = props.session.byId[id]
          return found?.kind === "turn-end" ? [found] : []
        })
      : null
  const openShell = (taskId: string) => props.onOpenAgent(shellNodeId(taskId))
  const gap = () => (props.previous === "end" && props.row.kind === "user" ? 2 : 1)

  return (
    <box
      ref={props.onBox}
      marginTop={gap()}
      paddingLeft={props.nested ? 2 : 0}
      height={props.frozen}
      renderAfter={function () {
        const id = props.selected
        if (!id || theme.selection !== null) return
        const row = props.row
        // A group's header and each call in it are selected on their own.
        if (row.kind === "group") {
          const part = id === row.id || row.members.includes(id) ? this.findDescendantById(id) : undefined
          if (part) invertCells(part, props.viewport())
        } else if (id === row.id)
          invertCells((props.nested ? this.findDescendantById(id) : undefined) ?? this, props.viewport())
        // A selected reference is reversed in its own text run.
        else if (id.startsWith(`${props.row.id}/`) && !refTarget(id)) {
          const label = this.findDescendantById(id)
          if (label) invertCells(label, props.viewport())
        }
      }}
    >
      <Show when={props.frozen === undefined}>
        <Switch>
          <Match when={item("user")}>
            {(user) => (
              <UserMessageRow
                item={user()}
                commands={props.commands}
                settingChange={props.settingChange}
                hint={props.waitingHint?.(user().id)}
                selected={props.selected === user().id}
                expanded={props.expanded[user().id] === true}
                selection={props.selected}
                onOverflow={props.onOverflow}
                onToggle={props.onToggle}
                onOpenImage={props.onOpenImage}
              />
            )}
          </Match>
          <Match when={props.row.kind === "tool" && peerSend()}>
            {(tool) => (
              <PeerSendRow
                item={tool()}
                selected={props.selected === tool().id}
                expanded={props.expanded[tool().id] === true}
              />
            )}
          </Match>
          <Match when={props.row.kind === "tool" && item("tool")?.toolKind === "todo" && item("tool")}>
            {(tool) => (
              <TodoRow change={props.todoChange(tool().id)} item={tool()} selected={props.selected === tool().id} />
            )}
          </Match>
          <Match when={(props.row.kind === "tool" || props.row.kind === "brief") && item("tool")}>
            {(tool) => (
              <ToolCallRow
                item={tool()}
                ask={props.ask}
                task={props.session.tasks[tool().taskId ?? ""]}
                cwd={props.session.info?.cwd || process.cwd()}
                selected={props.selected === tool().id}
                expanded={props.expanded[tool().id] === true}
                selection={props.selected}
                brief={props.row.kind === "brief" || (props.askedPlan !== null && tool().summary === props.askedPlan)}
                behind={props.behind}
                onToggle={props.onToggle}
                onOpenShell={openShell}
                onOpenImage={props.onOpenImage}
              />
            )}
          </Match>
          <Match when={props.row.kind === "group" ? props.row : undefined}>
            {(group) => (
              <ToolGroupRow
                session={props.session}
                id={group().id}
                members={group().members}
                cwd={props.session.info?.cwd || process.cwd()}
                selection={props.selected}
                expanded={props.expanded}
                askOf={props.askOf}
                onToggle={props.onToggle}
              />
            )}
          </Match>
          <Match when={props.row.kind === "run" ? props.row : undefined}>
            {(run) => (
              <ToolRunRow
                session={props.session}
                id={run().id}
                rows={run().rows}
                selected={props.selected === run().id}
                open={props.expanded[run().id] === true}
                onToggle={props.onToggle}
              />
            )}
          </Match>
          <Match when={props.row.kind === "agent" ? item("tool") : undefined}>
            {(tool) => (
              <AgentRow
                item={tool()}
                index={props.agentIndex}
                session={props.session}
                selected={props.selected === tool().id}
                docked={props.docked(tool().id)}
                onOpen={props.onOpenAgent}
              />
            )}
          </Match>
          <Match when={item("text")}>
            {(text) => (
              <box>
                <Markdown
                  markdown={text().markdown}
                  streaming={text().streaming}
                  width={props.width}
                  chat={{
                    itemId: text().id,
                    selection: props.selected,
                    expanded: props.expanded,
                    images: props.imagesBefore(text().id),
                    onOpenImage: props.onOpenImage,
                    onOpenRef: props.onOpenRef,
                    onToggle: props.onToggle,
                  }}
                />
              </box>
            )}
          </Match>
          <Match when={item("system")}>{(system) => <SystemRow item={system()} />}</Match>
          <Match when={item("thinking")}>
            {(thinking) => (
              <ThinkingRow
                item={thinking()}
                selected={props.selected === thinking().id}
                expanded={props.expanded[thinking().id] === true}
                onToggle={props.onToggle}
              />
            )}
          </Match>
          <Match when={item("shell-end")}>
            {(end) => <ShellEndRow session={props.session} item={end()} onOpen={openShell} />}
          </Match>
          <Match when={turnEnds()}>
            {(parts) => {
              const ends = () => parts().map((part) => part.id)
              return (
                <TurnEndRow
                  parts={parts()}
                  waiting={props.waiting}
                  shells={props.shells}
                  changed={props.changedBy?.(ends())}
                  onChanges={() => props.onChanges?.(ends())}
                />
              )
            }}
          </Match>
        </Switch>
      </Show>
    </box>
  )
}

export const holdsSelection = (row: Row, selected: string | null) =>
  selected !== null &&
  (selected === row.id || selected.startsWith(`${row.id}/`) || (row.kind === "group" && row.members.includes(selected)))

const rowKeys = (rows: Row[]) => rows.map((row) => `${row.kind} ${row.id}`)

const rowsOf = (chat: Session) => {
  const asks = asksByTool(chat)
  const rows = buildRows(chat, asks)
  return settings.finishedTurns === "fold" ? foldRuns(chat, rows, asks) : splitGroups(chat, rows)
}

// A row keeps its object while it stays the same, and the list its own, so their views do not run again. The rows of a
// run in `expanded` follow it.
export function createRows(session: () => Session, expanded: Record<string, boolean>) {
  // What moved here from another provider does not change any more.
  const older = createMemo(() => movedPart(session()))
  const olderRows = createMemo(() => {
    const part = older()
    return part ? rowsOf(part) : []
  })
  const built = createMemo(
    (previous: Row[]) => {
      const old = new Map(previous.map((row) => [row.id, row]))
      return [...olderRows(), ...rowsOf(forWalk(session()))].map((row) => {
        const kept = old.get(row.id)
        if (!kept || kept.kind !== row.kind) return row
        if (kept.kind === "end" && row.kind === "end") return sameList(kept.turnEnds, row.turnEnds) ? kept : row
        if (kept.kind === "group" && row.kind === "group") return sameList(kept.members, row.members) ? kept : row
        if (kept.kind === "run" && row.kind === "run")
          return sameList(rowKeys(kept.rows), rowKeys(row.rows)) ? kept : row
        return kept
      })
    },
    [],
    { equals: sameList },
  )
  return createMemo(() =>
    built().flatMap((row) => {
      const rows: Row[] = [row]
      return row.kind === "run" && expanded[row.id] === true ? rows.concat(row.rows) : rows
    }),
  )
}

// What a row's view needs from the whole chat.
type Place = { row: Row; previous: Row["kind"] | undefined; agentIndex: number; nested: boolean }

// The rows' places by id, each the one `before` has while it stays the same.
function placesOf(rows: Row[], before: ReadonlyMap<string, Place>): ReadonlyMap<string, Place> {
  const nested = new Set(rows.flatMap((row) => (row.kind === "run" ? row.rows.map((inner) => inner.id) : [])))
  let agents = 0
  return new Map(
    rows.map((row, index) => {
      const old = before.get(row.id)
      const place: Place = {
        row,
        previous: rows[index - 1]?.kind,
        agentIndex: row.kind === "agent" ? agents++ : 0,
        nested: nested.has(row.id),
      }
      const same =
        old?.row === row &&
        old.previous === place.previous &&
        old.agentIndex === place.agentIndex &&
        old.nested === place.nested
      return [row.id, same ? old : place]
    }),
  )
}

export const pageScroll = (scroll: ScrollBoxRenderable, page: 1 | -1) =>
  scroll.scrollBy({ x: 0, y: page * Math.max(1, scroll.viewport.height - 2) })

// Where the reply or `context` written right before an ask starts: the text ahead of the calls still running.
function textBefore(session: Session, ask: Ask): ItemId | null {
  // A subagent's ask follows no text of this chat.
  if (ask.agent) return null
  let first: ItemId | null = null
  const { items, byId } = forWalk(session)
  for (let index = items.indexOf(ask.id) - 1; index >= 0; index--) {
    const item = byId[items[index] ?? ""]
    // A message still waiting for the agent sits among the items, though the chat draws it below them.
    if (!item || item.kind === "ask" || item.kind === "thinking" || (item.kind === "user" && item.queue === "queued"))
      continue
    // A plan reported without an ask is asked about after its turn has ended.
    if (item.kind === "turn-end" && ask.ownPlan && first === null) continue
    if (item.kind === "text") {
      if (!item.quiet) first = item.id
    } else if (first !== null || item.kind !== "tool" || item.status !== "running") break
  }
  return first
}

// Where the items `test` holds for start, when it holds for all that follow the first one.
function firstOf<T>(items: readonly T[], test: (item: T) => boolean): number {
  let low = 0
  let high = items.length
  while (low < high) {
    const middle = (low + high) >> 1
    const item = items[middle]
    if (item !== undefined && test(item)) high = middle
    else low = middle + 1
  }
  return low
}

// The running calls after the one the chat is asking about: the agent runs them once that is answered. One with output
// already runs next to it.
function behindAsk(session: Session): Set<ItemId> {
  const ask = pendingAsk(session)
  const from = ask && !ask.agent ? session.items.indexOf(ask.toolUseId) : -1
  if (from < 0) return new Set()
  return new Set(
    session.items.slice(from + 1).filter((id) => {
      const item = session.byId[id]
      return item?.kind === "tool" && item.status === "running" && !item.result
    }),
  )
}

// How long rows may still move to their new places after a change that is no new content.
const SETTLE_MS = 300
// The frames a fold opened at the bottom may take to be laid out.
const REVEAL_FRAMES = 3

// How long the search waits for a match it opened something for; then its row has to do.
const MATCH_MS = 400

export function ChatView(props: ChatViewProps) {
  let scroll: ScrollBoxRenderable | undefined
  // The scroll height when the user left the bottom, so growth since then counts as new lines.
  let leftAtHeight: number | null = null
  let reachedTop = false
  const rowIds = createMemo(() => props.rows().map((row) => row.id))
  // Rows that come or fold away above the lines the user reads leave those lines where they are: the first row in view
  // keeps its place through the next layout.
  let holding = false
  function holdPlace(): void {
    const box = scroll
    if (!box || holding || box.scrollTop >= box.scrollHeight - box.viewport.height) return
    const edge = box.viewport.y
    // A row made just now sits at the top with no height, so it is never the one in view.
    const row = rowIds()
      .map((id) => boxes.get(id))
      .find((candidate) => candidate && candidate.y + candidate.height > edge)
    if (!row) return
    holding = true
    const top = box.scrollTop
    const release = box.anchor(row)
    box.afterLayout(() => {
      holding = false
      release()
      // Only what came above the view was there when the user left the bottom.
      if (leftAtHeight !== null) leftAtHeight = Math.min(leftAtHeight + box.scrollTop - top, box.scrollHeight)
    })
  }
  createEffect(
    on(rowIds, (ids, previous) => {
      const first = previous?.[0]
      if (first === undefined || ids[0] === first || !ids.includes(first)) return
      reachedTop = false
      holdPlace()
    }),
  )
  createEffect(
    on(
      () => props.earlier,
      () => {
        reachedTop = false
        holdPlace()
      },
      { defer: true },
    ),
  )
  const runIds = createMemo(() => rowIds().filter((id) => id.endsWith(RUN_SUFFIX)), [], { equals: sameList })
  createEffect(on(runIds, holdPlace, { defer: true }))
  const places = createMemo((before: ReadonlyMap<string, Place>) => placesOf(props.rows(), before), new Map())
  const older = createMemo(() => movedPart(props.session))
  const olderAsks = createMemo(() => {
    const part = older()
    return part ? itemsOf(part, "ask") : []
  })
  // The asks' ids by the call they are about.
  const asks = forRows(
    createMemo(
      () => new Map([...olderAsks(), ...itemsOf(props.session, "ask")].map((ask) => [ask.toolUseId, ask.id])),
      new Map<string, ItemId>(),
      { equals: (a, b) => a.size === b.size && [...b].every(([tool, ask]) => a.get(tool) === ask) },
    ),
  )
  const askOf = (tool: string) => {
    const id = asks().get(tool)
    const item = id === undefined ? undefined : props.session.byId[id]
    return item?.kind === "ask" ? item : null
  }
  const behind = forRows(
    createMemo(() => behindAsk(props.session), undefined, {
      equals: (a, b) => a.size === b.size && [...b].every((id) => a.has(id)),
    }),
  )
  const olderChanges = createMemo(() => {
    const part = older()
    return part ? [...todoChanges(part)] : []
  })
  const changes = forRows(
    createMemo(() => new Map([...olderChanges(), ...todoChanges(props.session)]), undefined, {
      equals: (a, b) => Bun.deepEquals(a, b),
    }),
  )
  const waitingAgents = createMemo(
    () =>
      Object.values(props.session.tasks).filter(
        (task) => task.kind === "agent" && task.background && task.parentId === null && task.state === "running",
      ).length,
  )
  // The agent goes on when they end, so the turn before them is not done.
  const waitingShells = createMemo(() =>
    Object.values(props.session.tasks)
      .filter((task) => isShell(task) && task.parentId === null && task.state === "running")
      .map((task) => task.description || task.command.split(/\s+/)[0] || "shell"),
  )
  // The end of the latest turn, unless a new message went out after it.
  const latestEnd = forRows(
    createMemo(() => {
      const last = props.rows().findLast((row) => row.kind === "end" || row.kind === "user")
      return last?.kind === "end" ? last.id : undefined
    }),
  )
  // A divider right above the prompt's rule reads as one block, so it gets a row of its own.
  const endsWithDivider = createMemo(() => {
    const last = props.rows().at(-1)
    const item = last?.kind === "system" ? props.session.byId[last.id] : undefined
    return item?.kind === "system" && item.level === "info"
  })

  // Every layout pass walks every node in the chat, so rows far off screen draw as an empty box of their height.
  // The turn still running and the selected row always draw.
  const boxes = new Map<string, Renderable>()
  const heights = new Map<string, number>()
  // Each row has signals of its own. With one for all, each of them would run whenever anything in the chat changed.
  const views = new Map<string, { move: (place: Place) => void; freeze: (height: number | undefined) => void }>()
  createComputed(
    on(
      places,
      (now, before) => {
        for (const [id, place] of now) if (before?.get(id) !== place) views.get(id)?.move(place)
      },
      { defer: true },
    ),
  )
  let frozen = new Set<string>()
  function setFrozen(next: Set<string>): void {
    const before = frozen
    frozen = next
    batch(() => {
      for (const id of before) if (!next.has(id)) views.get(id)?.freeze(undefined)
      for (const id of next) if (!before.has(id)) views.get(id)?.freeze(heights.get(id))
    })
  }
  const thaw = (id: string) => {
    if (frozen.has(id)) setFrozen(new Set([...frozen].filter((other) => other !== id)))
  }
  let lastView = ""
  createEffect(
    on(
      () => props.width,
      () => {
        heights.clear()
        setFrozen(new Set<string>())
      },
      { defer: true },
    ),
  )
  const turnStart = createMemo(() => props.rows().findLastIndex((row) => row.kind === "user"))
  createEffect(
    on(
      () => props.selected,
      (id) => {
        if (!id) return
        const row = props.rows().find((candidate) => holdsSelection(candidate, id))
        if (row) thaw(row.id)
        // A selection in a frozen row, or in a row made just now, has its place only after the next layout.
        scroll?.afterLayout(() => scroll?.scrollChildIntoView(id))
      },
    ),
  )

  const lastInView = () => {
    if (!scroll) return null
    const bottom = scroll.scrollTop + scroll.viewport.height
    const inView = (id: string) => (boxes.get(id)?.getComputedLayout().top ?? Infinity) < bottom
    return rowIds().findLast(inView) ?? null
  }
  onMount(() => props.lastInViewRef?.(lastInView))

  // Lines that wrap anew are no new lines: what was counted before the width changed stays counted until they settle.
  let width: number | undefined
  let newLines = 0
  let settleUntil = 0
  function countNewLines(box: ScrollBoxRenderable): number {
    const atBottom = box.scrollTop >= box.scrollHeight - box.viewport.height
    if (width !== undefined && width !== box.viewport.width) settleUntil = Date.now() + SETTLE_MS
    width = box.viewport.width
    if (atBottom) leftAtHeight = null
    else if (Date.now() < settleUntil) leftAtHeight = box.scrollHeight - newLines
    else leftAtHeight ??= box.scrollHeight
    newLines = box.scrollHeight - (leftAtHeight ?? box.scrollHeight)
    return newLines
  }

  // A fold opened at the bottom keeps its header in view, where following the bottom would push it off the top.
  let reveal: { id: string; frames: number } | null = null
  const openIds = createMemo(() => Object.keys(props.expanded).filter((id) => props.expanded[id] === true))
  createComputed(
    on(
      openIds,
      (now, before) => {
        // What a fold adds or takes away is no new content.
        settleUntil = Date.now() + SETTLE_MS
        const [id, more] = now.filter((one) => !before?.includes(one))
        const box = scroll
        if (!id || more || !box || props.find || box.scrollTop < box.scrollHeight - box.viewport.height) return
        reveal = { id, frames: 0 }
      },
      { defer: true },
    ),
  )
  function showHeader(box: ScrollBoxRenderable): void {
    if (!reveal) return
    const header = box.content.findDescendantById(reveal.id)
    if (header && header.y < box.viewport.y) {
      box.scrollBy({ x: 0, y: header.y - box.viewport.y })
      // What opened below is not new.
      settleUntil = Date.now() + SETTLE_MS
      newLines = 0
      reveal = null
    } else if (++reveal.frames >= REVEAL_FRAMES) reveal = null
    else box.requestRender()
  }

  // The match the search is at. A thought's text is beside the box with its id, so its row is looked in then.
  const matchAt = () => {
    const at = props.find?.at
    const row = at && boxes.get(at.row)
    if (!at || !row) return undefined
    const pattern = props.find?.pattern ?? /$^/g
    const own = row.findDescendantById(at.id)
    const blockOf = (id: string) => own?.findDescendantById(`${id}/block`)
    // In a fold, the match counts from the fold's own; what its header line adds comes first.
    const fold = at.inside && blockOf(at.inside.id)
    if (at.inside && fold) {
      const held = drawnMatches(fold, pattern)
      const nth = at.nth - at.inside.from + Math.max(0, held.length - at.inside.count)
      if (held.length > 0) return held[nth] ?? held.at(-1)
    }
    // A closed fold ahead of the match draws fewer of its matches than its text holds.
    const nth = at.before.reduce((left, span) => {
      const block = blockOf(span.id)
      return block ? left - span.count + drawnMatches(block, pattern).length : left
    }, at.nth)
    const inside = own ? drawnMatches(own, pattern) : []
    const matches = inside.length > 0 ? inside : drawnMatches(row, pattern)
    return matches[Math.max(0, nth)] ?? matches.at(-1)
  }
  // When the match has to be on the screen; what opened for it is laid out a frame or more later.
  let showMatchBy: number | null = null
  let matchFrames = 0
  createEffect(
    on(
      () => props.find?.seq,
      () => {
        const at = props.find?.at
        if (!at || !scroll) return
        showMatchBy = Date.now() + MATCH_MS
        matchFrames = 0
        scroll.content.viewportCulling = false
        thaw(at.row)
        scroll.requestRender()
      },
      { defer: true },
    ),
  )
  function showMatch(box: ScrollBoxRenderable): void {
    if (showMatchBy === null) return
    matchFrames++
    const match = matchFrames > 1 ? matchAt() : undefined
    if (!match && Date.now() < showMatchBy) return box.requestRender()
    showMatchBy = null
    box.content.viewportCulling = true
    const at = props.find?.at
    const row = at ? boxes.get(at.row) : undefined
    const top = match ? match.text.y + (match.cells[0]?.y ?? 0) : row?.y
    if (top === undefined) return
    const line = top - box.viewport.y
    if (line < 1 || line >= box.viewport.height - 1)
      box.scrollBy({ x: 0, y: line - Math.floor(box.viewport.height / 3) })
  }
  function mark(buffer: OptimizedBuffer): void {
    if (!props.find || !scroll) return
    const view = scroll.viewport
    const inView = rowIds().flatMap((id) => {
      const box = boxes.get(id)
      return box && !frozen.has(id) && box.y < view.y + view.height && box.y + box.height > view.y ? [box] : []
    })
    markMatches(buffer, inView, view, props.find.pattern, matchAt())
  }
  const renderer = useRenderer()
  createEffect(() => {
    if (!props.find) return
    renderer.addPostProcessFn(mark)
    renderer.requestRender()
    onCleanup(() => {
      renderer.removePostProcessFn(mark)
      renderer.requestRender()
    })
  })

  function freezeFar(box: ScrollBoxRenderable): void {
    const view = `${box.scrollTop}:${box.scrollHeight}:${box.viewport.height}:${props.selected}:${props.find?.seq}:${props.rows().length}`
    if (view === lastView) return
    lastView = view
    const page = box.viewport.height
    const top = box.viewport.y
    const bottom = top + page
    const before = frozen
    const next = new Set<string>()
    const placed = props
      .rows()
      .slice(0, Math.max(turnStart(), 0))
      .flatMap((row) => {
        const element = boxes.get(row.id)
        return element ? [{ row, element }] : []
      })
    // The rows within `margin` of the view, from the first to before the last. Each is below the one before it, so few
    // of them are asked for their place.
    const within = (margin: number) => [
      firstOf(placed, ({ element }) => element.y + element.height >= top - margin),
      firstOf(placed, ({ element }) => element.y > bottom + margin),
    ]
    // A row draws again a page before it comes into view and stops two pages after it left, so scrolling back and
    // forth does not build it over and over.
    const [drawFrom = 0, drawTo = 0] = within(page)
    const [keepFrom = 0, keepTo = 0] = within(2 * page)
    placed.forEach(({ row, element }, index) => {
      const isFrozen = before.has(row.id)
      if (isFrozen ? index >= drawFrom && index < drawTo : index >= keepFrom && index < keepTo) return
      if (holdsSelection(row, props.selected) || row.id === props.find?.at?.row) return
      if (!isFrozen) heights.set(row.id, element.height)
      next.add(row.id)
    })
    setFrozen(next)
  }

  const openAsk = createMemo(() => pendingAsk(props.session))
  // Every row reads it, so it is made again only for another ask, not for each change of the chat.
  const askedPlan = createMemo(() => openAsk()?.plan?.path || null)
  const asked = createMemo(() => {
    const ask = openAsk()
    const from = ask && textBefore(props.session, ask)
    return ask && from ? { id: ask.requestId, from, plan: ask.toolKind === "plan" } : null
  })
  const [moreAbove, setMoreAbove] = createSignal(false)
  // The ask whose text the user has scrolled back to the start of.
  let seenAsk: string | null = null
  function lookAbove(box: ScrollBoxRenderable): void {
    const text = asked()
    const row = text && text.id !== seenAsk ? boxes.get(text.from) : undefined
    if (!text || !row) return void setMoreAbove(false)
    const top = row.getComputedLayout().top - box.scrollTop
    setMoreAbove(top < 0)
    // At the bottom the start can still be pushed out of view, as by an image that loads late.
    if (top >= 0 && top < box.viewport.height && box.scrollTop < box.scrollHeight - box.viewport.height)
      seenAsk = text.id
  }
  // A plan ask scrolls the plan with the page keys, so there the chat is reached with the mouse.
  const aboveKey = () => (asked()?.plan ? null : keyHint("page-up")) ?? "click"

  return (
    <>
      <Show when={moreAbove()}>
        <MoreAbovePill keyName={aboveKey()} onClick={() => scroll && pageScroll(scroll, -1)} />
      </Show>
      <scrollbox
        ref={(element) => {
          scroll = element
          props.scrollRef(element)
        }}
        renderAfter={function () {
          if (props.earlier && this.scrollTop === 0 && !reachedTop) {
            reachedTop = true
            props.onReachTop()
          }
          showHeader(this)
          const atBottom = this.scrollTop >= this.scrollHeight - this.viewport.height
          props.onScrollState({ atBottom, newLines: countNewLines(this) })
          showMatch(this)
          freezeFar(this)
          lookAbove(this)
        }}
        flexGrow={1}
        stickyScroll
        stickyStart="bottom"
        paddingX={EDGE_GAP}
        contentOptions={{ layoutMode: "list" }}
        verticalScrollbarOptions={{ visible: false }}
      >
        <Show when={props.session.conversation > 0}>
          <ConversationHeader workspace={props.workspace} model={props.model} width={props.width - 2 * EDGE_GAP} />
        </Show>
        <Show when={props.earlier}>
          <box marginTop={1}>
            <Divider text="earlier chat" />
          </box>
        </Show>
        <For each={rowIds()}>
          {(id) => {
            if (id === REWOUND_ROW)
              return (
                <Show when={props.session.rewound}>
                  {(rewound) => <RewoundBand rewound={rewound()} onRedo={props.onRedo} />}
                </Show>
              )
            const first = untrack(places).get(id)
            if (!first) return null
            const [place, setPlace] = createSignal(first)
            const [height, setHeight] = createSignal<number>()
            views.set(id, { move: setPlace, freeze: setHeight })
            const ask = createMemo(() => askOf(id))
            onCleanup(() => {
              views.delete(id)
              frozen.delete(id)
              boxes.delete(id)
              heights.delete(id)
            })
            return (
              <RowView
                {...props}
                width={props.width - 2 * EDGE_GAP}
                row={place().row}
                ask={ask()}
                askOf={askOf}
                askedPlan={askedPlan()}
                todoChange={(tool) => changes().get(tool) ?? null}
                previous={place().previous}
                agentIndex={place().agentIndex}
                nested={place().nested}
                waiting={id === latestEnd() ? waitingAgents() : 0}
                shells={id === latestEnd() ? waitingShells() : []}
                behind={behind().has(id)}
                viewport={() => scroll?.viewport}
                frozen={height()}
                onBox={(box) => boxes.set(id, box)}
              />
            )
          }}
        </For>
        <WorkingRow session={props.session} width={props.width - 2 * EDGE_GAP} />
        <Show when={endsWithDivider()}>
          <box height={1} flexShrink={0} />
        </Show>
      </scrollbox>
    </>
  )
}
