// Grok Build: `grok agent stdio`, the CLI that was Cursor's. An older `grok` is another program.
import { join } from "node:path"
import { readMcpFile } from "../../../mcp/servers.ts"
import { loadShared } from "../../../mcp/trust.ts"
import { skillsAsText } from "../../../skills/skills.ts"
import { agentTrusts, folderGate } from "../../../trust/agents.ts"
import { folderTrust, folderTrusted, foldersUp } from "../../../trust/folder.ts"
import type { AccountLimits } from "../../../agent/agent.ts"
import type { ToolKind } from "../../../agent/tools.ts"
import { realPath } from "../../../files.ts"
import { RpcError } from "../../shared/json-rpc.ts"
import type { Always, Launch, Profile, Told } from "../profile.ts"
import { grokPlan, grokQuestions } from "../questions.ts"
import { absolute, type Call, type Facts, type Named, pathsOf } from "../tools.ts"
import { at, listAt, numberAt, promptEnd, stringAt } from "../wire.ts"
import { isRecord } from "../../../json.ts"
import { ASK_PLUGIN, askPlugin, claudeMode } from "./grok-asks.ts"
import { grokShellFolder } from "./grok-shell.ts"
import { grokBorrowed, grokPrograms } from "./own-servers.ts"

const KINDS: Record<string, ToolKind> = {
  read_file: "read",
  list_dir: "search",
  glob: "search",
  grep: "search",
  search_replace: "edit",
  write: "write",
  Delete: "delete",
  run_terminal_command: "shell",
  web_search: "websearch",
  web_fetch: "fetch",
  spawn_subagent: "agent",
  todo_write: "todo",
  ask_user_question: "question",
  exit_plan_mode: "plan",
  CreatePlan: "plan",
}

function tool(call: Call): Named {
  const name = stringAt(call.meta["x.ai/tool"], "name")
  // Grok calls every server's tools through one of its own, which names `<server>__<tool>`.
  const target = stringAt(call.input, "tool_name")
  if (target !== null && (name === null || name === "use_tool")) {
    const split = target.indexOf("__")
    if (split > 0)
      return {
        name: target,
        kind: "mcp",
        mcp: { server: target.slice(0, split), tool: target.slice(split + 2) },
        ...(name === null ? { guessed: true } : {}),
      }
  }
  // A type is named only where it is not the general one.
  const type = stringAt(call.input, "subagent_type") ?? (name === "spawn_subagent" ? "general-purpose" : null)
  if (type !== null) {
    const task = stringAt(call.input, "description") ?? ""
    const prompt = stringAt(call.input, "prompt") ?? ""
    const agent = { name: task || type, task, prompt, type, model: stringAt(call.input, "model") ?? "" }
    return { name: name ?? "spawn_subagent", kind: "agent", agent }
  }
  // A plan sent back carries why in its title.
  const title = call.title.replace(/ \(.*$/s, "")
  const known = name ?? (KINDS[title] ? title : null)
  return known === null ? {} : { name: known, ...(KINDS[known] ? { kind: KINDS[known] } : {}) }
}

type Loads = { servers: string[] } | { why: string }
const NO_YES = "its .mcp.json has no yes"
const UNASKED = "it has MCP servers YellowCode can't ask you about"

// Whether Grok may load the project's things, with the servers it then starts itself: those of every .mcp.json from the
// session's folder up. The question is about the nearest one, and only about what YellowCode takes of it.
function projectOf(cwd: string): Loads {
  if (!folderTrusted(cwd)) return { why: "" }
  const { project, trust } = loadShared(cwd)
  const files = foldersUp(cwd)
    .map((folder) => readMcpFile(join(folder, ".mcp.json")))
    .filter(({ names, problems }) => names.length > 0 || problems.length > 0)
  if (files.some(({ path, problems }) => problems.length > 0 || path !== project?.path)) return { why: UNASKED }
  if (files.length > 0 && trust !== "trusted") return { why: NO_YES }
  return { servers: Object.keys(project?.servers ?? {}) }
}
const loadsProject = (cwd: string) => "servers" in projectOf(cwd)

// The commands it brings itself, as of 2.0.25.
const COMMANDS = new Set(
  `compact always-approve context session-info feedback deep-research workflow goal code-review create-skill
  create-workflow learn statusline builtin:loop resume-claude resume-codex`.split(/\s+/),
)

const event = (one: Extract<Told, { type: "event" }>["event"]): Told => ({ type: "event", event: one })

function contextOf(info: unknown): Told[] {
  const used = numberAt(info, "result", "context", "used")
  const window = numberAt(info, "result", "context", "total")
  return [
    ...(window ? [event({ type: "context.window", tokens: window })] : []),
    ...(used === null ? [] : [event({ type: "context.used", tokens: used })]),
  ]
}

const DAY = 24 * 60
const PERIODS: Record<string, { minutes: number; model: string | null }> = {
  daily: { minutes: DAY, model: "Today" },
  weekly: { minutes: 7 * DAY, model: null },
  monthly: { minutes: 30 * DAY, model: "This month" },
}

// Empty with a key of the user's own, which has no plan.
function accountOf(usage: unknown): AccountLimits {
  const period = PERIODS[stringAt(usage, "period") ?? ""]
  const percent = numberAt(usage, "usedPercent")
  const resetsAt = numberAt(usage, "resetsAtMs")
  const windows = period && percent !== null ? [{ ...period, utilization: percent / 100, resetsAt }] : []
  return { plan: stringAt(usage, "plan"), windows }
}

function limitsOf(usage: unknown): Told[] {
  const timed = accountOf(usage).windows.flatMap((window) =>
    window.resetsAt === null ? [] : [{ ...window, resetsAt: window.resetsAt }],
  )
  return timed.length > 0 ? [event({ type: "limits", windows: timed, warning: null })] : []
}

const USAGE = "_x.ai/account/usage"
const SEARCH_PAGES = 10
const BORROWS = ["GROK_CLAUDE_MCPS_ENABLED", "GROK_CURSOR_MCPS_ENABLED", "GROK_CODEX_MCPS_ENABLED"]

// Off for a single answer. The last two are requests to the model of their own.
const OFF_ONCE = [
  ...BORROWS,
  "GROK_CLAUDE_HOOKS_ENABLED",
  "GROK_CURSOR_HOOKS_ENABLED",
  "GROK_MEMORY",
  "GROK_WORKFLOWS",
  "GROK_GOAL",
  "GROK_FEEDBACK_ENABLED",
  "GROK_TURN_SUMMARY",
  "GROK_TITLE_REFRESH",
]

const SUBAGENT_ENDS: Record<string, "completed" | "failed" | "stopped"> = {
  completed: "completed",
  cancelled: "stopped",
}

// Its messages carry an update of the same shape as ACP's.
function notified(update: unknown): Told[] {
  const child = stringAt(update, "child_session_id")
  switch (stringAt(update, "sessionUpdate") ?? "") {
    case "turn_completed":
      return [
        {
          type: "turn.ended",
          end: promptEnd.parse({ stopReason: at(update, "stop_reason"), usage: at(update, "usage") }),
        },
      ]
    case "response_completed":
      return [{ type: "reply.ended" }]
    case "subagent_spawned":
      return child === null
        ? []
        : [
            {
              type: "subagent.started",
              agent: child,
              task: stringAt(update, "description"),
              kind: stringAt(update, "subagent_type"),
              model: stringAt(update, "model"),
            },
          ]
    case "subagent_finished": {
      const state = SUBAGENT_ENDS[stringAt(update, "status") ?? ""] ?? "failed"
      return child === null
        ? []
        : [{ type: "subagent.ended", agent: child, state, said: stringAt(update, "output") ?? "" }]
    }
    case "auto_compact_started":
      return [event({ type: "compaction", running: true })]
    case "auto_compact_completed":
      return [
        event({ type: "compaction", running: false }),
        event({
          type: "compacted",
          before: numberAt(update, "tokens_before"),
          after: numberAt(update, "tokens_after"),
        }),
      ]
    case "auto_compact_failed":
      return [event({ type: "compaction", running: false })]
    case "task_backgrounded": {
      const shell = stringAt(update, "task_id")
      const call = stringAt(update, "tool_call_id")
      if (shell === null || call === null) return []
      return [{ type: "shell.started", shell, call, command: stringAt(update, "command") ?? "" }]
    }
    case "task_completed": {
      const task = at(update, "task_snapshot")
      const shell = stringAt(task, "task_id")
      if (shell === null) return []
      return [
        {
          type: "shell.ended",
          shell,
          exitCode: numberAt(task, "exit_code"),
          output: stringAt(task, "output") ?? "",
          outputFile: stringAt(task, "output_file"),
          killed: at(task, "explicitly_killed") === true,
        },
      ]
    }
    default:
      return []
  }
}

function told(method: string, params: unknown, session: string): Told[] {
  const from = stringAt(params, "sessionId")
  // A subagent's session opens with its task, which names the call that started it.
  if (method === "session/update") {
    const call = stringAt(params, "update", "_meta", "taskCallId")
    return from === null || from === session || call === null ? [] : [{ type: "subagent.named", agent: from, call }]
  }
  if (from !== session) return []
  // A turn it starts by itself, such as when a background command ended, is told of here alone.
  if (method === "_x.ai/queue/changed")
    return stringAt(params, "runningPromptId") === null
      ? [{ type: "turn.ended", end: { stopReason: "end_turn" } }]
      : [{ type: "turn.started" }]
  return ["_x.ai/session_notification", "_x.ai/task_backgrounded", "_x.ai/task_completed"].includes(method)
    ? notified(at(params, "update"))
    : []
}

const EDITS = "file changes here"
const hidden = (path: string) => path.split("/").some((part) => part.startsWith("."))

// Grok's own lasting yes to a command holds for the line in every folder, so YellowCode keeps one for the folder the
// command runs in. None for a folder outside of the project, or one nothing tells.
function shellAlways({ command }: Facts, cwd: string, folder: string | null): Always | null {
  const root = realPath(cwd)
  const inside = folder === null ? null : realPath(folder)
  if (command === null || root === null || inside === null || (inside !== root && !inside.startsWith(`${root}/`)))
    return null
  const subject = inside === root ? command : `${command} in ${inside.slice(root.length + 1)}`
  return { lasts: "session", subject, key: `shell ${JSON.stringify([inside, command])}` }
}

// A yes to "always" where Grok asks because of our hook: it would ask again, so YellowCode keeps it. Files outside of
// the project, and those that set up tools, such as .git/hooks, are asked about each time.
function own(call: Call, facts: Facts, cwd: string): Always | null {
  if (facts.mcp) return { lasts: "session", subject: facts.title, key: `mcp ${facts.name}` }
  const files = pathsOf(call)
  const root = realPath(cwd)
  // By where a link leads, too.
  const inside = files.every((file) => {
    const path = realPath(absolute(file, cwd))
    return path !== null && root !== null && path.startsWith(`${root}/`) && !hidden(path.slice(root.length))
  })
  return inside && files.length > 0 ? { lasts: "session", subject: EDITS, key: "edit" } : null
}

type Mode = NonNullable<Launch["mode"]>
const REFUSES: Mode = {
  id: "dont-ask",
  label: "don't ask",
  description: "Grok refuses what it would ask about, as your Claude Code settings say dontAsk",
  kind: "other",
  refuses: true,
}
const LETS: Record<string, Mode> = {
  acceptEdits: {
    id: "accept-edits",
    label: "accept edits",
    description: "edits files without asking, as your Claude Code settings say acceptEdits",
    kind: "edits",
  },
  bypassPermissions: {
    id: "allow-all",
    label: "allow all",
    description:
      "edits files and runs most commands without asking, as your Claude Code settings say bypassPermissions",
    kind: "bypass",
  },
}

const PROGRAMS =
  "Grok would start your own MCP servers in this folder, where they can run the project's programs; it stays off here · /trust changes it"
const TRUSTS =
  "Grok's own list trusts this folder, so it would run this project's hooks and servers; it stays off here · /trust changes it"
const SERVERS =
  "Grok would start this project's .mcp.json servers by itself, and you haven't said yes to all of them; it stays off here · /trust changes it"

export const GROK: Profile = {
  id: "grok",
  name: "Grok Build",
  shortName: "Grok",
  binary: "grok",
  minimum: "2.0.25",
  version: (printed) => /^(?:grok )?v?(\d+\.\d+\.\d+(?:-[\w.]+)?)/i.exec(printed.trim())?.[1] ?? null,
  signIn: "grok login",
  limitsReset: true,
  switches: false,
  modes: ["agent", "plan", "ask"],
  launch(cwd, { servers, ownMemory }) {
    const project = projectOf(cwd)
    const loads = "servers" in project
    const plugin = askPlugin(cwd)
    const trusted = folderTrusted(cwd)
    // It starts the servers it takes from Claude Code and Cursor in the folder too.
    const borrowed = trusted ? {} : Object.fromEntries(BORROWS.map((name) => [name, "false"]))
    return {
      // Its own saved mode would let it run everything; the user's Claude settings are the plugin's part.
      args: ["--permission-mode", "default", "agent", "--no-leader", "--plugin-dir", plugin, "stdio"],
      env: {
        GROK_AUTO_PERMISSION_MODE: "0",
        GROK_FOLDER_TRUST: loads ? "0" : "1",
        ...borrowed,
        ...(ownMemory ? {} : { GROK_MEMORY: "0" }),
      },
      servers: servers.filter(({ name }) => !loads || !project.servers.includes(name)),
      off: trusted ? [] : grokBorrowed(cwd),
      binds: plugin,
      ...(trusted && !loads
        ? { notice: `Grok leaves this project's files off, as ${project.why} · /trust changes it` }
        : {}),
      ...(claudeMode(cwd, loads) === "dontAsk" ? { mode: REFUSES } : {}),
    }
  },
  // It cannot start without its tools. A denial of all of them wins over every yes: an allow rule, a mode of the user's
  // settings, one saved for good, and the reads and commands Grok never asks about. What does not pass by it goes by
  // itself: scripts, goals and feedback with a variable each, plans with the Ask mode.
  oneShot: {
    launch: () => ({
      args: ["--permission-mode", "default", "--deny", "*", "agent", "--no-leader", "stdio"],
      env: {
        GROK_AUTO_PERMISSION_MODE: "0",
        GROK_FOLDER_TRUST: "1",
        ...Object.fromEntries(OFF_ONCE.map((name) => [name, "0"])),
      },
      servers: [],
    }),
    mode: "ask",
  },
  // Grok loads a plugin only into a new session, so our hook is not in one made in Grok itself, nor in Grok's own copy.
  unbound(cwd) {
    const mode = LETS[claudeMode(cwd, loadsProject(cwd)) ?? ""]
    return (
      mode && {
        mode,
        notice: `This session was made or copied by Grok itself, so YellowCode can't ask you here: Grok ${mode.description} · /clear starts one that asks`,
      }
    )
  },
  branches: {
    async points(ask, session) {
      const reply = await ask("_x.ai/rewind/points", { sessionId: session })
      if (!isRecord(reply)) return null
      return listAt(reply, "rewind_points").flatMap((point) => {
        const index = numberAt(point, "prompt_index")
        return index === null ? [] : [{ index, preview: stringAt(point, "prompt_preview") ?? "" }]
      })
    },
    // Without `force` it changes nothing. It moves the conversation alone, not the files.
    cut: async (ask, session, index) =>
      at(
        await ask("_x.ai/rewind/execute", { sessionId: session, targetPromptIndex: index, force: true }),
        "success",
      ) === true,
    held: (error) => error instanceof RpcError && stringAt(error.data, "code") === "held_by_other_process",
    remove: async (ask, session) => at(await ask("_x.ai/session/delete", { sessionId: session }), "success") === true,
    copy: async (ask, session, from, to) =>
      stringAt(
        await ask("_x.ai/session/fork", { sourceSessionId: session, sourceCwd: from, newCwd: to }),
        "newSessionId",
      ),
  },
  stopTask: async (ask, session, { type, id }) =>
    type === "shell"
      ? stringAt(await ask("_x.ai/task/kill", { sessionId: session, taskId: id }), "result", "outcome") === "killed"
      : at(await ask("_x.ai/subagent/cancel", { sessionId: session, subagentId: id }), "result", "cancelled") === true,
  // It matches parts of words too, but does not say where.
  async holding(ask, query) {
    const ids = new Set<string>()
    for (let offset: number | null = 0, page = 0; offset !== null && page < SEARCH_PAGES; page++) {
      // oxlint-disable-next-line no-await-in-loop -- each page names the next
      const reply = at(await ask("_x.ai/session/search", { query, offset }), "result")
      if (!isRecord(reply)) return null
      for (const row of listAt(reply, "results")) ids.add(stringAt(row, "sessionId") ?? "")
      offset = numberAt(reply, "nextOffset")
    }
    return ids
  },
  branchOf: (row) => stringAt(row, "_meta", "x.ai/session", "facets", "branch"),
  capabilities: {},
  // It takes a skills folder only in its own terminal.
  sessionMeta: ({ instructions, skills }) => ({
    rules: [instructions, skillsAsText(skills)].filter(Boolean).join("\n\n"),
  }),
  opensWhereMade: true,
  gate(cwd) {
    const gate = folderGate("grok", cwd)
    if (gate) return { ...gate, refusal: TRUSTS }
    const trust = folderTrust(cwd)
    if (trust !== "trusted" && grokPrograms()) return { holds: "start", trust, refusal: PROGRAMS }
    // Then it would also start servers of a .mcp.json that has no yes, whatever we tell it.
    return folderTrusted(cwd) && !loadsProject(cwd) && agentTrusts("grok", cwd)
      ? { holds: "start", trust: "refused", refusal: SERVERS }
      : null
  },
  subagentOf(meta, from, session) {
    if (from !== session) return from
    const asking = stringAt(meta, "x.ai/requestingSessionId")
    return asking === session ? null : asking
  },
  commands: COMMANDS,
  // It takes text alone.
  steer: (prompt, text, session) =>
    prompt.images.length > 0 ? null : { method: "_x.ai/interject", params: { sessionId: session, text } },
  taken: (answer) => stringAt(answer, "result", "status") === "queued",
  rename: (title, session) => ({ method: "_x.ai/session/rename", params: { sessionId: session, title } }),
  question(method, params) {
    if (method === "_x.ai/ask_user_question") return grokQuestions(params)
    // The same plan comes as `cursor/create_plan` too, which gets no answer here.
    return method === "_x.ai/exit_plan_mode" ? grokPlan(params) : null
  },
  told,
  async account(ask) {
    const usage = await ask(USAGE, {})
    return isRecord(usage) ? accountOf(usage) : null
  },
  async facts(ask, session) {
    const [info, usage] = await Promise.all([ask("_x.ai/session/info", { sessionId: session }), ask(USAGE, {})])
    return [...contextOf(info), ...limitsOf(usage)]
  },
  // Said where a session is read from another folder than its own.
  isAside: (text) => /^\s*This session was started in .+, so it opened there instead of in /.test(text),
  countsAdd: false,
  tool,
  shellFolder: (call) => grokShellFolder(call),
  always({ request, call, facts, cwd, folder }) {
    if (facts.kind === "shell") return shellAlways(facts, cwd, folder)
    const hook = stringAt(request, "_meta", "hookAsk", "hookName")
    if (hook?.includes(ASK_PLUGIN)) return own(call, facts, cwd)
    if (facts.kind === "edit" || facts.kind === "write") return { lasts: "session", subject: EDITS }
    return { lasts: "kept", subject: facts.title }
  },
  approvesAll(method, params, session) {
    if (method !== "_x.ai/sessions/changed") return null
    const row = listAt(params, "upserted").find((one) => at(one, "sessionId") === session)
    const all = at(row, "yolo")
    return typeof all === "boolean" ? all : null
  },
}
