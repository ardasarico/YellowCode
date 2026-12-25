// The project's memory in the running session: its tools and its rules for the model, and the chat's word of each save.
import type { AgentKind, ClientTool, McpLaunch } from "../agent/agent.ts"
import type { Live } from "../live/live.ts"
import { settings } from "../settings/settings.ts"
import { placeLaunch } from "../trust/outside.ts"
import { memoryInstructions } from "./prompt.ts"
import { memoryLaunch } from "./server.ts"
import { listMemories, memoryFolder } from "./store.ts"
import { tidy, TIDY_TIMEOUT_MS, tidyDue, tidyLine } from "./tidy.ts"
import { memoryClientTools } from "./tools.ts"
import { watchMemory } from "./watch.ts"

type Kind = Pick<AgentKind, "caps">

// An agent that takes no client tools runs the memory's as a server of its own.
const byServer = ({ caps }: Kind) => caps.clientTools === "none" && caps.mcpServers !== "none"

export function createSessionMemory(deps: {
  cwd: string
  // The session that runs now; none while the first one starts.
  live: () => Live | undefined
  // A replay has no memory.
  replay: boolean
}) {
  // The same folder for every worktree of the repository.
  const folder = memoryFolder(deps.cwd)
  let tidying: Promise<string> | null = null
  let watched = false

  const on = () => settings.memory === "on" && !deps.replay
  const notice = (text: string) => deps.live()?.store.event({ type: "notice", level: "info", text, at: Date.now() })

  // One tidy-up at a time, by the model of the session that runs now; the chat gets the line that says how it went.
  async function tidyNow(): Promise<string> {
    tidying ??= tidy(folder, (prompt) => {
      const now = deps.live()
      const options = { model: now?.store.state.model ?? null, timeoutMs: TIDY_TIMEOUT_MS }
      return now?.runner.kind.oneShot?.(prompt, deps.cwd, options) ?? Promise.resolve(null)
    })
      .then(tidyLine)
      .finally(() => (tidying = null))
    const line = await tidying
    notice(line)
    return line
  }

  // A save that brings the memory near its limit starts a tidy-up.
  function tell(text: string): void {
    notice(text)
    if (tidying === null && deps.live()?.runner.kind.oneShot && tidyDue(folder)) void tidyNow()
  }

  const tools = memoryClientTools(folder, tell)

  return {
    folder,
    on,
    tidy: tidyNow,
    tools: (): ClientTool[] => (on() ? tools : []),
    // Such an agent's calls run outside YellowCode, so the chat hears of them from the folder.
    launches(kind: Kind): McpLaunch[] {
      if (!on() || !byServer(kind)) return []
      const calledHere = () => {
        const now = deps.live()
        return on() && now !== undefined && byServer(now.runner.kind)
      }
      if (!watched) watchMemory(folder, calledHere, tell)
      watched = true
      return [placeLaunch(memoryLaunch(folder), deps.cwd)]
    },
    // The memory's rules and its list as it is at the start, for an agent the tools reach.
    notes: ({ caps }: Kind): string[] =>
      on() && (caps.clientTools !== "none" || byServer({ caps })) ? [memoryInstructions(listMemories(folder))] : [],
  }
}

export type SessionMemory = ReturnType<typeof createSessionMemory>
