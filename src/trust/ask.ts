// The question about a folder the user has not answered for yet. Its yes also covers the servers of the project's
// .mcp.json as they are listed here.
import { existsSync, readdirSync } from "node:fs"
import { join } from "node:path"
import { type Ask, type AskLine, onceOption } from "../agent/ask.ts"
import { trustLines } from "../mcp/handover.ts"
import type { McpFile } from "../mcp/servers.ts"
import { tildePath } from "../rewind/common.ts"
import { shownText } from "../ui/format.ts"
import { foldersUp } from "./folder.ts"

// What the providers and YellowCode load from a project, one of each first, since a short terminal cuts the list. Named
// when it is there, never read.
const LOADED = [
  ".claude/settings.json",
  ".codex/config.toml",
  "opencode.json",
  "opencode.jsonc",
  ".opencode",
  ".pi",
  ".github/hooks",
  ".grok",
  ".yellowcode/agents",
  ".agents/skills",
  ".github/copilot",
  ".github/mcp.json",
  ".cursor",
  ".codex/hooks.json",
  ".claude/settings.local.json",
  ".claude/skills",
  ".claude/commands",
  ".claude/agents",
]

function holds(path: string): boolean {
  try {
    return readdirSync(path).length > 0
  } catch {
    return existsSync(path)
  }
}

// The names found in the session's folder or one above it in the project.
export const foundIn = (cwd: string): string[] =>
  LOADED.filter((name) => foldersUp(cwd).some((folder) => holds(join(folder, name))))

const PREFIX = "folder-trust-"

const line = (text: string): AskLine => ({ text, warn: false })
// Left out in a short terminal, so the folder and what is in it show before the servers.
const gap: AskLine = { text: "", warn: false, whenWhole: true }

// `project`: the .mcp.json whose servers a yes also covers. Esc closes it unanswered.
export function folderAsk(id: string, root: string, found: string[], project: McpFile | null): Ask {
  const count = Object.keys(project?.servers ?? {}).length
  const lines = [
    line(shownText(tildePath(root))),
    gap,
    line(
      "Projects can run commands on your computer through hooks, plugins, MCP servers and agent files. They stay off, for every provider, until you say yes.",
    ),
    ...(found.length > 0 ? [gap, line(`Found here: ${found.join(" · ")}`)] : []),
    ...(project && count > 0
      ? [
          gap,
          line(`.mcp.json adds ${count} ${count === 1 ? "server" : "servers"} to every provider:`),
          gap,
          ...trustLines(project),
        ]
      : []),
  ]
  return {
    id: `${PREFIX}${id}`,
    kind: "permission",
    call: null,
    tool: { name: "folder", kind: "other", mcp: null },
    title: "Do you trust this folder?",
    input: null,
    target: lines.map((row) => row.text).join("\n"),
    preview: { type: "lines", lines },
    writes: [],
    detail: "",
    reason: "",
    options: [
      onceOption("yes", "allow", "Yes, use this project's files"),
      { ...onceOption("no", "deny", "No, keep them off"), lasts: "project" },
    ],
    questions: null,
    plan: null,
    defaultNo: false,
    safety: false,
    by: null,
    own: null,
    escCloses: true,
  }
}

export const folderOf = (askId: string): string | null => (askId.startsWith(PREFIX) ? askId.slice(PREFIX.length) : null)
