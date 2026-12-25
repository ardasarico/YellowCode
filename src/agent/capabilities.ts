import type { ListName } from "./lists.ts"

// Features only some agents have, each named by what it does.
export const FEATURES = [
  // The user writes to a running subagent (Prompt.to).
  "agentMessages",
  // The agent keeps file backups of its own that rewind can import.
  "fileHistory",
] as const

export type Feature = (typeof FEATURES)[number]

// A missing feature is off, never emulated.
export type Capabilities = {
  // A prompt sent while a turn runs can wait for it to end; else it goes into the turn at the next step.
  queue: boolean
  askNote: boolean
  // Tools and MCP servers YellowCode hands over: only when the session starts, or at any time.
  clientTools: "none" | "start" | "live"
  mcpServers: "none" | "start" | "live"
  // The agent's own configured MCP servers can be left off for a session (StartOptions.ownMcp).
  ownMcpOff: boolean
  // The plugins installed in the agent can be left off for a session (StartOptions.ownPlugins).
  pluginsOff: boolean
  // StartOptions.instructions reach the model.
  instructions: boolean
  // How the agent says a plan is finished: an ask, a plan item, a plan file it wrote, or not at all.
  planSignal: "ask" | "item" | "file" | "none"
  // The conversation can be cut back before a prompt, and the cut taken back until the next send.
  cut: boolean
  fork: boolean
  // The prompts of a copy get ids of their own, so the chat of a copy is read from the copy.
  forkRenames?: boolean
  // An agent that went away can go on with the same session.
  restart: boolean
  subagents: boolean
  // An open session can start or stop asking before every edit and shell command.
  switchesAsks?: boolean
  // Ctrl+B: what runs in the foreground goes on in the background.
  backgroundNow: boolean
  stopTask: boolean
  effort: boolean
  // A switch beyond the effort levels, under the agent's own name for it; null when there is none.
  extraEffort: string | null
  // Thinking can be shown or left out per session.
  thinking: boolean
  rename: boolean
  // A bare /rename goes to the agent, which makes a name itself; for any other YellowCode's titler makes it.
  namesItself?: boolean
  // The agent titles its sessions itself; otherwise YellowCode does.
  titles: "agent" | "none"
  // False: YellowCode's titler does not ask this agent's model, as each answer counts against the limit and can stay in
  // the agent's own list. Absent: it does where the agent answers one at all.
  titler?: false
  // The /context dialog: by category, the total only, or none.
  context: "categories" | "total" | "none"
  usageReport: boolean
  limits: boolean
  // False: a limit of its own lasts too long to wait for, such as a month's.
  limitWait?: boolean
  cost: boolean
  // The lists the agent fills; the UI hides the rest.
  lists: readonly ListName[]
  // `reach`: who else the server actions reach, said under them; null when it is this session alone.
  // `failNotice`: a server that turns failed in the MCP list raises a notice while the sidebar is hidden.
  mcp: { toggle: boolean; reconnect: boolean; login: boolean; reach: string | null; failNotice: boolean }
  skills: { toggle: boolean; reload: boolean }
  features: readonly Feature[]
}
