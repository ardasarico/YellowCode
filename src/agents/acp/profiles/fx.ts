// fx, Vercel's coding agent: `fx acp`. Another `fx`, a viewer for JSON files, has the same name; its versions are far
// past fx's own.
import { isAbsolute } from "node:path"
import type { McpLaunch } from "../../../agent/agent.ts"
import { isRecord, parseJson } from "../../../json.ts"
import { log } from "../../../log/log.ts"
import { identityOf, sameServer } from "../../../mcp/safe-text.ts"
import { skillsAsText } from "../../../skills/skills.ts"
import { oneLine } from "../../../text.ts"
import { folderGate } from "../../../trust/agents.ts"
import { folderTrusted } from "../../../trust/folder.ts"
import type { ModeId } from "../../../agent/ids.ts"
import type { ToolKind } from "../../../agent/tools.ts"
import type { SaidEdit } from "../edits.ts"
import { shellAlways, toolAlways } from "../lasting.ts"
import { AGENT, ALL, ASSISTED } from "../options.ts"
import type { Profile, Wanted } from "../profile.ts"
import { elicitation, type Question } from "../questions.ts"
import { absolute, type Call, type Named } from "../tools.ts"
import { at, listAt, stringAt } from "../wire.ts"
import { fxServers } from "./own-servers.ts"

const KINDS: Record<string, ToolKind> = {
  read_file: "read",
  glob_files: "search",
  grep_files: "search",
  edit_file: "edit",
  write_file: "write",
  shell: "shell",
  web_fetch: "fetch",
  ask_user_question: "question",
}

function tool(call: Call): Named {
  const target = at(call.meta["fx"], "toolCall", "mcp")
  const server = stringAt(target, "server")
  const name = stringAt(target, "tool")
  if (server !== null && name !== null)
    return { name: call.tool ?? `${server}-${name}`, kind: "mcp", mcp: { server, tool: name } }
  const kind = KINDS[call.tool ?? ""]
  // The title says more of any other than its name does.
  return kind ? { name: call.tool, kind } : {}
}

function edit(call: Call, cwd: string): SaidEdit | null {
  const named = stringAt(call.input, "path")
  if (named === null) return null
  const path = absolute(named, cwd)
  if (call.tool === "write_file") {
    const content = stringAt(call.input, "content")
    return content === null ? null : { path, content }
  }
  const from = stringAt(call.input, "old_string")
  const to = stringAt(call.input, "new_string")
  return call.tool === "edit_file" && from !== null && to !== null ? { path, from, to } : null
}

const FILE = /^<path>.*<\/path>\n<content>\n([\s\S]*?)\n?<\/content>/

function shown(text: string, call: Call): string {
  if (call.tool === "read_file") return (FILE.exec(text)?.[1] ?? text).replace(/^\s*\d+\t/gm, "")
  if (call.tool === "shell" || !text.startsWith("{")) return text
  // fx can cut its end off.
  const json = parseJson(/^\{"ok":true,"result":"(?:[^"\\]|\\.)*"/.exec(text)?.[0].concat("}") ?? text)
  if (!json.ok) return text
  const parts = listAt(json.value, "result", "content").flatMap((part) => stringAt(part, "text") ?? [])
  if (parts.length > 0) return parts.join("\n")
  return stringAt(json.value, "error", "message") ?? stringAt(json.value, "result") ?? text
}

// fx only numbers its fields, so the chat shows an answer under the question's text.
const withTitles = (form: Question, fields: unknown): Question => ({
  ...form,
  settle(reply) {
    const { result, outcome } = form.settle(reply)
    if (outcome.status !== "answered") return { result, outcome }
    const answers = Object.entries(outcome.answers).map(([key, value]): [string, string] => [
      stringAt(fields, key, "title") ?? key,
      value,
    ])
    return { result, outcome: { ...outcome, answers: Object.fromEntries(answers) } }
  },
})

const MODES: Record<ModeId, string> = { [AGENT]: "ask", [ASSISTED]: "auto", [ALL]: "full-access" }

const MAX_BYTES = 64 * 1024
const bytes = (text: string) => Buffer.byteLength(text)

function instructionsOf({ instructions, skills }: Wanted): string {
  const text = [instructions, skillsAsText(skills)].filter(Boolean).join("\n\n")
  if (bytes(text) <= MAX_BYTES) return text
  log.warn("fx takes no instructions this long, so the end is left out", { bytes: bytes(text) })
  // Without what is left of a character cut in two.
  return Buffer.from(text)
    .subarray(0, MAX_BYTES)
    .toString("utf8")
    .replace(/\uFFFD+$/, "")
}

// fx has one switch for all of its own servers. They start in the session's folder, where a program found by name can be
// the project's own.
const ownServersOn = (cwd: string, { ownServers }: Wanted) =>
  ownServers && (folderTrusted(cwd) || !fxServers().some(({ program }) => program))

const LOCAL = new Set(["localhost", "127.0.0.1", "[::1]"])

// Why fx cannot take the server. It opens no session at all with one whose address it refuses.
function refused(server: McpLaunch): string | null {
  if (!("url" in server)) return null
  if (server.type === "sse") return `fx can't connect to an SSE server, so ${server.name} is off here.`
  const url = URL.parse(server.url)
  return url?.protocol === "https:" || (url?.protocol === "http:" && LOCAL.has(url.hostname))
    ? null
    : `fx only connects over https, or on this computer, so ${server.name} is off here.`
}

// It takes a program by its full path alone, so any other is found by a shell in the session's folder.
const findable = (server: McpLaunch): McpLaunch =>
  "url" in server || server.cwd !== undefined || isAbsolute(server.command) ? server : { ...server, cwd: "." }

const TRUSTS =
  "You said yes in fx to this project's servers or hooks, so it would run them; it stays off here · /trust changes it"

export const FX: Profile = {
  id: "fx",
  name: "fx",
  shortName: "fx",
  binary: "fx",
  minimum: "0.0.21",
  version: (printed) => /^(?:fx )?v?(0\.\d+\.\d+(?:-[\w.]+)?)$/.exec(printed.trim())?.[1] ?? null,
  signIn: "fx login",
  noLimits: true,
  limitsReset: false,
  switches: true,
  modes: [AGENT, ASSISTED, ALL],
  modeNames: Object.fromEntries(Object.entries(MODES).map(([ours, theirs]) => [theirs, ours])),
  modeAtStart: true,
  launch(cwd, wanted) {
    const own = wanted.ownServers ? fxServers() : []
    const held = wanted.servers.flatMap((server) => {
      const problem = refused(server)
      return problem === null ? [] : [{ name: server.name, problem }]
    })
    const servers = wanted.servers.filter((server) => refused(server) === null)
    const given = new Map(servers.map((server) => [server.name, server]))
    return {
      // Without one fx starts in the user's own mode, which can let everything run.
      args: ["acp", "--permission-mode", MODES[wanted.mode ?? AGENT] ?? "ask"],
      env: {},
      servers: servers.map(findable),
      held,
      // Of two with one name fx takes the one it is handed.
      replaced: own.flatMap(({ name, identity }) => {
        const server = given.get(name)
        if (!server) return []
        const ours = identityOf(server)
        const alike = ours && identity ? sameServer(ours, identity) : null
        return [{ name, different: alike === null ? null : !alike }]
      }),
      off: ownServersOn(cwd, wanted) ? [] : own.map(({ name }) => name).filter((name) => !given.has(name)),
    }
  },
  capabilities: { elicitation: { form: {} } },
  sessionMeta(cwd, wanted, made) {
    const text = made ? instructionsOf(wanted) : ""
    return {
      fx: {
        profileMcpServers: ownServersOn(cwd, wanted),
        ...(text.trim() === "" ? {} : { systemPrompt: [{ type: "text", text }] }),
      },
    }
  },
  movesWhereOpened: true,
  gate(cwd) {
    const gate = folderGate("fx", cwd)
    return gate && { ...gate, refusal: TRUSTS }
  },
  // A subagent's work is not told, only its asks and its report, both in the session's own name.
  subagentOf: () => null,
  // It names the images at the end.
  sent: (text) => text.replace(/(?:(?:^|\n)\[Image #\d+\])+$/, ""),
  commands: new Set(["compact", "rename"]),
  // It takes text alone, and answers as the turn ends.
  steer: (prompt, text, session) =>
    prompt.images.length > 0 || bytes(text) > MAX_BYTES
      ? null
      : {
          method: "session/prompt",
          params: { sessionId: session, prompt: [{ type: "text", text }], _meta: { fx: { steer: true } } },
        },
  taken: () => false,
  took: ({ update, meta }) =>
    update?.sessionUpdate === "user_message_chunk" && at(meta["fx"], "steering") !== undefined
      ? (update.content.text ?? "")
      : null,
  rename: (title) => ({ command: `/rename ${oneLine(title)}` }),
  question(method, params) {
    if (method !== "elicitation/create") return null
    const message = (stringAt(params, "message") ?? "").replace(/^fx asks: /, "")
    const form = elicitation(isRecord(params) ? { ...params, message } : params, "fx")
    return "now" in form ? form : withTitles(form, at(params, "requestedSchema", "properties"))
  },
  told: () => [],
  isAside: () => false,
  countsAdd: false,
  tool,
  edit,
  shown,
  outputAdds: true,
  // fx's own lasting yes holds for a command in every folder, and for every file of the project, .git/hooks among them.
  always({ call, facts, cwd, folder }) {
    // Run by another shell the same line can do something else.
    if (facts.kind === "shell") return at(call.input, "shell") === undefined ? shellAlways(facts, cwd, folder) : null
    return facts.mcp || facts.kind === "edit" || facts.kind === "write" ? toolAlways(call, facts, cwd) : null
  },
  approvesAll: () => null,
}
