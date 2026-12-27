import type { Accessor, Setter } from "solid-js"
import type { Agent, AgentKind, Prompt, StartOptions } from "../agent/agent.ts"
import type { ModeId } from "../agent/ids.ts"
import type { SessionKind } from "../agent/registry.ts"
import type { HistoryCursor, SessionEntry, SessionRef } from "../agent/sessions.ts"
import type { ClaudeHooks } from "../agents/claude/agent.ts"
import type { InputProvider } from "../input/provider.ts"
import type { SharedMcp } from "../mcp/handover.ts"
import { buildHandoff, COPIED } from "../session/handoff.ts"
import type { SessionStore } from "../session/session.ts"
import type { Session } from "../session/types.ts"
import type { Subagents } from "../subagents/tool.ts"

// `carried`: the agent was given what moved here from another provider again.
export type Back = { ok: true; carried?: boolean } | { ok: false; problem: string | null }

// How the app runs one kind of agent.
export type Runner = {
  kind: SessionKind &
    Pick<AgentKind, "detect" | "heldElsewhere" | "oneShot" | "stopOneShots" | "fileHistory" | "listModels" | "limits">
  provider: InputProvider
  // The store follows the agent's events. Claude's agent feeds the store itself, and brings the hooks the app
  // needs of it; an agent of another kind brings none. `goBack` takes the cut before a message after a rewind
  // goes out, so the chat shows it only once the conversation went back; an agent without one takes the cut with the
  // send. Not ok: the message does not go out; `problem` null when there is nothing to tell.
  start(
    options: StartOptions,
    store: SessionStore,
  ): Promise<{ agent: Agent; hooks: Partial<ClaudeHooks>; goBack?: () => Promise<Back> }>
  // Why the agent takes no message in a folder the user said no to; null where it does. Absent: it always does.
  refusal?: () => string | null
  // The prompt in the chat at Enter, before it goes out; the store's own showEarly for an agent without one.
  show?: (store: SessionStore, prompt: Prompt) => void
  // The agent puts the `!` commands of Prompt.shells into the message itself; for one that does not, they go ahead of
  // the text with the context.
  takesShells: boolean
  // The agent finds a command in a message's text itself; one that does not needs its list told first.
  takesCommands: boolean
  // The agent starts over on a typed /clear itself; otherwise YellowCode starts a new session of it.
  clears: boolean
}

// A running agent and the store its events go to.
export type Live = {
  runner: Runner
  agent: Agent
  store: SessionStore
  hooks: Partial<ClaudeHooks>
  goBack?: () => Promise<Back>
  // The saved mode it started with, or the one picked since in this window; another window's is not for it.
  startMode: ModeId | null
  // The subagents its model started; a claude that clears itself gets new ones.
  subagents: Subagents
  // The shared MCP servers it was given.
  mcp: SharedMcp
}

// A saved session on the screen, and the cursor of the part before what is read of it.
export type View = {
  entry: SessionEntry
  session: SessionStore
  earlier: Accessor<HistoryCursor | null>
  setEarlier: Setter<HistoryCursor | null>
}

// The agent of the moment, compared by identity: Claude's changes with each claude its agent starts.
export const runOf = (running: Live) => running.hooks.run ?? running.agent

// What a chat is cut to for a model whose context window nobody told. Few have a smaller one.
export const CAREFUL_WINDOW = 128_000

// For an agent that told no context window yet.
const COPY_WINDOW = 200_000

// The kind's answers outside of the session. One about the session takes its conversation along as text, for an agent
// that cannot copy a session.
export function oneShotOf({ runner, store }: Live): AgentKind["oneShot"] {
  const { oneShot } = runner.kind
  if (!oneShot) return undefined
  return (prompt, cwd, options = {}) => {
    const copy = () => buildHandoff(store.state, store.state.usage.context.window ?? COPY_WINDOW, cwd, COPIED)
    return oneShot(prompt, cwd, options.from ? { ...options, copy } : options)
  }
}

// Whether the user sent the session something; what waits for the next one is not its own.
export const hasMessage = (state: Session): boolean =>
  state.items.some((id) => {
    const item = state.byId[id]
    return item?.kind === "user" && !item.held
  })

// Sessions of different agents may share an id.
export const sameSession = (a: SessionRef, b: SessionRef) => a.agent === b.agent && a.id === b.id
