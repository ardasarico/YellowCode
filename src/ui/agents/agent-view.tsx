import type { ScrollBoxRenderable } from "@opentui/core"
import { useKeyboard } from "@opentui/solid"
import { createEffect, createMemo, createSignal, Index, Match, onCleanup, Show, Switch } from "solid-js"
import type { Agent } from "../../agent/agent.ts"
import type { Session } from "../../session/types.ts"
import { theme } from "../../theme/theme.ts"
import { SAVED_NOTICE } from "../format.ts"
import { cut } from "../../text.ts"
import { jumpStep } from "../dialog/list.ts"
import { covered } from "../images.ts"
import { AgentPage, type PageProps } from "./agent-page.tsx"
import { ChildPage } from "./child-page.tsx"
import { ShellPage } from "./shell-page.tsx"
import {
  agentTree,
  type ChildActions,
  childCloses,
  childIdOf,
  childTakes,
  type ChildView,
  liveAgentCount,
  messageable,
  shellNodes,
  taskIdOf,
  type TreeNode,
} from "./tree.ts"
import { TreeRows } from "./tree-rows.tsx"
import { WorkflowAgentPage, WorkflowPage } from "./workflow-page.tsx"

const NOTICE_MS = 4000
const FOOTER = [
  { key: "↑↓", word: "select" },
  { key: "pgup/pgdn", word: "scroll" },
]
const CHAT_KEY = { key: "esc", word: "chat" }
const QUESTION_KEY = { key: "esc", word: "question" }
const STOP_KEY = { key: "x", word: "stop" }
const CONFIRM_KEY = { key: "x", word: "confirm" }
const MESSAGE_KEY = { key: "m", word: "message" }
const CLOSE_KEY = { key: "c", word: "close" }

const treeWidth = (width: number) => (width < 60 ? 0 : Math.max(30, Math.min(40, Math.floor(width * 0.26))))

const stoppable = (node: TreeNode) =>
  (node.state === "running" && node.kind !== "phase") || (node.kind === "child" && node.state === "queued")

// A section above its rows: a blank row, the title, the rule and another blank row.
const SECTION_HEAD = 4

const runningCount = (nodes: TreeNode[]) =>
  nodes.filter((node) => node.selectable && node.state === "running" && node.kind !== "phase").length

function SectionTitle(props: { title: string; running: number; width: number }) {
  return (
    <>
      <box flexDirection="row" justifyContent="space-between" paddingX={2} height={1} flexShrink={0}>
        <text wrapMode="none">
          <span style={{ fg: theme.text, bold: true }}>{props.title}</span>
        </text>
        <text wrapMode="none" fg={theme.faint}>
          {props.running > 0 ? `${props.running} running` : ""}
        </text>
      </box>
      <box paddingX={2} height={1} flexShrink={0}>
        <text fg={theme.frame} wrapMode="none">
          {"─".repeat(Math.max(0, props.width - 4))}
        </text>
      </box>
    </>
  )
}

type Section = { title: string; nodes: TreeNode[] }

function Tree(props: { sections: Section[]; selected: string | null; width: number; onPick: (id: string) => void }) {
  let scroll: ScrollBoxRenderable | undefined
  // The first section's head stays above the rows that scroll.
  const first = () => props.sections[0]
  const line = () => {
    let above = 0
    for (const { nodes } of props.sections) {
      const at = nodes.findIndex((node) => node.id === props.selected)
      if (at !== -1) return above + at
      above += nodes.length + SECTION_HEAD
    }
    return -1
  }
  // The first run comes before any layout, when nothing can scroll yet, so a layout runs it again.
  const [layout, setLayout] = createSignal(0)
  createEffect(() => {
    layout()
    const index = line()
    if (!scroll || index === -1) return
    if (index < scroll.scrollTop) scroll.scrollTo(index)
    else if (index >= scroll.scrollTop + scroll.viewport.height) scroll.scrollTo(index - scroll.viewport.height + 1)
  })
  return (
    <box
      flexDirection="column"
      width={props.width}
      flexShrink={0}
      paddingY={1}
      backgroundColor={theme.band ?? theme.canvas}
    >
      <SectionTitle
        title={first()?.title ?? "Agents"}
        running={runningCount(first()?.nodes ?? [])}
        width={props.width}
      />
      <scrollbox
        ref={(element) => {
          scroll = element
          element.content.onSizeChange = () => setLayout((count) => count + 1)
        }}
        flexGrow={1}
        marginTop={1}
        verticalScrollbarOptions={{ visible: false }}
      >
        <Index each={props.sections}>
          {(section, index) => (
            <>
              <Show when={index > 0}>
                <box flexDirection="column" flexShrink={0} paddingY={1}>
                  <SectionTitle title={section().title} running={runningCount(section().nodes)} width={props.width} />
                </box>
              </Show>
              <TreeRows nodes={section().nodes} selected={props.selected} width={props.width} onPick={props.onPick} />
            </>
          )}
        </Index>
      </scrollbox>
    </box>
  )
}

function Footer(props: {
  notice: string | null
  width: number
  asked: boolean
  message: boolean
  stop: boolean
  close: boolean
  armed: string | null
}) {
  return (
    <box flexDirection="column" flexShrink={0}>
      <Show when={props.armed}>
        {(text) => (
          <text wrapMode="none" fg={theme.warning}>
            {cut(text(), props.width)}
          </text>
        )}
      </Show>
      <text fg={theme.frame} wrapMode="none">
        {"─".repeat(Math.max(0, props.width))}
      </text>
      <Show
        when={props.notice}
        fallback={
          <text wrapMode="none">
            <Index
              each={[
                ...FOOTER,
                ...(props.stop ? [props.armed ? CONFIRM_KEY : STOP_KEY] : []),
                ...(props.message ? [MESSAGE_KEY] : []),
                ...(props.close ? [CLOSE_KEY] : []),
                props.asked ? QUESTION_KEY : CHAT_KEY,
              ]}
            >
              {(entry, index) => (
                <>
                  <span style={{ fg: theme.faint }}>{index === 0 ? "" : " · "}</span>
                  <span style={{ fg: theme.text }}>{entry().key}</span>
                  <span style={{ fg: theme.muted }}>{` ${entry().word}`}</span>
                </>
              )}
            </Index>
          </text>
        }
      >
        {(text) => (
          <text wrapMode="none" fg={theme.warning}>
            {cut(text(), props.width)}
          </text>
        )}
      </Show>
    </box>
  )
}

function sameNode(a: TreeNode, b: TreeNode): boolean {
  const left: Record<string, unknown> = a
  const right: Record<string, unknown> = b
  return Object.keys(left).every((key) =>
    key === "progress"
      ? a.progress?.done === b.progress?.done &&
        a.progress?.failed === b.progress?.failed &&
        a.progress?.total === b.progress?.total &&
        a.progress?.tokens === b.progress?.tokens
      : left[key] === right[key],
  )
}

// A node keeps its object while nothing in it changed, so its row and page see no change.
function keepUnchanged(): (nodes: TreeNode[]) => TreeNode[] {
  let previous = new Map<string, TreeNode>()
  return (built) => {
    const nodes = built.map((node) => {
      const old = previous.get(node.id)
      return old && sameNode(old, node) ? old : node
    })
    previous = new Map(nodes.map((node) => [node.id, node]))
    return nodes
  }
}

function Page(props: PageProps & { rows: TreeNode[]; child: ChildView | undefined }) {
  return (
    <Switch>
      <Match when={props.node.kind === "agent"}>
        <AgentPage {...props} />
      </Match>
      <Match when={props.node.kind === "workflow"}>
        <WorkflowPage {...props} />
      </Match>
      <Match when={props.node.kind === "workflow-agent"}>
        <WorkflowAgentPage {...props} />
      </Match>
      <Match when={props.node.kind === "shell"}>
        <ShellPage {...props} />
      </Match>
      <Match when={props.child}>{(child) => <ChildPage {...props} child={child()} />}</Match>
    </Switch>
  )
}

export function AgentView(props: {
  session: Session
  selected: string
  onSelect: (id: string) => void
  onClose: () => void
  // A question waits in the chat behind it.
  asked?: boolean
  // Without it nothing can be stopped.
  tasks?: Pick<Agent["tasks"], "stop">
  // False when the agent cannot stop a task at all; x is not offered then.
  canStop: boolean
  // Starts a message to the agent and closes the view; returns why it cannot, if so. None when the agent takes no
  // messages.
  onMessage?: (id: string) => string | null
  // The subagents YellowCode runs for the session, listed after the session's own agents.
  children: TreeNode[]
  childActions?: ChildActions
  messageChild?: (id: string) => string | null
  width: number
  height: number
}) {
  let scroll: ScrollBoxRenderable | undefined
  const keptAgents = keepUnchanged()
  const keptShells = keepUnchanged()
  const agents = createMemo(() => keptAgents([...agentTree(props.session), ...props.children]))
  const shells = createMemo(() => keptShells(shellNodes(props.session)))
  const nodes = createMemo(() => [...agents(), ...shells()])
  // The provider's own agents and YellowCode's subagents, which can go by the same names, stand apart.
  const sections = createMemo((): Section[] =>
    [
      { title: "Agents", nodes: agents().filter((node) => node.kind !== "child") },
      { title: "Subagents", nodes: agents().filter((node) => node.kind === "child") },
      { title: "Shells", nodes: shells() },
    ].filter((section) => section.nodes.length > 0),
  )
  const byId = createMemo(() => new Map(nodes().map((node) => [node.id, node])))
  const node = () => byId().get(props.selected) ?? nodes().find((entry) => entry.selectable)
  const shownId = createMemo(() => node()?.id ?? null)
  const childOf = (target: TreeNode) => {
    const id = childIdOf(target)
    return id === null ? undefined : props.childActions?.list().find((child) => child.id === id)
  }
  const tree = () => treeWidth(props.width)
  const pageWidth = () => props.width - tree() - 4

  const startedBy = (target: TreeNode) => {
    let parent = target.parentId ? byId().get(target.parentId) : undefined
    while (parent?.kind === "phase") parent = parent.parentId ? byId().get(parent.parentId) : undefined
    return parent?.name ?? "main"
  }
  const descendants = (target: TreeNode) => {
    const list = nodes()
    const start = list.indexOf(target) + 1
    const end = list.findIndex((entry, index) => index >= start && entry.depth <= target.depth)
    return list.slice(start, end === -1 ? undefined : end)
  }

  const [notice, setNotice] = createSignal<string | null>(null)
  let timer: ReturnType<typeof setTimeout> | undefined
  let disposed = false
  onCleanup(() => {
    disposed = true
    clearTimeout(timer)
  })
  const showNotice = (text: string) => {
    if (disposed) return
    clearTimeout(timer)
    setNotice(text)
    timer = setTimeout(() => setNotice(null), NOTICE_MS)
  }
  // The row changes when the agent reports the task stopped, so only a failed request shows anything.
  const stop = (target: TreeNode, taskId: string) => {
    if (!props.tasks) return showNotice(SAVED_NOTICE)
    void props.tasks.stop(taskId).then((outcome) => {
      if (!outcome.ok) showNotice(`Can't stop ${target.name}: ${outcome.problem}`)
    })
  }

  // Stopping a workflow takes a second x; the id of the workflow waiting for it.
  const [armed, setArmed] = createSignal<string | null>(null)
  createEffect(() => {
    const id = armed()
    if (id !== null && (shownId() !== id || byId().get(id)?.state !== "running")) setArmed(null)
  })
  const armedCount = () => {
    const current = node()
    return current && armed() === current.id ? liveAgentCount(props.session, current) : 0
  }

  const move = (step: 1 | -1) => {
    const selectable = nodes().filter((entry) => entry.selectable)
    const current = selectable.findIndex((entry) => entry.id === shownId())
    const next = selectable[Math.min(selectable.length - 1, Math.max(0, current + step))]
    if (next && next.id !== shownId()) props.onSelect(next.id)
  }

  useKeyboard((key) => {
    // A dialog over the view, such as a mod's, takes the keys.
    if (covered()) return
    const jump = jumpStep(key, (scroll?.viewport.height ?? 0) - 2)
    if (jump === null && (key.ctrl || key.meta)) return
    if (jump !== null) scroll?.scrollBy({ x: 0, y: jump })
    else if (key.name === "up") move(-1)
    else if (key.name === "down") move(1)
    else if (key.name === "escape") {
      if (armed() === null) props.onClose()
      else setArmed(null)
    } else if (key.name === "m") {
      const current = node()
      const why =
        current?.kind === "agent"
          ? props.onMessage?.(current.id)
          : current?.kind === "child"
            ? props.messageChild?.(current.id)
            : null
      if (why) showNotice(why)
    } else if (key.name === "c") {
      const current = node()
      const id = current ? childIdOf(current) : null
      if (current && id !== null && !stoppable(current)) void props.childActions?.close(id)
    } else if (key.name === "x" && node()?.kind === "child") {
      const current = node()
      const id = current ? childIdOf(current) : null
      if (current && id !== null && stoppable(current))
        void props.childActions?.stop(id).then((outcome) => {
          if (!outcome.ok) showNotice(`Can't stop ${current.name}: ${outcome.problem}`)
        })
    } else if (key.name === "x" && props.canStop) {
      const current = node()
      const taskId = current && stoppable(current) ? taskIdOf(props.session, current) : null
      if (current && taskId) {
        if (current.kind !== "workflow" || armed() === current.id) {
          setArmed(null)
          stop(current, taskId)
        } else setArmed(current.id)
      }
    } else return
    key.preventDefault()
    key.stopPropagation()
  })

  return (
    <box flexDirection="row" width={props.width} height={props.height}>
      <Show when={tree() > 0}>
        <Tree sections={sections()} selected={shownId()} width={tree()} onPick={props.onSelect} />
      </Show>
      <box flexDirection="column" flexGrow={1} paddingX={2} paddingY={1}>
        <Show when={shownId()} keyed>
          {(id) => {
            // Each node gets a fresh page that opens at the top; the old page's scrollbox goes with it.
            scroll = undefined
            return (
              <Show when={byId().get(id)}>
                {(shown) => (
                  <Page
                    session={props.session}
                    node={shown()}
                    startedBy={startedBy(shown())}
                    rows={shown().kind === "workflow" ? descendants(shown()) : []}
                    child={childOf(shown())}
                    width={pageWidth()}
                    scrollRef={(element) => (scroll = element)}
                  />
                )}
              </Show>
            )
          }}
        </Show>
        <Footer
          notice={notice()}
          asked={props.asked === true}
          armed={armed() === null ? null : `x again stops all ${armedCount()} agents · esc keeps them`}
          width={pageWidth()}
          stop={(() => {
            const current = node()
            if (current?.kind === "child") return props.childActions !== undefined && stoppable(current)
            return (
              props.canStop && current !== undefined && stoppable(current) && taskIdOf(props.session, current) !== null
            )
          })()}
          message={(() => {
            if (props.asked) return false
            const current = node()
            if (current?.kind === "child") return props.messageChild !== undefined && childTakes(current)
            return props.onMessage !== undefined && current !== undefined && messageable(props.session, current)
          })()}
          close={(() => {
            const current = node()
            return current?.kind === "child" && props.childActions !== undefined && childCloses(current)
          })()}
        />
      </box>
    </box>
  )
}
