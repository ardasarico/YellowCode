import type { Capabilities } from "../../agent/capabilities.ts"

export const CODEX = "codex"
export const CODEX_NAME = "Codex"

// Each stage turns on only what it built, so the UI never offers what is not there yet.
export const CODEX_CAPS: Capabilities = {
  queue: true,
  askNote: false,
  clientTools: "start",
  mcpServers: "start",
  ownMcpOff: true,
  pluginsOff: true,
  instructions: true,
  planSignal: "item",
  cut: true,
  fork: true,
  restart: true,
  subagents: true,
  backgroundNow: false,
  stopTask: true,
  effort: true,
  extraEffort: null,
  thinking: true,
  rename: true,
  chatWithCommand: true,
  titles: "none",
  context: "total",
  usageReport: false,
  limits: true,
  cost: false,
  lists: ["models", "modes", "commands", "skills", "mcp"],
  // A reconnect reloads every server's config; a server is turned on and off only in config.toml.
  mcp: { toggle: false, reconnect: true, login: true, reach: null, failNotice: false },
  skills: { toggle: true, reload: true },
  features: [],
}
