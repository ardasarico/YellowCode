// Grok Build: `grok agent stdio`, the CLI that was Cursor's. An older `grok` is another program.
import { loadShared } from "../../../mcp/trust.ts"
import { agentTrusts, folderGate } from "../../../trust/agents.ts"
import { folderTrusted } from "../../../trust/folder.ts"
import type { ToolKind } from "../../../agent/tools.ts"
import { realPath } from "../../../rewind/common.ts"
import type { Always, Profile } from "../profile.ts"
import { absolute, type Call, type Facts, type Named, pathsOf } from "../tools.ts"
import { at, listAt, stringAt } from "../wire.ts"
import { ASK_PLUGIN, askPlugin, refusesUnasked } from "./grok-asks.ts"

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
  if (target !== null) {
    const split = target.indexOf("__")
    if (split > 0)
      return { name: target, kind: "mcp", mcp: { server: target.slice(0, split), tool: target.slice(split + 2) } }
  }
  const type = stringAt(call.input, "subagent_type")
  if (type !== null) {
    const task = stringAt(call.input, "description") ?? ""
    const prompt = stringAt(call.input, "prompt") ?? ""
    const agent = { name: task || type, task, prompt, type, model: stringAt(call.input, "model") ?? "" }
    return { name: name ?? "spawn_subagent", kind: "agent", agent }
  }
  const known = name ?? (KINDS[call.title] ? call.title : null)
  return known === null ? {} : { name: known, ...(KINDS[known] ? { kind: KINDS[known] } : {}) }
}

// Its `.mcp.json` servers Grok starts itself, so with a file the user has not said yes to nothing of the project loads.
function loadsProject(cwd: string): boolean {
  if (!folderTrusted(cwd)) return false
  const { trust } = loadShared(cwd)
  return trust === null || trust === "trusted"
}

const EDITS = "file changes here"
const hidden = (path: string) => path.split("/").some((part) => part.startsWith("."))

// A yes to "always" where Grok asks because of our hook: it would ask again, so YellowCode keeps it. Files outside of
// the project, and those that set up tools, such as .git/hooks, are asked about each time.
function own(call: Call, facts: Facts, cwd: string): Always | null {
  if (facts.kind === "shell") {
    const command = facts.command ?? ""
    return { lasts: "session", subject: command, key: `shell ${command}` }
  }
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

const NO_SERVERS = "Grok leaves this project's files off, as its .mcp.json has no yes · /trust changes it"
const TRUSTS =
  "Grok's own list trusts this folder, so it would run this project's hooks and servers; it stays off here · /trust changes it"
const SERVERS =
  "Grok would start this project's .mcp.json servers by itself, and they have no yes; it stays off here · /trust changes it"

export const GROK: Profile = {
  id: "grok",
  name: "Grok Build",
  shortName: "Grok",
  binary: "grok",
  minimum: "2.0.25",
  version: (printed) => /^(?:grok )?v?(\d+\.\d+\.\d+(?:-[\w.]+)?)/i.exec(printed.trim())?.[1] ?? null,
  signIn: "grok login",
  launch(cwd) {
    const loads = loadsProject(cwd)
    return {
      // Its own saved mode would let it run everything; the user's Claude settings are the plugin's part.
      args: ["--permission-mode", "default", "agent", "--no-leader", "--plugin-dir", askPlugin(cwd), "stdio"],
      env: {
        GROK_AUTO_PERMISSION_MODE: "0",
        GROK_FOLDER_TRUST: loads ? "0" : "1",
        // Its question tool has no dialog here yet; without the tool the model asks in its answer.
        GROK_ASK_USER_QUESTION: "0",
      },
      ...(folderTrusted(cwd) && !loads ? { notice: NO_SERVERS } : {}),
      ...(refusesUnasked(cwd)
        ? {
            mode: {
              id: "dont-ask",
              label: "don't ask",
              description: "Grok refuses what it would ask about, as your Claude Code settings say dontAsk",
              kind: "other" as const,
            },
          }
        : {}),
    }
  },
  capabilities: {},
  startsProjectServers: true,
  sessionMeta: (instructions) => ({ rules: instructions }),
  gate(cwd) {
    const gate = folderGate("grok", cwd)
    if (gate) return { ...gate, refusal: TRUSTS }
    // Then it would also start servers of a .mcp.json that has no yes, whatever we tell it.
    return folderTrusted(cwd) && !loadsProject(cwd) && agentTrusts("grok", cwd)
      ? { holds: "start", trust: "refused", refusal: SERVERS }
      : null
  },
  ofSubagent(meta, session) {
    const from = stringAt(meta, "x.ai/requestingSessionId")
    return from !== null && from !== session
  },
  isAside: () => false,
  countsAdd: false,
  tool,
  always({ request, call, facts, cwd }) {
    const hook = stringAt(request, "_meta", "hookAsk", "hookName")
    if (hook?.includes(ASK_PLUGIN)) return own(call, facts, cwd)
    // Its label says "bash commands"; what it saves is this line, for this project.
    if (facts.kind === "shell") return { lasts: "project", subject: facts.command ?? "" }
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
