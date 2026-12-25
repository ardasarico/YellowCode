/* oxlint-disable typescript/no-unsafe-argument, typescript/no-unsafe-assignment, typescript/no-unsafe-call, typescript/no-unsafe-member-access, typescript/no-unsafe-return, yellowcode/no-raw-json-parse -- it runs inside pi, whose API has no types here, and imports nothing of ours */
// YellowCode's shared MCP servers for one pi run. YellowCode writes this file out and starts pi with `-e` on it and
// the path of the servers' file in YELLOWCODE_PI_MCP, which is read once and removed. `replace`: pi runs with --no-mcp and this extension stands in for pi's own MCP
// extension with none of pi's mcp.json servers, or, with `own`, with the user's own moved out of a project they have not
// trusted: a program such as npx would run what the project holds under its name. Otherwise pi's own servers run too, and one of a shared server's name
// wins over it, which is reported back.
import * as sdk from "@earendil-works/pi-coding-agent"
import { readFileSync, realpathSync, rmSync } from "node:fs"
import { isAbsolute, join, resolve } from "node:path"

const VAR = "YELLOWCODE_PI_MCP"
const HELD = "yellowcode:mcp-held "

const namespace = (name) => name.replace(/-/g, "_")

function serversIn(path) {
  try {
    const servers = JSON.parse(readFileSync(path, "utf8").replace(/^﻿/, "")).mcpServers
    if (typeof servers !== "object" || servers === null) return []
    return Object.entries(servers).filter(
      ([, entry]) => typeof entry === "object" && entry !== null && ("command" in entry || "url" in entry),
    )
  } catch {
    return []
  }
}

const namesIn = (path) => serversIn(path).map(([name]) => name)

function realOf(path) {
  try {
    return realpathSync(path)
  } catch {
    return resolve(path)
  }
}

// The user's own servers, but for the ones named like a shared one.
function movedServers({ outside, project }, taken) {
  if (typeof sdk.getAgentDir !== "function") return []
  const source = join(sdk.getAgentDir(), "mcp.json")
  const inProject = (path) => project.some((folder) => `${realOf(path)}/`.startsWith(`${folder}/`))
  const here = (path) => !isAbsolute(path) || inProject(path)
  return serversIn(source).flatMap(([name, entry]) => {
    if (taken.has(namespace(name))) return []
    if (typeof entry.url === "string") return [{ name, config: entry, source, scope: "global" }]
    const { command, cwd } = entry
    if (typeof command !== "string" || (command.includes("/") && here(command))) return []
    if (cwd !== undefined && (typeof cwd !== "string" || here(cwd))) return []
    return [{ name, config: { ...entry, cwd: cwd ?? outside }, source, scope: "global" }]
  })
}

function ownNames(ctx) {
  if (typeof sdk.getAgentDir !== "function") return []
  const names = namesIn(join(sdk.getAgentDir(), "mcp.json"))
  const trusted = typeof ctx.isProjectTrusted === "function" && ctx.isProjectTrusted()
  if (trusted) names.push(...namesIn(join(ctx.cwd, sdk.CONFIG_DIR_NAME ?? ".pi", "mcp.json")))
  return names
}

function readGiven() {
  const path = process.env[VAR]
  // Pi's tools and servers inherit its environment.
  delete process.env[VAR]
  try {
    const raw = readFileSync(path, "utf8")
    // The file holds the servers' secrets.
    rmSync(path, { force: true })
    return JSON.parse(raw)
  } catch {
    // Nothing is registered.
    return { servers: {}, replace: false }
  }
}

// Read once and kept: pi runs the extension again for a session it forks or starts.
let given = null

export default function (pi) {
  given ??= readGiven()
  const names = Object.keys(given.servers ?? {})
  const held = []
  let taken = true
  if (given.replace) {
    const shared = new Set(names.map(namespace))
    if (typeof sdk.createMcpExtension === "function")
      sdk.createMcpExtension({
        loadConfig: () => ({ servers: given.own ? movedServers(given.own, shared) : [], errors: [] }),
      })(pi)
    else taken = false
  }
  for (const name of names) {
    if (!taken || typeof pi.registerMcpServer !== "function") {
      held.push({ name, why: "unsupported" })
      continue
    }
    try {
      pi.registerMcpServer(name, given.servers[name])
    } catch {
      held.push({ name, why: "refused" })
    }
  }
  let told = false
  pi.on("session_start", (_event, ctx) => {
    if (told) return
    told = true
    if (!given.replace) {
      const own = new Set(ownNames(ctx).map(namespace))
      for (const name of names)
        if (own.has(namespace(name)) && !held.some((one) => one.name === name)) held.push({ name, why: "own" })
    }
    if (held.length > 0) ctx.ui.notify(`${HELD}${JSON.stringify(held)}`, "warning")
  })
}
