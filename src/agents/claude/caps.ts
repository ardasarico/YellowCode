import { type Capabilities, FEATURES } from "../../agent/capabilities.ts"
import type { ListName } from "../../agent/lists.ts"

export const CLAUDE = "claude"
export const CLAUDE_NAME = "Claude Code"
export const CLAUDE_SHORT_NAME = "Claude"

// Not "rules": claude keeps them in its settings files, which a typed /permissions names.
const LISTS: ListName[] = ["commands", "models", "modes", "skills", "mcp", "subagents"]

export const CLAUDE_CAPS: Capabilities = {
  queue: false,
  askNote: true,
  clientTools: "live",
  mcpServers: "live",
  ownMcpOff: true,
  pluginsOff: true,
  instructions: true,
  planSignal: "ask",
  cut: true,
  fork: true,
  restart: true,
  subagents: true,
  backgroundNow: true,
  stopTask: true,
  effort: true,
  extraEffort: "ultracode",
  thinking: true,
  rename: true,
  chatWithCommand: true,
  titles: "none",
  context: "categories",
  usageReport: true,
  limits: true,
  cost: true,
  lists: LISTS,
  mcp: { toggle: true, reconnect: true, login: true, reach: null, failNotice: false },
  skills: { toggle: true, reload: true },
  features: FEATURES,
}
