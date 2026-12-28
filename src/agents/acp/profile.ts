// What makes one ACP agent differ from another: how it starts, what it trusts, what its own additions to ACP mean. The
// rest of this folder knows no agent by name.
import type { AgentKindId, ModeId } from "../../agent/ids.ts"
import type { AccountLimits, McpLaunch, Prompt } from "../../agent/agent.ts"
import type { Lasts } from "../../agent/ask.ts"
import type { AgentEvent } from "../../agent/events.ts"
import type { ModeRow } from "../../agent/lists.ts"
import type { FolderGate } from "../../trust/agents.ts"
import type { Call, Facts, Named } from "./tools.ts"
import type { SaidEdit } from "./edits.ts"
import type { Point } from "./kept.ts"
import type { Question, TurnedDown } from "./questions.ts"
import type { PermissionRequest, PromptEnd, SessionUpdate } from "./wire.ts"

// What a session is to start with, for the profile to say it the agent's way. `servers`: to be handed over; what is
// `false` of the agent's own stays off, where the agent has a switch for it.
export type Wanted = {
  instructions: string
  skills: readonly string[]
  servers: readonly McpLaunch[]
  ownServers: boolean
  ownPlugins: boolean
  ownMemory: boolean
  // For an agent that takes it only there, see `modeAtStart`; null for the one it asks in.
  mode: ModeId | null
}

// For a process of ours that runs no session of the user's.
export const BARE: Wanted = {
  instructions: "",
  skills: [],
  servers: [],
  ownServers: false,
  ownPlugins: false,
  ownMemory: true,
  mode: null,
}

// How one process starts. `env`: over YellowCode's own; undefined leaves a variable out.
export type Launch = {
  args: string[]
  env: Record<string, string | undefined>
  // The servers of `Wanted` as each session of the process gets them; those the agent starts itself are left out.
  servers: McpLaunch[]
  // The names of the agent's own servers that one of these stands in for, and whether the two differ.
  replaced?: { name: string; different: boolean | null }[]
  // Those of `Wanted` the agent cannot take, and why, in the user's words.
  held?: { name: string; problem: string }[]
  // The agent's own servers that stay off while the folder has no yes.
  off?: string[]
  // The user is told this once the session is open.
  notice?: string
  // The permission mode that holds in place of asking, where the agent's own settings set another.
  mode?: Pick<ModeRow, "id" | "label" | "description" | "kind" | "refuses">
  // Something of ours that the agent takes in only where it makes a session, and keeps for it: a folder.
  binds?: string
  // Runs once the process is gone.
  done?(): void
}

// What a lasting yes covers. `key`: YellowCode keeps the yes itself, for this session, as the agent asks again.
export type Always = { lasts: Lasts; subject: string; key?: string }

type Untimed = AgentEvent extends infer E ? (E extends AgentEvent ? Omit<E, "at"> : never) : never

// What an agent tells in messages of its own, beside ACP's updates.
export type Told =
  // It began, or ended, a turn that no prompt of ours asked for.
  | { type: "turn.started" }
  | { type: "turn.ended"; end: PromptEnd }
  // `agent`: its id for the subagent. Without `call` it is the one started for the same task, or a `subagent.named`
  // follows.
  | {
      type: "subagent.started"
      agent: string
      call?: string
      task?: string | null
      kind: string | null
      model: string | null
      background?: boolean
    }
  | { type: "subagent.named"; agent: string; call: string }
  | { type: "subagent.ended"; agent: string; state: "completed" | "failed" | "stopped"; said: string }
  // One answer of the model is whole; the next is another text.
  | { type: "reply.ended" }
  // A command that goes on in the background, and its end.
  | { type: "shell.started"; shell: string; call: string; command: string }
  | {
      type: "shell.ended"
      shell: string
      exitCode: number | null
      output: string
      outputFile: string | null
      // Somebody stopped it.
      killed: boolean
    }
  // A call is of a server's tool, which its own update may not name.
  | { type: "call.named"; call: string; mcp: { server: string; tool: string } }
  | { type: "event"; event: Untimed }

// Reads something from the agent; null when it does not answer it.
export type Ask = (method: string, params: Record<string, unknown>) => Promise<unknown>

type Mode = NonNullable<Launch["mode"]>

// Going back in a session and copying one, for an agent that does it itself.
export type Branches = {
  // Its points to go back to, oldest first; null when it does not tell.
  points(ask: Ask, session: string): Promise<Point[] | null>
  // Goes back to before the point.
  cut(ask: Ask, session: string, index: number): Promise<boolean>
  // Whether opening a session was refused as another process has it open.
  held(error: unknown): boolean
  remove(ask: Ask, session: string): Promise<boolean>
  // The id of a copy of the whole session, which was made in `from` and goes on in `to`.
  copy(ask: Ask, session: string, from: string, to: string): Promise<string | null>
}

export type Profile = {
  id: AgentKindId
  name: string
  shortName: string
  binary: string
  // The oldest version YellowCode runs, and the version in what `<binary> --version` prints.
  minimum: string
  version(printed: string): string | null
  // Signs in, in a terminal.
  signIn: string
  // The model every account has, listed while nobody is signed in, so that picking it says how to sign in. Absent: the
  // agent lists one itself.
  anyAccount?: { id: string; name: string }
  // Read anew for each process, as the user's answer about the folder may have changed.
  launch(cwd: string, wanted: Wanted): Launch
  // The start of a process for one answer outside of the session: no tool runs in it, whatever the user's settings or
  // an earlier yes let through. `mode`: the session has to be in it before it is asked. `hooks`: whether a message in the
  // folder would run hooks nobody said yes to. Absent: the agent has no way to be started like that.
  oneShot?: { launch(cwd: string): Launch; mode?: string; hooks?(cwd: string): boolean }
  capabilities: Record<string, unknown>
  // Goes with a session, for an agent that takes our instructions there. `made`: a new one, and not a saved one.
  sessionMeta?(cwd: string, wanted: Wanted, made: boolean): Record<string, unknown> | undefined
  // The mode that holds in a session made without what this start binds; undefined while it asks there too.
  unbound?(cwd: string): { mode: Mode; notice: string } | undefined
  // It tells nothing of the account's limits.
  noLimits?: true
  // Its limits start over soon enough to wait for one.
  limitsReset: boolean
  // Its own MCP servers and its plugins can stay off for a session.
  switches: boolean
  // What a session can start in, before one says it: its modes, by the names of options.ts.
  modes: readonly string[]
  // The names of options.ts for the agent's own ids of its modes, where one of them means something else there.
  modeNames?: Readonly<Record<string, ModeId>>
  // A mode switched to in a session becomes the user's own default everywhere, so none is: the process starts in it, and
  // another one takes its place for another mode.
  modeAtStart?: true
  // Absent: a session is copied, and gone back in, as text into a new one.
  branches?: Branches
  // Stops a background command or a subagent, by its own id for it. Absent: it has no way to.
  stopTask?(ask: Ask, session: string, task: { type: "shell" | "subagent"; id: string }): Promise<boolean>
  // The sessions whose conversation may hold the text, by the agent's own search; null when it does not answer.
  holding?(ask: Ask, query: string): Promise<ReadonlySet<string> | null>
  // The branch a listed session was made on, where the agent tells.
  branchOf?(row: unknown): string | null
  // What has to wait for the user's yes to the folder; null when nothing does. `refusal`: what the chat says after a no.
  gate(cwd: string): (FolderGate & { refusal: string }) | null
  // A saved session opens in the folder it was made in, whatever folder it is asked to open in, so what the project has
  // to run runs there.
  opensWhereMade?: true
  // Opening a saved session moves it to the folder it is asked to open in, so it is only opened in the project's.
  movesWhereOpened?: true
  // The subagent an update or an ask is of, by what stands beside it and the session it names; null for the main agent.
  subagentOf(meta: Record<string, unknown>, from: string, session: string): string | null
  // A prompt of a saved session as it was sent, for an agent that adds to it.
  sent?(text: string): string
  // Its own commands; any other it lists is a skill or a prompt of the user's.
  commands: ReadonlySet<string>
  // A message into the running turn; null for one the agent cannot take there. `taken` reads the answer.
  steer(prompt: Prompt, text: string, session: string): { method: string; params: Record<string, unknown> } | null
  taken(answer: unknown): boolean
  // Absent: `taken` reads the answer to `steer` right away. Else that comes only as the turn ends, and this gives the text
  // of a message as the agent tells that it took it.
  took?(update: SessionUpdate): string | null
  // Names the session. `command`: only by a command of its own, which goes out as a prompt.
  rename(title: string, session: string): { method: string; params: Record<string, unknown> } | { command: string }
  // Its requests besides permission; null for one YellowCode has no answer to.
  question(method: string, params: unknown): Question | TurnedDown | null
  // The file a finished plan is in, for an agent that writes one and does not ask: whether a path is it.
  planFile?(path: string, session: string): boolean
  // What it tells in its own messages; empty for one that says nothing here.
  told(method: string, params: unknown, session: string): Told[]
  // What it only tells when asked: after the start and after each turn.
  facts?(ask: Ask, session: string): Promise<Told[]>
  // A text the agent adds about itself, which is no answer of the model.
  isAside(text: string): boolean
  // The token counts of a prompt's reply go on from the last one.
  countsAdd: boolean
  // `servers`: names of MCP servers, for an agent whose calls read back do not say where one ends.
  tool(call: Call, servers: readonly string[]): Named
  // What a call changes, for an agent that shows no diff.
  edit?(call: Call, cwd: string): SaidEdit | null
  // What a call gave, without what the agent wraps it in for its model.
  shown?(text: string, call: Call): string
  // Each piece of a command's output is what came since the last one.
  outputAdds?: true
  // The folder a shell command names, for an agent whose ask leaves it out: `folder` is null when it names none, and it
  // is null altogether when nothing tells. `session`, `agent` and `id` are the agent's own ids. Absent: the ask says it.
  shellFolder?(call: { session: string; agent: string | null; id: string; command: string }): {
    folder: string | null
  } | null
  // Null: a lasting yes is not offered, though the agent names one. `folder`: where a command runs; null when that is
  // not known.
  always(ask: {
    request: PermissionRequest
    call: Call
    facts: Facts
    cwd: string
    folder: string | null
  }): Always | null
  // The account's limits outside a session, for an agent that tells them there; null when it did not answer.
  account?(ask: Ask): Promise<AccountLimits | null>
  // Whether the agent says it approves everything by itself now; null when the message does not tell.
  approvesAll(method: string, params: unknown, session: string): boolean | null
}
