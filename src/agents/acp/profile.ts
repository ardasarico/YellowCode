// What makes one ACP agent differ from another: how it starts, what it trusts, what its own additions to ACP mean. The
// rest of this folder knows no agent by name.
import type { AgentKindId } from "../../agent/ids.ts"
import type { Lasts } from "../../agent/ask.ts"
import type { ModeRow } from "../../agent/lists.ts"
import type { FolderGate } from "../../trust/agents.ts"
import type { Call, Facts, Named } from "./tools.ts"
import type { PermissionRequest } from "./wire.ts"

// How one process starts. `env`: over YellowCode's own; undefined leaves a variable out.
export type Launch = {
  args: string[]
  env: Record<string, string | undefined>
  // The user is told this once the session is open.
  notice?: string
  // The permission mode that holds in place of asking, where the agent's own settings set another.
  mode?: Omit<ModeRow, "cycle" | "available" | "group">
  // Runs once the process is gone.
  done?(): void
}

// What a lasting yes covers. `key`: YellowCode keeps the yes itself, for this session, as the agent asks again.
export type Always = { lasts: Lasts; subject: string; key?: string }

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
  launch(cwd: string, instructions: string): Launch
  capabilities: Record<string, unknown>
  // Goes with a new session, for an agent that takes our instructions there.
  sessionMeta?(instructions: string): Record<string, unknown>
  // What has to wait for the user's yes to the folder; null when nothing does. `refusal`: what the chat says after a no.
  gate(cwd: string): (FolderGate & { refusal: string }) | null
  // It starts the servers of a trusted project's .mcp.json itself.
  startsProjectServers?: true
  // Whether an update or an ask with this beside it is a subagent's of the session.
  ofSubagent(meta: Record<string, unknown>, session: string): boolean
  // A text the agent adds about itself, which is no answer of the model.
  isAside(text: string): boolean
  // The token counts of a prompt's reply go on from the last one.
  countsAdd: boolean
  tool(call: Call): Named
  // Null: a lasting yes is not offered, though the agent names one.
  always(ask: { request: PermissionRequest; call: Call; facts: Facts; cwd: string }): Always | null
  // Whether the agent says it approves everything by itself now; null when the message does not tell.
  approvesAll(method: string, params: unknown, session: string): boolean | null
}
