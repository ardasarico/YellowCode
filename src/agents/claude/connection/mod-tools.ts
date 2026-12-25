import { resolve } from "node:path"
import { appVersion } from "../../../build-info.ts"
import { type Accessor, createEffect, createMemo, createRoot, on } from "solid-js"
import { z } from "zod"
import type { ClientTool, McpLaunch } from "../../../agent/agent.ts"
import { log } from "../../../log/log.ts"
import { launchOf, MOD_SERVER_PREFIX as PREFIX, type ModHost } from "../../../mods/host.ts"
import { setModServerErrors } from "../../../mods/registry.ts"
import { callClientTool, mcpToolEntry } from "../../../own-tools/mcp-tools.ts"
import { type McpMessage, mcpServerRows } from "../wire/messages.ts"
import { OWN_ASK_SERVER } from "../../../own-tools/names.ts"
import { mcpAck, mcpError, mcpResponse, mcpSetServersRequest, mcpStatusRequest } from "../wire/outgoing.ts"
import { folderTrusted } from "../../../trust/folder.ts"
import { placeLaunch } from "../../../trust/outside.ts"
import type { Requests } from "./requests.ts"
import { OWN_ASK_TIMEOUT_MS } from "../../../own-tools/ask-tool.ts"
import { errorAbout, identityOf, IN_FOLDER, sameServer, type ServerIdentity } from "../../../mcp/safe-text.ts"

const METHOD_NOT_FOUND = -32601
const INVALID_PARAMS = -32602

export const isModServer = (name: string) => name.startsWith(PREFIX)

const initializeParams = z.looseObject({ protocolVersion: z.string() })

// `tools` are the agent's client tools; the server's own are those it groups. `mustAsk`: see ClientTool.
export function serveModTools(
  send: (line: string) => void,
  requestId: string,
  request: McpMessage,
  tools: readonly ClientTool[],
  mustAsk?: (params: unknown) => boolean,
): void {
  const served = tools.filter((tool) => tool.server === request.server_name)
  const { id, method, params } = request.message
  if (id === undefined) return send(mcpAck(requestId))
  switch (method) {
    case "initialize": {
      const version = initializeParams.safeParse(params).data?.protocolVersion
      if (!version) return send(mcpError(requestId, id, INVALID_PARAMS, "initialize needs a protocolVersion"))
      return send(
        mcpResponse(requestId, id, {
          protocolVersion: version,
          capabilities: { tools: {} },
          serverInfo: { name: request.server_name, version: appVersion },
        }),
      )
    }
    case "ping":
      return send(mcpResponse(requestId, id, {}))
    case "tools/list":
      return send(mcpResponse(requestId, id, { tools: served.map(mcpToolEntry) }))
    case "tools/call":
      void callClientTool(served, params, mustAsk?.(params)).then((result) => send(mcpResponse(requestId, id, result)))
      return
    case undefined:
    default:
      return send(mcpError(requestId, id, METHOD_NOT_FOUND, `Method not found: ${method}`))
  }
}

// A shared server in the shape of claude's .mcp.json. claude takes no cwd there, so a shell goes into the folder first;
// a relative one is of the session's folder.
const configOf = (server: McpLaunch, folder: string) => {
  if ("url" in server) return { type: server.type ?? "http", url: server.url, headers: server.headers }
  const { command, args, env, cwd } = server
  return cwd === undefined
    ? { type: "stdio", command, args, env }
    : { type: "stdio", command: "/bin/sh", args: [...IN_FOLDER, resolve(folder, cwd), command, ...args], env }
}

// The servers claude should have: the shared ones, our ask server, every running mod's tools and its manifest's
// servers, and YellowCode's other client tool servers.
function modServerConfigs(
  host: Pick<ModHost, "entries" | "servers">,
  tools: readonly ClientTool[],
  shared: readonly McpLaunch[] = [],
  folder = process.cwd(),
): Record<string, unknown> {
  const servers: Record<string, unknown> = {
    ...Object.fromEntries(shared.map((server) => [server.name, configOf(server, folder)])),
    [OWN_ASK_SERVER]: { type: "sdk", name: OWN_ASK_SERVER, timeout: OWN_ASK_TIMEOUT_MS },
  }
  const withTools = new Set(tools.map((tool) => tool.server))
  for (const entry of host.entries) {
    if (entry.status !== "on") continue
    const name = `${PREFIX}${entry.id}`
    if (withTools.has(name)) servers[name] = { type: "sdk", name }
    for (const [server, config] of Object.entries(host.servers(entry.id)))
      servers[server] =
        "command" in config && !folderTrusted(folder)
          ? configOf(placeLaunch(launchOf(server, config), folder, false), folder)
          : config
  }
  // YellowCode's own tools may wait for the user, so claude gives them as long as its own ask.
  for (const name of withTools)
    if (!isModServer(name)) servers[name] = { type: "sdk", name, timeout: OWN_ASK_TIMEOUT_MS }
  return servers
}

const setServersReply = z.looseObject({ errors: z.record(z.string(), z.string()).optional() })

// Each server's tool names, so a change in them can be told apart from a change in the servers.
function toolNames(tools: readonly ClientTool[]): Record<string, string> {
  const names: Record<string, string[]> = {}
  for (const tool of tools) (names[tool.server] ??= []).push(tool.name)
  return Object.fromEntries(Object.entries(names).map(([server, list]) => [server, list.toSorted().join(",")]))
}

const ownRow = z.looseObject({ name: z.string(), scope: z.string().optional(), config: z.unknown() })

// What claude's own configured servers run, by name, from the list it has before any server of ours is set. Its
// project servers are the project's .mcp.json, which the shared list holds too.
async function ownServers(requests: Requests): Promise<Map<string, ServerIdentity | null>> {
  const reply = await requests.send(mcpStatusRequest).catch(() => null)
  const own = new Map<string, ServerIdentity | null>()
  for (const row of mcpServerRows.safeParse(reply).data?.mcpServers ?? []) {
    const server = ownRow.safeParse(row).data
    if (server && server.scope !== "dynamic" && server.scope !== "project")
      own.set(server.name, identityOf(server.config))
  }
  return own
}

// Keeps claude's dynamic MCP servers in step with the client tools, the running mods' servers and the shared ones,
// from initialize on. `replaced` hears of a shared server that takes the place of one of claude's own.
export function syncModServers(
  requests: Requests,
  host: Pick<ModHost, "entries" | "servers">,
  clientTools: Accessor<readonly ClientTool[]>,
  shared: Accessor<readonly McpLaunch[]> = () => [],
  replaced?: (name: string, different: boolean | null) => void,
  folder = process.cwd(),
): () => void {
  const configs = () => modServerConfigs(host, clientTools(), shared(), folder)
  let own: Promise<Map<string, ServerIdentity | null>> | null = null
  const told = new Set<string>()
  const tellReplaced = async (servers: readonly McpLaunch[]) => {
    if (!replaced || servers.length === 0) return
    own ??= ownServers(requests)
    const found = await own
    for (const server of servers) {
      if (!found.has(server.name) || told.has(server.name)) continue
      told.add(server.name)
      const theirs = found.get(server.name)
      const ours = identityOf(server)
      const same = theirs && ours ? sameServer(ours, theirs) : null
      replaced(server.name, same === null ? null : !same)
    }
  }
  let ahead: Promise<unknown> = Promise.resolve()
  const setServers = (servers: Record<string, unknown>) => {
    const given = shared()
    ahead = ahead.then(() => tellReplaced(given)).then(() => sendServers(servers))
    return ahead
  }
  const sendServers = (servers: Record<string, unknown>) =>
    requests
      .send((id) => mcpSetServersRequest(id, servers))
      .then(
        (reply) => {
          const errors = setServersReply.safeParse(reply).data?.errors ?? {}
          const shown = Object.entries(errors).map(([name, error]): [string, string] => [
            name,
            errorAbout(error, servers[name]),
          ])
          const ofMods = Object.fromEntries(shown.filter(([name]) => isModServer(name)))
          const others = Object.fromEntries(shown.filter(([name]) => !isModServer(name)))
          setModServerErrors(ofMods)
          if (Object.keys(ofMods).length > 0) log.warn("mod MCP servers failed", ofMods)
          if (Object.keys(others).length > 0) log.warn("MCP servers failed", others)
        },
        (error: unknown) => log.warn("mcp_set_servers failed", error instanceof Error ? error.message : error),
      )
  let sentTools: Record<string, string> = {}
  return createRoot((dispose) => {
    // Entries change on every load and error; only a different config or tool list is sent.
    const wanted = createMemo(() => JSON.stringify([configs(), toolNames(clientTools())]))
    createEffect(
      on(wanted, () => {
        const servers = configs()
        const tools = toolNames(clientTools())
        // claude lists a server's tools once and ignores a config it already has, so a server whose tools changed
        // is removed and added again to make claude list them anew.
        const changed = Object.keys(tools).filter(
          (server) => sentTools[server] !== undefined && sentTools[server] !== tools[server] && server in servers,
        )
        sentTools = tools
        const without = Object.fromEntries(Object.entries(servers).filter(([name]) => !changed.includes(name)))
        // The re-add reads the servers again: a mod turned off meanwhile must not come back with a stale config.
        void (changed.length > 0 ? setServers(without).then(() => setServers(configs())) : setServers(servers))
      }),
    )
    return dispose
  })
}
