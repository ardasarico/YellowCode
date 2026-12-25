import type { KeyEvent, ScrollBoxRenderable } from "@opentui/core"
import { createMemo, createSignal, For, Show, untrack } from "solid-js"
import { theme } from "../../theme/theme.ts"
import { wrapText } from "../markdown/layout.ts"
import {
  type DialogItem,
  type DialogLine,
  type DialogRow,
  type DialogSection,
  dialogLines,
  filterSections,
  isRow,
  jumpStep,
  moveSelection,
  selectableIds,
} from "./list.ts"
import { type FooterAction, ListView, onAccent, PAD_X } from "./list-view.tsx"
import { SearchField } from "./search-field.tsx"
import { searchFooter, type TabApi } from "./tabbed-dialog.tsx"
import { clearsSearch, editText } from "./typing.ts"

export type TwoPaneProps = {
  api: TabApi
  sections: DialogSection[]
  filter?: (sections: DialogSection[], query: string) => DialogSection[]
  searchPlaceholder: string
  empty: (query: string) => string
  // The right pane, `width` columns wide: text lines and rows Enter runs, with the actions side by side under it.
  detail: (row: DialogRow, width: number) => DialogItem[]
  actions: (row: DialogRow) => DialogRow[]
  // Enter on an action or on a row of the detail.
  onAction: (row: DialogRow, action: DialogRow) => void
  // Sees the keys of the list pane first; returning true keeps the pane from handling them.
  onKey?: (key: KeyEvent, row: DialogRow | undefined, query: string) => boolean
  // The list pane's footer; the actions have their own.
  footer: (row: DialogRow) => FooterAction[]
  // The actions go under the detail's first line instead of at the bottom.
  actionsOnTop?: boolean
  // A muted line under the actions at the bottom, while there are any.
  actionsNote?: string
  // Sees the keys of the detail pane first, with the row or action that has the focus there.
  onDetailKey?: (key: KeyEvent, row: DialogRow, focused: DialogRow | undefined) => boolean
  onDetailPaste?: (line: string) => void
  detailFooter?: (row: DialogRow, focused: DialogRow | undefined) => FooterAction[] | null
}

const NARROW_BELOW = 90
const MIN_LIST = 28
const LIST_SHARE = 0.4
// The search row, its underline and the blank under it.
const SEARCH_ROWS = 3
// The blank columns between each pane's selected bar and the `│`.
const GAP = 2

// The blank, the rule and the actions under the detail.
const ACTION_ROWS = 3
const ACTION_GAP = "   "

const DETAIL_FOOTER: FooterAction[] = [
  { key: "←→", action: "select" },
  { key: "enter", action: "choose" },
  { key: "esc", action: "back" },
]

// The empty text wraps in the list pane, which is narrow beside the detail.
const textLines = (lines: DialogLine[], text: string, width: number): DialogLine[] =>
  lines.length > 0
    ? lines
    : wrapText(text, Math.max(10, width)).map((line, index) => ({
        kind: "text",
        text: { id: `empty-${index}`, spans: [{ text: line, fg: theme.panelMuted }] },
      }))

// The list on the left and the selected row's detail on the right; under an inner width of 90 the detail takes
// the list's place while it has the focus.
export function TwoPane(props: TwoPaneProps) {
  const [query, setQuery] = createSignal("")
  const [chosen, setChosen] = createSignal<string>()
  const [pane, setPane] = createSignal<"list" | "detail">("list")
  const [focus, setFocus] = createSignal<string>()

  const visible = createMemo(() => (props.filter ?? filterSections)(props.sections, query()))
  const ids = createMemo(() => selectableIds(visible()))
  // No chosen row means the search row has the focus.
  const selectedId = () => {
    const id = chosen()
    if (id === undefined) return undefined
    return ids().includes(id) ? id : ids()[0]
  }
  const selectedRow = () =>
    visible()
      .flatMap((section) => section.rows)
      .filter(isRow)
      .find((row) => row.id === selectedId())

  // While the search row has the focus, the detail shows the first row found instead of nothing.
  const shownId = () => selectedId() ?? ids()[0]
  const shownRow = () =>
    visible()
      .flatMap((section) => section.rows)
      .filter(isRow)
      .find((row) => row.id === shownId())

  const narrow = () => props.api.width() < NARROW_BELOW
  const listWidth = () =>
    narrow() ? props.api.width() : Math.max(MIN_LIST, Math.floor(props.api.width() * LIST_SHARE))
  const detailBox = () => props.api.width() + PAD_X - listWidth() - 1
  const detailList = () => (narrow() ? props.api.width() : detailBox() - GAP - PAD_X)

  const detailSections = createMemo((): DialogSection[] => {
    const row = shownRow()
    return row ? [{ title: "", rows: props.detail(row, detailList()) }] : []
  })
  const actions = createMemo(() => {
    const row = shownRow()
    return row ? props.actions(row) : []
  })
  const actionIds = () => actions().map((action) => action.id)
  const note = () => (actions().length > 0 ? props.actionsNote : undefined)
  const bodyIds = createMemo(() => selectableIds(detailSections()))
  const focusId = () => {
    const id = focus()
    if (id !== undefined && (actionIds().includes(id) || bodyIds().includes(id))) return id
    return actionIds()[0] ?? bodyIds()[0]
  }
  const focusedItem = () =>
    [...actions(), ...detailSections().flatMap((section) => section.rows.filter(isRow))].find(
      (row) => row.id === focusId(),
    )
  const detailFocused = () => props.api.focused() && pane() === "detail"

  const listRows = () => Math.max(0, props.api.rows() - SEARCH_ROWS)
  const listSelected = () => (props.api.focused() && pane() === "list" ? selectedId() : undefined)
  const bodySelected = () => (detailFocused() && bodyIds().includes(focusId() ?? "") ? focusId() : undefined)

  // While the detail has the focus, the list's selected row keeps an accent label.
  const marked = createMemo(() =>
    pane() === "list"
      ? visible()
      : visible().map(({ title, rows }) => ({
          title,
          rows: rows.map((row) => (isRow(row) && row.id === selectedId() ? { ...row, labelColor: theme.accent } : row)),
        })),
  )
  const listLines = createMemo(() =>
    textLines(dialogLines(marked(), selectedId()), props.empty(query()), narrow() ? listWidth() : listWidth() - GAP),
  )
  const detailLines = createMemo(() => dialogLines(detailSections(), bodySelected()))

  const search = (text: string) => {
    setQuery(text)
    setChosen(selectedId())
  }

  const listKeys = (key: KeyEvent) => {
    const row = selectedRow()
    if (props.onKey?.(key, row, query())) return true
    const id = selectedId()
    const jump = jumpStep(key, listRows() - 2)
    if (jump !== null) setChosen(moveSelection(ids(), id, jump))
    else if (key.name === "up") {
      if (id === undefined) props.api.toStrip()
      else setChosen(ids().indexOf(id) <= 0 ? undefined : moveSelection(ids(), id, -1))
    } else if (key.name === "down") setChosen(moveSelection(ids(), id, 1))
    else if (key.name === "right" || key.name === "return") {
      if (!row) return true
      setFocus(undefined)
      setPane("detail")
    } else if (key.name === "escape") {
      if (!query()) return false
      search("")
    } else {
      const text = editText(query(), key)
      if (text !== null) search(text)
    }
    return true
  }

  // A detail with nothing to select scrolls with ↑↓ when it is taller than its room.
  let detailScroll: ScrollBoxRenderable | undefined

  // ←→ move along the actions. ↑↓ move between them and the rows, which are above them or, with the actions on top,
  // under them.
  const detailKeys = (key: KeyEvent) => {
    const owner = selectedRow()
    if (owner && props.onDetailKey?.(key, owner, focusedItem())) return true
    const body = bodyIds()
    const jump = jumpStep(key, props.api.rows() - ACTION_ROWS - 2)
    if (jump !== null) {
      if (body.length === 0) detailScroll?.scrollBy({ x: 0, y: jump })
      else setFocus(moveSelection(body, focusId(), jump))
      return true
    }
    const id = focusId()
    const onActions = id !== undefined && actionIds().includes(id)
    if (key.name === "escape") setPane("list")
    else if (key.name === "left") {
      if (onActions && actionIds().indexOf(id) > 0) setFocus(moveSelection(actionIds(), id, -1))
      else setPane("list")
    } else if (key.name === "right") {
      if (onActions) setFocus(moveSelection(actionIds(), id, 1))
    } else if (key.name === "up" || key.name === "down") {
      const step = key.name === "up" ? -1 : 1
      const towardRows = key.name === (props.actionsOnTop ? "down" : "up")
      // The row next to the actions.
      const near = props.actionsOnTop ? body[0] : body.at(-1)
      if (body.length === 0) detailScroll?.scrollBy({ x: 0, y: step })
      else if (onActions) {
        if (towardRows) setFocus(near)
      } else if (!towardRows && id === near) setFocus(actionIds()[0] ?? id)
      else setFocus(moveSelection(body, id, step))
    } else if (key.name === "return") {
      const item = focusedItem()
      if (owner && item) props.onAction(owner, item)
    }
    return true
  }

  // The keys that move name what they move between; with nothing to choose only esc is left.
  const detailFooter = (): FooterAction[] => {
    const back = DETAIL_FOOTER.filter((item) => item.key === "esc")
    if (actionIds().includes(focusId() ?? "")) return DETAIL_FOOTER
    if (bodyIds().length > 0) return [{ key: "↑↓", action: "select" }, { key: "enter", action: "choose" }, ...back]
    return back
  }

  untrack(() => props.api).bind({
    keys: (key) => (pane() === "list" ? listKeys(key) : detailKeys(key)),
    footer: () => {
      const owner = selectedRow()
      if (pane() === "detail") return (owner && props.detailFooter?.(owner, focusedItem())) ?? detailFooter()
      const row = selectedRow()
      const items = row ? props.footer(row) : searchFooter("close", props.api.strip())
      return query() ? clearsSearch(items) : items
    },
    paste: (line) => {
      if (pane() === "list") search(query() + line)
      else props.onDetailPaste?.(line)
    },
  })

  const List = () => (
    <box width={listWidth() + PAD_X * (narrow() ? 2 : 1)} flexDirection="column">
      <SearchField
        query={query()}
        placeholder={props.searchPlaceholder}
        focused={props.api.focused() && selectedId() === undefined}
        width={narrow() ? listWidth() : listWidth() - GAP}
      />
      <box height={1} />
      <ListView
        sections={props.sections}
        lines={listLines()}
        selected={listSelected()}
        view="list"
        rows={listRows()}
        width={narrow() ? listWidth() : listWidth() - GAP}
        onPick={(id) => {
          props.api.toBody()
          setPane("list")
          setChosen(id)
        }}
        inset
      />
    </box>
  )

  // A span's style only ever adds, so each change of the focus draws new spans.
  const Actions = () => (
    <text wrapMode="none">
      <For each={actions()}>
        {(action, index) => () => {
          const selected = detailFocused() && action.id === focusId()
          return (
            <>
              <span>{index() > 0 ? ACTION_GAP : ""}</span>
              <span
                style={{
                  fg: selected ? onAccent() : theme.text,
                  bg: selected ? theme.accent : undefined,
                  bold: selected,
                }}
              >
                {action.label}
              </span>
            </>
          )
        }}
      </For>
    </text>
  )

  const Rule = (ruleProps: { pad: number }) => (
    <box height={1} paddingLeft={ruleProps.pad}>
      <text fg={theme.frame} wrapMode="none">
        {"─".repeat(detailList())}
      </text>
    </box>
  )

  const pickDetail = (id: string) => {
    props.api.toBody()
    setChosen(shownId())
    setPane("detail")
    setFocus(id)
  }

  // On top, the first detail line (the header) stays above the actions and the rest scrolls under them.
  const topLines = createMemo(() => detailLines().slice(0, 1))
  const restLines = createMemo(() => detailLines().slice(1))

  const Detail = (detailProps: { width: number; pad: number }) => (
    <box width={detailProps.width} flexDirection="column">
      <Show when={shownRow()}>
        <Show
          when={props.actionsOnTop}
          fallback={
            <>
              <Show
                when={bodyIds().length === 0}
                fallback={
                  <ListView
                    sections={detailSections()}
                    lines={detailLines()}
                    selected={bodySelected()}
                    view={shownId() ?? ""}
                    rows={Math.max(0, props.api.rows() - ACTION_ROWS - (note() ? 1 : 0))}
                    width={detailList()}
                    pad={detailProps.pad}
                    onPick={pickDetail}
                    inset
                  />
                }
              >
                <scrollbox
                  ref={(element: ScrollBoxRenderable) => (detailScroll = element)}
                  height={Math.max(0, props.api.rows() - ACTION_ROWS - (note() ? 1 : 0))}
                  flexShrink={0}
                >
                  <ListView
                    sections={detailSections()}
                    lines={detailLines()}
                    selected={undefined}
                    view={shownId() ?? ""}
                    rows={detailLines().length}
                    width={detailList()}
                    pad={detailProps.pad}
                    inset
                  />
                </scrollbox>
              </Show>
              <box height={1} />
              <Rule pad={detailProps.pad} />
              <box height={1} paddingLeft={detailProps.pad}>
                <Actions />
              </box>
              <Show when={note()}>
                {(text) => (
                  <box height={1} paddingLeft={detailProps.pad}>
                    <text fg={theme.panelMuted} wrapMode="none">
                      {text()}
                    </text>
                  </box>
                )}
              </Show>
            </>
          }
        >
          <ListView
            sections={detailSections()}
            lines={topLines()}
            selected={undefined}
            view={`${shownId() ?? ""}-top`}
            rows={1}
            width={detailList()}
            pad={detailProps.pad}
            inset
          />
          <box height={1} paddingLeft={detailProps.pad}>
            <Actions />
          </box>
          <box height={1} />
          <ListView
            sections={detailSections()}
            lines={restLines()}
            selected={bodySelected()}
            view={shownId() ?? ""}
            rows={Math.max(0, props.api.rows() - ACTION_ROWS)}
            width={detailList()}
            pad={detailProps.pad}
            onPick={pickDetail}
            inset
          />
        </Show>
      </Show>
    </box>
  )

  return (
    <Show
      when={!narrow()}
      fallback={
        <Show when={pane() === "detail"} fallback={<List />}>
          <Detail width={props.api.width() + PAD_X * 2} pad={PAD_X} />
        </Show>
      }
    >
      <box flexDirection="row" height={props.api.rows()}>
        <List />
        <box width={1} height={props.api.rows()}>
          <text fg={theme.frame}>{"│\n".repeat(props.api.rows()).trimEnd()}</text>
        </box>
        <Detail width={detailBox()} pad={GAP} />
      </box>
    </Show>
  )
}
