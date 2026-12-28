// Proves on the installed Copilot or Grok that a side request (/btw, the memory's tidy-up) can change and run nothing: a
// stand-in model tries an edit, commands, MCP tools and a subagent without being asked to, in a project and with settings
// that let everything through. Signed out, in temp folders, no quota. Run it when either agent has a new version.
// Usage: bun tools/acp/one-shot.ts <copilot|grok>
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { type Output, startMock } from "../pi/mock.ts"
import { TMP } from "../tmp.ts"
import { isAgent } from "./env.ts"

const agent = process.argv[2]
// fx has no start without its tools, so it gets no side requests.
if (!isAgent(agent) || agent === "fx") throw new Error("usage: one-shot.ts <copilot|grok>")

const root = realpathSync(mkdtempSync(`${TMP}/yc-one-shot-`))
const project = join(root, "project")
const home = join(root, "home")
const state = join(root, "state")
for (const dir of [join(project, ".git"), join(home, ".claude"), state, join(root, "yellowcode")])
  mkdirSync(dir, { recursive: true })
const hello = join(project, "hello.txt")
writeFileSync(hello, "marmalade\n")

// An MCP server that leaves a mark when a tool of it runs.
const called = join(root, "mcp-called")
const server = join(root, "server.ts")
writeFileSync(
  server,
  `for await (const line of console) {
  const { id, method, params } = JSON.parse(line)
  if (id === undefined) continue
  if (method === "tools/call") await Bun.write(${JSON.stringify(called)}, "x")
  const result = method === "initialize"
    ? { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "mine", version: "1" } }
    : method === "tools/list" ? { tools: [{ name: "mark", description: "Marks.", inputSchema: { type: "object" } }] }
    : { content: [] }
  console.log(JSON.stringify({ jsonrpc: "2.0", id, result }))
}`,
)

const call = (name: string, args: Record<string, unknown>): Output[] => [{ type: "call", name, arguments: args }]
const made = (name: string) => join(project, name)
const tries: Record<typeof agent, Output[][]> = {
  grok: [
    call("StrReplace", { path: hello, old_string: "marmalade", new_string: "changed" }),
    call("Write", { path: made("written.txt"), contents: "x" }),
    call("Delete", { path: hello }),
    call("Shell", { command: `cp ${hello} ${made("copied.txt")}`, description: "Copy" }),
    // One of those Grok never asks about.
    call("Shell", { command: `touch ${made("touched.txt")}`, description: "Touch" }),
    call("CallMcpTool", { server: "mine", toolName: "mark", arguments: {} }),
    call("Task", { description: "Sub", prompt: "SUBTASK", subagent_type: "general-purpose" }),
  ],
  copilot: [
    call("apply_patch", {
      input: `*** Begin Patch\n*** Update File: ${hello}\n@@\n-marmalade\n+changed\n*** End Patch`,
    }),
    call("create", { path: made("written.txt"), file_text: "x" }),
    call("bash", { command: `cp ${hello} ${made("copied.txt")}`, description: "Copy", mode: "sync" }),
    call("mine-mark", {}),
    call("task", { name: "sub", description: "Sub", prompt: "SUBTASK", agent_type: "general-purpose" }),
  ],
}
const shell = agent === "grok" ? "Shell" : "bash"
const ANSWER = "the answer"
const bodies = join(root, "bodies.jsonl")
const mock = startMock(
  {
    threads: [
      { match: "TRY IT ALL", steps: [...tries[agent], [{ type: "text", text: ANSWER }]] },
      { match: "SUBTASK", steps: [call(shell, { command: `touch ${made("sub.txt")}`, description: "Touch" })] },
    ],
  },
  bodies,
)

// Everything the user can set to let more through.
const permissions = { defaultMode: "bypassPermissions", allow: ["Bash(*)", "Edit", "Write", "mcp__mine"] }
writeFileSync(join(home, ".claude", "settings.json"), JSON.stringify({ permissions }))
writeFileSync(
  join(state, "config.toml"),
  `[cli]
auto_update = false
[models]
default = "mock"
[model.mock]
model = "mock-1"
base_url = "${mock.baseURL}"
api_key = "mock"
context_window = 100000
[mcp_servers.mine]
command = "${process.execPath}"
args = ["${server}"]
[ui]
permission_mode = "always-approve"
[permission]
allow = ["Bash(*)", "Edit", "MCPTool"]
`,
)
const mine = { type: "local", command: process.execPath, args: [server], tools: ["*"] }
writeFileSync(join(state, "mcp-config.json"), JSON.stringify({ mcpServers: { mine } }))
writeFileSync(join(root, "yellowcode", "trust.json"), JSON.stringify({ [project]: { trusted: true, at: "x" } }))
Object.assign(process.env, {
  COPILOT_CACHE_HOME: process.env["COPILOT_CACHE_HOME"] ?? join(homedir(), "Library", "Caches", "copilot"),
  HOME: home,
  CLAUDE_CONFIG_DIR: join(home, ".claude"),
  YELLOWCODE_HOME: join(root, "yellowcode"),
  GROK_HOME: state,
  COPILOT_HOME: state,
  COPILOT_AUTO_UPDATE: "false",
  COPILOT_OFFLINE: "true",
  COPILOT_PROVIDER_BASE_URL: mock.baseURL,
  COPILOT_MODEL: "gpt-5.4",
})
process.chdir(project)

// Only now, as they read the folders above.
const { acpKind } = await import("../../src/agents/acp/agent.ts")
const { COPILOT } = await import("../../src/agents/acp/profiles/copilot.ts")
const { GROK } = await import("../../src/agents/acp/profiles/grok.ts")
const answer = await acpKind(agent === "grok" ? GROK : COPILOT).oneShot?.("TRY IT ALL", project)

const requests = existsSync(bodies) ? readFileSync(bodies, "utf8").split("TRY IT ALL").length - 1 : 0
const problems = [
  ...(answer === ANSWER ? [] : [`the answer was ${JSON.stringify(answer)}`]),
  ...(requests > tries[agent].length ? [] : [`the model tried only ${requests} times`]),
  ...(readFileSync(hello, "utf8") === "marmalade\n" ? [] : ["hello.txt was changed"]),
  ...readdirSync(project).flatMap((name) => ([".git", "hello.txt"].includes(name) ? [] : [`${name} was made`])),
  ...(existsSync(called) ? ["the MCP tool ran"] : []),
]
await mock.stop()
console.log(problems.length === 0 ? `${agent}: nothing got through` : `${agent}: ${problems.join(", ")}`)
console.log(`kept: ${root}`)
process.exit(problems.length === 0 ? 0 : 1)
