// GitHub Copilot CLI: `copilot --acp --stdio`.
import { mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { log } from "../../../log/log.ts"
import { homePath } from "../../../paths.ts"
import { copilotHooks, folderGate } from "../../../trust/agents.ts"
import type { LimitWindow } from "../../../agent/events.ts"
import { identityOf, sameServer } from "../../../mcp/safe-text.ts"
import { folderTrusted } from "../../../trust/folder.ts"
import { BARE, type Profile, type Told, type Wanted } from "../profile.ts"
import { elicitation } from "../questions.ts"
import { type Call, type Named } from "../tools.ts"
import { at, listAt, numberAt, stringAt } from "../wire.ts"
import { copilotServers } from "./own-servers.ts"
import { ownAlive } from "../../../process.ts"
import { OWN_SERVERS } from "../../../own-tools/names.ts"

const VARIABLE = "COPILOT_CUSTOM_INSTRUCTIONS_DIRS"
const FOLDER = "copilot-instructions"
let made = 0

// Folders of a YellowCode that ended without taking them away.
function sweep(root: string): void {
  for (const name of readdirSync(root)) {
    const pid = Number(name.split("-")[0])
    if (Number.isInteger(pid) && !ownAlive(pid)) rmSync(join(root, name), { recursive: true, force: true })
  }
}

// Copilot reads our text from a folder a variable names, and there only files of this path and name. It goes with the
// process: another session's may differ.
function writeInstructions(text: string, root = homePath(FOLDER)): string {
  mkdirSync(root, { recursive: true, mode: 0o700 })
  sweep(root)
  const folder = join(root, `${process.pid}-${++made}`)
  const inside = join(folder, ".github", "instructions")
  mkdirSync(inside, { recursive: true, mode: 0o700 })
  writeFileSync(join(inside, "yellowcode.instructions.md"), `---\napplyTo: "**"\n---\n${text}\n`, { mode: 0o600 })
  return folder
}

// Copilot takes a server's name in any case.
const same = (one: string, other: string) => one.toLowerCase() === other.toLowerCase()

// The servers to hand over, and the flags for Copilot's own. One of its own would win over ours of the same name, and the
// flag that turns it off knows the name alone, so ours goes under another.
function serversFor(cwd: string, wanted: Wanted) {
  const own = copilotServers()
  const trusted = folderTrusted(cwd)
  const met = wanted.servers.flatMap((server) => {
    const theirs = own.find(({ name }) => same(name, server.name))
    return theirs ? [{ server, theirs }] : []
  })
  const off = new Set(met.map(({ theirs }) => theirs.name))
  const held = own.filter(({ name, program }) => program && !trusted && !off.has(name)).map(({ name }) => name)
  for (const { name } of own)
    if (!wanted.ownServers || held.includes(name) || OWN_SERVERS.some((ours) => same(ours, name))) off.add(name)
  return {
    args: [
      ...[...off].map((name) => `--disable-mcp-server=${name}`),
      ...(wanted.ownServers ? [] : ["--disable-builtin-mcps"]),
    ],
    servers: wanted.servers.map((server) =>
      met.some((one) => one.server === server) ? { ...server, name: `${server.name}-shared` } : server,
    ),
    replaced: met.map(({ server, theirs }) => {
      const ours = identityOf(server)
      const alike = ours && theirs.identity ? sameServer(ours, theirs.identity) : null
      return { name: server.name, different: alike === null ? null : !alike }
    }),
    off: wanted.ownServers ? held : [],
  }
}

// Tools of its own that write to the memory GitHub keeps for the account.
const MEMORY = ["store_memory", "vote_memory"]
// One tool to have, and that one taken away: a list with nothing known in it brings a note into the answer. The denials
// hold also for a tool that would be there all the same.
const NO_TOOLS = [
  "--available-tools=view",
  "--excluded-tools=view",
  ...["shell", "write", "read", "url", "memory"].map((kind) => `--deny-tool=${kind}`),
]
const added = (name: string, more: string) => [process.env[name], more].filter(Boolean).join(",")

function tool(call: Call, servers: readonly string[]): Named {
  // A subagent: the only call with a kind of agent and a prompt for it.
  const type = stringAt(call.input, "agent_type")
  const prompt = stringAt(call.input, "prompt")
  if (type !== null && prompt !== null) {
    const name = stringAt(call.input, "name") ?? type
    const task = stringAt(call.input, "description") ?? ""
    return {
      name: "task",
      kind: "agent",
      agent: { name, task, prompt, type, model: stringAt(call.input, "model") ?? "" },
    }
  }
  // A server's tool is called `<server>-<tool>`, where its input has no description to show instead. An event names the
  // two while the session runs; one read back has the name alone.
  const known = servers
    .filter((server) => call.title.startsWith(`${server}-`))
    .toSorted((one, other) => other.length - one.length)[0]
  if (call.kind === "other" && known !== undefined)
    return {
      name: call.title,
      kind: "mcp",
      mcp: { server: known, tool: call.title.slice(known.length + 1) },
      guessed: true,
    }
  if (call.kind === "other" && call.asked && call.title.endsWith(`-${call.asked}`)) {
    const server = call.title.slice(0, -call.asked.length - 1)
    if (server !== "") return { name: call.title, kind: "mcp", mcp: { server, tool: call.asked }, guessed: true }
  }
  if (call.title === "ask_user") return { kind: "question" }
  return {}
}

// The commands it brings itself, as of 1.0.129.
const COMMANDS = new Set(
  `add-dir allow-all permissions autopilot compact blame chronicle context cwd env escalate every after fleet index init
  list-dirs mcp memory model plan plugin rename research remote remove-dir reset-allowed-tools review rubber-duck sandbox
  security-review session share skills subconscious usage`.split(/\s+/),
)

// What it tells of itself beside ACP; it sends only the ones asked for.
const EVENTS = [
  "assistant.turn_start",
  "assistant.idle",
  "assistant.usage",
  "tool.execution_start",
  "subagent.started",
  "subagent.completed",
  "subagent.failed",
  "session.compaction_start",
  "session.compaction_complete",
]

const MONTH = 30 * 24 * 60
const QUOTAS: Record<string, string> = { chat: "Chat requests", premium_interactions: "Premium requests" }

// Its limits are counts of requests a month, each for a kind of request.
function quotas(snapshots: unknown): LimitWindow[] {
  return Object.entries(QUOTAS).flatMap(([key, model]) => {
    const left = numberAt(snapshots, key, "remainingPercentage")
    const resetsAt = Date.parse(stringAt(snapshots, key, "resetDate") ?? "")
    const counted = (numberAt(snapshots, key, "entitlementRequests") ?? 0) > 0
    if (left === null || Number.isNaN(resetsAt) || !counted) return []
    return [{ minutes: MONTH, model, utilization: Math.min(1, Math.max(0, 1 - left / 100)), resetsAt }]
  })
}

function told(method: string, params: unknown, session: string): Told[] {
  if (method !== "github.com/copilot/sessionEvent" || stringAt(params, "sessionId") !== session) return []
  const agent = stringAt(params, "agentId")
  const data = at(params, "data")
  switch (stringAt(params, "type") ?? "") {
    case "assistant.turn_start":
      return agent === null ? [{ type: "turn.started" }] : []
    case "assistant.idle":
      return agent === null
        ? [{ type: "turn.ended", end: { stopReason: at(data, "aborted") === true ? "cancelled" : "end_turn" } }]
        : []
    case "assistant.usage": {
      const windows = quotas(at(data, "quotaSnapshots"))
      return windows.length > 0 ? [{ type: "event", event: { type: "limits", windows, warning: null } }] : []
    }
    case "tool.execution_start": {
      const call = stringAt(data, "toolCallId")
      const server = stringAt(data, "mcpServerName")
      const name = stringAt(data, "mcpToolName")
      return call !== null && server !== null && name !== null
        ? [{ type: "call.named", call, mcp: { server, tool: name } }]
        : []
    }
    case "subagent.started": {
      const call = stringAt(data, "toolCallId")
      if (agent === null || call === null) return []
      const background = stringAt(data, "executionMode") !== "sync"
      const model = stringAt(data, "model")
      return [{ type: "subagent.started", agent, call, kind: stringAt(data, "agentType"), model, background }]
    }
    case "subagent.completed":
    case "subagent.failed": {
      if (agent === null) return []
      const state = stringAt(params, "type") === "subagent.failed" ? "failed" : "completed"
      return [{ type: "subagent.ended", agent, state, said: stringAt(data, "error") ?? "" }]
    }
    case "session.compaction_start":
      return [{ type: "event", event: { type: "compaction", running: true } }]
    case "session.compaction_complete": {
      const before = numberAt(data, "preCompactionTokens")
      const after = numberAt(data, "postCompactionTokens")
      return [
        { type: "event", event: { type: "compaction", running: false } },
        ...(at(data, "success") === true
          ? [{ type: "event" as const, event: { type: "compacted" as const, before, after } }]
          : []),
      ]
    }
    default:
      return []
  }
}

const HOOKS = "Copilot runs this project's hooks whatever you answer, so it stays off here · /trust changes it"
const TRUSTS =
  "Copilot's own list trusts this folder, so it would run this project's hooks and servers; it stays off here · /trust changes it"

export const COPILOT: Profile = {
  id: "copilot",
  name: "GitHub Copilot",
  shortName: "Copilot",
  binary: "copilot",
  minimum: "1.0.129",
  version: (printed) => /^(?:GitHub Copilot CLI )?v?(\d+\.\d+\.\d+(?:-[\w.]+)?)/.exec(printed.trim())?.[1] ?? null,
  signIn: "copilot login",
  limitsReset: false,
  switches: true,
  modes: ["agent", "plan"],
  anyAccount: { id: "auto", name: "Auto" },
  launch(cwd, wanted) {
    const { args, ...given } = serversFor(cwd, wanted)
    const skills = wanted.skills.map((folder) => join(folder, "skills")).join(",")
    const launch = {
      args: ["--acp", "--stdio", ...args, ...(wanted.ownMemory ? [] : [`--excluded-tools=${MEMORY.join(",")}`])],
      env: {
        // With this one set to `true` Copilot trusts every folder, and with any value it stops asking.
        COPILOT_ALLOW_ALL: undefined,
        ...(wanted.ownPlugins ? {} : { COPILOT_PLUGIN_DIR_ONLY: "true" }),
        ...(skills === "" ? {} : { COPILOT_SKILLS_DIRS: added("COPILOT_SKILLS_DIRS", skills) }),
      },
      ...given,
    }
    if (wanted.instructions === "") return launch
    try {
      const folder = writeInstructions(wanted.instructions)
      return {
        ...launch,
        env: { ...launch.env, [VARIABLE]: added(VARIABLE, folder) },
        done: () => rmSync(folder, { recursive: true, force: true }),
      }
    } catch (error) {
      log.warn("copilot: cannot write YellowCode's instructions", error)
      return launch
    }
  },
  oneShot: {
    launch(cwd) {
      const { args, env } = COPILOT.launch(cwd, { ...BARE, ownMemory: false })
      return { args: [...args, ...NO_TOOLS], env, servers: [] }
    },
    hooks: (cwd) => copilotHooks(cwd) && !folderTrusted(cwd),
  },
  // A person answers its asks, which Copilot otherwise takes for a script.
  capabilities: {
    elicitation: { form: {} },
    _meta: { "github.com/copilot": { interactive: true, approveReadOnlyShellCommands: true, events: EVENTS } },
  },
  gate(cwd) {
    const gate = folderGate("copilot", cwd)
    return gate && { ...gate, refusal: gate.holds === "messages" ? HOOKS : TRUSTS }
  },
  subagentOf: (meta) => stringAt(meta["github.com/copilot"], "agentId"),
  commands: COMMANDS,
  steer: (prompt, text, session) => {
    const images = prompt.images.map(({ mediaType, base64 }) => ({ type: "image", mimeType: mediaType, data: base64 }))
    return { method: "_session/steering", params: { sessionId: session, prompt: [{ type: "text", text }, ...images] } }
  },
  taken: (answer) => stringAt(answer, "outcome") === "injected",
  rename: (title) => ({ command: `/rename ${title}` }),
  question: (method, params) => (method === "elicitation/create" ? elicitation(params, "Copilot") : null),
  planFile: (path, session) => path.endsWith(`/session-state/${session}/plan.md`),
  told,
  isAside: (text) =>
    text === "Info: Operation cancelled by user" || text.startsWith("Compacted conversation history and removed "),
  countsAdd: true,
  tool,
  always({ request, facts }) {
    const names = listAt(request.toolCall.rawInput, "commands").filter((one) => typeof one === "string")
    const subject =
      facts.kind === "shell"
        ? names.length > 0
          ? names.join(", ")
          : "this command"
        : facts.kind === "edit" || facts.kind === "write"
          ? "file changes"
          : facts.title
    return { lasts: "session", subject }
  },
  approvesAll: () => null,
}
