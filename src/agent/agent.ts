import type { AskReply } from "./ask.ts"
import type { Capabilities } from "./capabilities.ts"
import type { AgentEvent } from "./events.ts"
import type { AgentKindId, AskId, EffortId, ModeId, ModelRef, Outcome, PromptId, TaskId } from "./ids.ts"
import type { ListName, ModelGroup } from "./lists.ts"
import type { SettingChange, SettingRow, SettingValue } from "./settings.ts"
import type { FileBackup, HistoryCursor, HistoryPage, SessionEntry, SessionHit, SessionRef } from "./sessions.ts"

export type PromptImage = { mediaType: "image/png" | "image/jpeg" | "image/gif" | "image/webp"; base64: string }

export type Prompt = {
  id: PromptId
  text: string
  images: PromptImage[]
  // Set when the text runs one of the agent's commands.
  command: { name: string; args: string } | null
  // A message for a running subagent (feature agentMessages).
  to: { task: TaskId; name: string } | null
  // Only matters while a turn runs.
  delivery: "steer" | "queue"
  // The chat shows it waiting, though the agent may know of no turn yet, or not any more; `user.taken` ends that.
  waits?: boolean
  // What the agent said while the conversation was cut; it hears it again ahead of the text.
  kept: string[]
  // The conversation of another agent's session this one replaced; the agent reads it ahead of the text, the chat does
  // not show it.
  context: string | null
  // `!` commands the user ran since the last prompt; the agent reads them after the text, the chat does not show them.
  shells: { command: string; output: string }[]
}

// A tool YellowCode serves to the agent, such as a mod's. `server` groups one mod's tools under one name. A hint
// left out is left to the agent; `annotations` null gives none.
export type ClientTool = {
  server: string
  name: string
  description: string
  inputSchema: Record<string, unknown>
  annotations: { readOnly?: boolean; destructive?: boolean; title?: string } | null
  // Whether a call with this input does nothing before the user answered a question of the tool's own, so that the
  // agent need not ask as well. Absent: it never asks.
  asks?(input: Record<string, unknown>): Promise<boolean>
  // Never rejects: a failure is an error result. `mustAsk`: the agent did not ask because of `asks`, so the call does
  // nothing unasked, whatever changed since.
  run(input: Record<string, unknown>, mustAsk?: boolean): Promise<{ text: string; error: boolean }>
}

// A server YellowCode hands the agent: a mod's, or one of the shared list (src/mcp/). `cwd` and `type` come only with
// shared ones; no `cwd` runs it in the session's folder, no `type` is http.
export type McpLaunch =
  | { name: string; command: string; args: string[]; env: Record<string, string>; cwd?: string }
  | { name: string; url: string; headers: Record<string, string>; type?: "http" | "sse" }

// What a session does with the MCP servers the agent has configured itself.
export type OwnMcp = {
  // False: they stay off, where caps.ownMcpOff says the agent can do that.
  on: boolean
  // Every name in every .mcp.json from the folder up to /. An agent that reads those files by itself leaves these off:
  // YellowCode hands over the project's ones the user trusts, in mcpServers.
  project: string[]
  // Set when those names cannot all be given: such an agent leaves all its own servers off, and the user is told this.
  unsure?: string
}

// A tool call an agent's service gave this YellowCode for a session another one runs: opencode serves every
// YellowCode of a folder from one service and gives each call to the one that connected last.
export type RelayedCall = { server: string; caller: string; params: unknown }
// The call's MCP answer.
export type RelayedReply = { result: unknown } | { error: { code: number; message: string } }

// `model`: the model that answers, in place of the small one titles run on. `timeoutMs`: longer than a title gets.
// `from`: the answer comes from a copy of that session (a side question), which the agent does not keep. `copy`: what the
// session holds as text, for an agent that cannot copy one.
export type OneShotOptions = {
  model?: ModelRef | null
  timeoutMs?: number
  from?: SessionRef
  copy?(): { textFor(images: number): string; images: PromptImage[] }
  // Told why no answer came, in the agent's own words.
  failed?(reason: string): void
}

export type StartOptions = {
  cwd: string
  // `fork` opens a copy ("Open a copy here"); `at` starts the copy before that prompt.
  resume: { ref: SessionRef; fork: boolean; at: PromptId | null } | null
  mode: ModeId | null
  // The user's saved mode; a session that starts in another mode can still switch to it.
  defaultMode: ModeId | null
  model: ModelRef | null
  effort: EffortId | null
  extraEffort: boolean
  thinking: boolean
  // Added to the agent's own instructions (caps.instructions).
  instructions: string[]
  // Skills folders in Claude Code's plugin layout (src/skills/skills.ts), on top of the agent's own skills.
  skills: string[]
  clientTools: ClientTool[]
  // The mods' servers (caps.mcpServers "start") and the shared ones (any cap but "none").
  mcpServers: McpLaunch[]
  // Absent: the agent's own servers run as it has them configured.
  ownMcp?: OwnMcp
  // False: the plugins installed in the agent stay off, where caps.pluginsOff says it can do that. Absent: they load.
  ownPlugins?: boolean
  // False: the agent's own memory stays off, read and written, where it has one. Absent: as the user has it.
  ownMemory?: boolean
  // A server of mcpServers the agent cannot run, and why; it is left out, and a same-named one of the agent's own is
  // switched off with it.
  mcpHeld?(name: string, problem: string): void
  // One of the agent's own servers is left off while the folder has no yes, as it cannot be started outside of it.
  mcpOff?(name: string): void
  // A server of mcpServers took the place of the agent's own of its name. `different`: the own one runs another program
  // or url; null when the agent does not say what it ran.
  mcpReplaced?(name: string, different: boolean | null): void
  // The agent keeps nothing of the session once it is closed, and its own lists never show it.
  ephemeral: boolean
  // Without the user's plugins, hooks and MCP servers, as far as the agent has a switch for it.
  plain: boolean
  // Asks before every edit and shell command, whatever the mode allows. Only a launcher with `asking` gets it.
  asks?: boolean
  // For a subagent that may change nothing: what the agent would let through on its own in plan mode is asked about.
  readOnly?: boolean
  // Passes a call whose caller is not this session's on to the YellowCode that runs it; null when none does.
  relay?(call: RelayedCall, signal: AbortSignal): Promise<RelayedReply | null>
  // Asks the user about the folder while it has no answer, for an agent that cannot take a message without one; resolves
  // once the question closed. Absent: nobody is there to ask.
  askFolder?(): Promise<void>
  // Sends `text` as the user's next message, such as answers to an ask whose call the agent already gave up on.
  // `ask`: the one it answers.
  followUp?(text: string, ask?: AskId): void
}

// The app's saved settings of the moment, for a session that goes on in a new agent process. `mode` null: it goes on
// in the mode it was in. Without `mcpServers` it keeps the servers and `ownMcp` it had.
export type RestartOptions = Pick<StartOptions, "mode" | "defaultMode" | "thinking"> &
  Partial<Pick<StartOptions, "mcpServers" | "ownMcp">>

export type Detection =
  | { installed: false }
  // `blocked` names a protocol YellowCode cannot speak, such as "needs opencode 2". `warning` tells of a version
  // older than any tried, which opens all the same.
  | { installed: true; version: string; blocked: string | null; signedIn: boolean | null; warning?: string }

// A start refused because nobody is signed in to the agent; `command` signs in, and `there` says what to do in it.
export class SignInNeeded extends Error {
  constructor(
    message: string,
    readonly command: string,
    readonly there = "",
  ) {
    super(message)
  }
}

export type ContextReport = {
  model: string
  used: number
  window: number
  // Empty when caps.context is "total". `holds`: the category opens to `files` or `tools`.
  categories: {
    id: string
    name: string
    tokens: number
    kind: "used" | "free" | "other"
    holds: "files" | "tools" | null
  }[]
  files: { path: string; tokens: number }[]
  // `name` is the tool's own, without its server's. `loaded` is false for one that waits outside the window.
  tools: { name: string; server: string; tokens: number; loaded: boolean }[]
}

export type UsageReport = {
  costUsd: number | null
  apiMs: number | null
  wallMs: number | null
  linesAdded: number | null
  linesRemoved: number | null
  models: { model: string; input: number; output: number; cacheRead: number; cacheWrite: number }[]
  account: AccountLimits
}

// A usage window of `minutes` that starts with the first use: `resetsAt` is null until then. `model`: the family it is
// for, null for all.
export type AccountWindow = { minutes: number; model: string | null; utilization: number; resetsAt: number | null }
// What the signed-in account has: no windows for one without limits, such as an API key.
export type AccountLimits = { plan: string | null; windows: AccountWindow[] }

// `skipped`: why the agent's sessions were not looked through.
export type Found = { hit(hit: SessionHit): void; done(ref: SessionRef): void; skipped?(why: string): void }

export type Remove = {
  // What is lost, said before the user agrees.
  loses: string
  // Why this one cannot be deleted now, asked before the user agrees; null when it can.
  refusal?(ref: SessionRef): Promise<string | null>
  run(ref: SessionRef): Promise<Outcome>
  // Which of the prompts are in another saved session too: a copy keeps the prompt ids of its original, and rewind
  // backups are filed under those. Absent: none are.
  shared?(ref: SessionRef, prompts: ReadonlySet<PromptId>): Promise<ReadonlySet<PromptId>>
}

// One installed agent. Session-level entry points live here, not on a running agent.
export type AgentKind = {
  id: AgentKindId
  name: string
  // What the chat calls it in short texts ("tell Claude instead"); `name` when not given.
  shortName?: string
  // What its sessions can do; a saved session is shown with these.
  caps: Capabilities
  detect(): Promise<Detection>
  start(options: StartOptions): Promise<Agent>
  // Every session of this agent for the folder, newest first. `start: false`: a service that would go on running after
  // YellowCode is not started for them, and without it there are none.
  sessions(cwd: string, options?: { start: boolean }): Promise<SessionEntry[]>
  // An earlier session's events, the latest page first; null starts from the end. Refs here and in `heldElsewhere`
  // and `fileHistory` come from `sessions()`.
  history(ref: SessionRef, cursor: HistoryCursor | null): Promise<HistoryPage>
  // Another program has the session open. Absent: the agent cannot tell before it opens one.
  heldElsewhere?(ref: SessionRef): Promise<boolean>
  // Deletes a saved session the way the agent does it itself; absent where it has no way.
  remove?: Remove
  // Looks for `query` in what the user and the agent said in `sessions`, in their order, and calls `found` with the first
  // match of each. `done` is called after each session. Ends early once `signal` aborts.
  search?(query: string, sessions: SessionRef[], signal: AbortSignal, found: Found): Promise<void>
  // One answer from the agent's model, outside the session, with no tools; null when none came.
  oneShot?(prompt: string, cwd: string, options?: OneShotOptions): Promise<string | null>
  // At quit: ends the answers still on their way, for an agent that has to clear up after them.
  stopOneShots?(): Promise<void>
  // The models list from a short-lived process that keeps no session, for the catalog. `early` gets it before the
  // context windows are known, where those take long.
  listModels?(cwd: string, early?: (groups: ModelGroup[]) => void): Promise<ModelGroup[]>
  // The account's limits now, from a short-lived process that keeps no session and asks no model.
  limits?(cwd: string): Promise<AccountLimits>
  // The agent's own file backups of a session (feature fileHistory), for the prompts `wanted` says yes to.
  fileHistory?(ref: SessionRef, wanted: (prompt: PromptId) => boolean): Promise<FileBackup[]>
  // For an agent whose settings writes go out as messages: the change a message's text makes, or null for any other
  // message.
  settingChange?(text: string): SettingChange | null
  // For the same agents: the message that writes a setting, which YellowCode sends as the user's own in place of
  // `settings.write`; null for a setting the agent does not have.
  settingMessage?(id: string, value: SettingValue): string | null
}

// A running session. Each intent the agent takes shows up as events too, so the store learns of it one way.
export type Agent = {
  readonly kind: AgentKindId
  // Known once `start` resolves, before the agent reports it.
  readonly session: SessionRef
  readonly version: string
  readonly caps: Capabilities
  // Already ordered; ends when the agent is closed.
  readonly events: AsyncIterable<AgentEvent>
  // A pending cut goes first. Not ok: the prompt did not go out, and the user's text goes back to the input.
  send(prompt: Prompt): Promise<Outcome>
  interrupt(): Promise<Outcome>
  // Takes back a prompt still waiting behind the turn; false once the agent has taken it in.
  withdraw?(prompt: PromptId): Promise<boolean>
  answer(ask: AskId, reply: AskReply): Promise<void>
  // After `ended`: the same session goes on in a new agent process, with the settings it had and the saved ones in
  // `options`.
  restart(options: RestartOptions): Promise<Outcome>
  close(): Promise<void>
  // `asks`: from now on the session also asks before every edit and shell command, or stops asking. Only an agent with
  // caps.switchesAsks takes it. `under`: what `modeBeneath` gave, for a mode that keeps one under it.
  setMode(mode: ModeId, asks?: boolean, under?: ModeId): Promise<Outcome>
  // What stays in force under a mode that keeps it, as Codex's Plan keeps the access; leaving that mode goes back to it.
  modeBeneath?(): ModeId
  setModel(model: ModelRef): Promise<Outcome>
  setEffort(effort: EffortId | null): Promise<Outcome>
  setExtraEffort(on: boolean): Promise<Outcome>
  setThinking(shown: boolean): Promise<Outcome>
  rename(title: string): Promise<Outcome>
  // The conversation goes back to before the prompt with the next send; `undoCut` takes it back until then.
  cut(before: PromptId): Promise<Outcome>
  undoCut(): Promise<Outcome>
  // Asks for a list again; it comes back as a `lists` event.
  refresh(list: ListName): void
  tasks: {
    stop(id: TaskId): Promise<Outcome>
    background(): Promise<Outcome>
  }
  mcp: {
    toggle(name: string, on: boolean): Promise<Outcome>
    reconnect(name: string): Promise<Outcome>
    login(name: string): Promise<Outcome>
  }
  skills: { toggle(id: string, on: boolean): Promise<Outcome>; reload(): Promise<Outcome> }
  permissions: { remove(id: string): Promise<Outcome> }
  settings: { rows(): Promise<SettingRow[]>; write(id: string, value: SettingValue): Promise<Outcome> }
  context(): Promise<ContextReport>
  usage(): Promise<UsageReport>
  files(query: string): Promise<string[]>
  // For caps.clientTools and caps.mcpServers "live".
  setClientTools(tools: ClientTool[]): Promise<Outcome>
  setMcpServers(servers: McpLaunch[]): Promise<Outcome>
  // Runs a call another YellowCode passed on (StartOptions.relay) when its caller is this session or one of its
  // subagents, and calls `claim` before it does; null when the caller is not ours.
  take?(call: RelayedCall, signal: AbortSignal, claim: () => void): Promise<RelayedReply | null>
  // Only on a replay.
  replayStatus?(): "playing" | "waiting" | "finished"
}
