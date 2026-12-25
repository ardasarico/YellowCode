// Our own ask reaches the agent as the one tool of an MCP server that YellowCode serves; claude's is an SDK server
// over stdio.
export const OWN_ASK_SERVER = "yellowcode"
export const OWN_ASK = `mcp__${OWN_ASK_SERVER}__ask`
// The tools for the other open sessions come as client tools of their own SDK server. Listing them never asks.
export const OWN_SESSIONS_SERVER = "yellowcode-sessions"
export const OWN_SESSIONS = `mcp__${OWN_SESSIONS_SERVER}__list`
// The subagent tools likewise; listing the agents never asks.
export const OWN_AGENTS_SERVER = "yellowcode-agents"
export const OWN_AGENTS = `mcp__${OWN_AGENTS_SERVER}__agents`
// The memory tools likewise; none of them asks, and the chat shows what was saved.
export const OWN_MEMORY_SERVER = "yellowcode-memory"
export const OWN_MEMORY = `mcp__${OWN_MEMORY_SERVER}`

// The tools of these never ask: the ask is a question itself, and the others tell the chat what they did. The mods' ask,
// as any server's do.
export const OWN_SERVERS: readonly string[] = [
  OWN_ASK_SERVER,
  OWN_SESSIONS_SERVER,
  OWN_AGENTS_SERVER,
  OWN_MEMORY_SERVER,
]

// On claude they are SDK servers, how the tools get to it and not the user's, so no server list shows them.
export const isOwnServer = (server: { name: string; source?: string | null }): boolean =>
  OWN_SERVERS.includes(server.name) && server.source === "sdk"
