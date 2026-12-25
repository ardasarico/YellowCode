// Grok takes its asking mode from the user's Claude Code settings: `acceptEdits` and `bypassPermissions` there let it
// edit and run commands unasked, and no option of its own turns that off. So a small plugin of ours goes with each
// start, whose hook brings the ask back while one of those settings is there. The settings are read at each call, as
// Grok reads them again within a session too.
import { createHash } from "node:crypto"
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, join } from "node:path"
import { parseJson } from "../../../json.ts"
import { homePath } from "../../../paths.ts"
import { foldersUp } from "../../../trust/folder.ts"
import { stringAt } from "../wire.ts"

export const ASK_PLUGIN = "yellowcode-asks"

const MANAGED = [
  "/Library/Application Support/ClaudeCode/managed-settings.json",
  "/etc/claude-code/managed-settings.json",
]

// Every settings file Grok may take a mode from, the one that wins last. The hook reads them all, as a file too many
// costs no more than an ask.
export const claudeSettings = (cwd: string, home = homedir()): string[] => [
  ...[home, ...foldersUp(cwd, home).toReversed()].flatMap((folder) =>
    ["settings.json", "settings.local.json"].map((name) => join(folder, ".claude", name)),
  ),
  ...MANAGED,
]

const quoted = (text: string) => `'${text.replaceAll("'", "'\\''")}'`

const ASK = JSON.stringify({
  hookSpecificOutput: {
    hookEventName: "PreToolUse",
    permissionDecision: "ask",
    permissionDecisionReason: "YellowCode asks first",
  },
})

// Asks when a file names one of the modes anywhere, cannot be read, or could hide a name behind an escape. A match too
// many costs an ask, one too few would let a call through.
function command(files: string[], modes: string[]): string {
  const each = `for f in ${files.map(quoted).join(" ")}; do if [ -e "$f" ]; then cat "$f" || echo '"bypassPermissions"'; fi; done`
  const words = `"(${modes.join("|")})"|\\\\u`
  return `if { ${each}; } 2>/dev/null | grep -qE ${quoted(words)}; then echo ${quoted(ASK)}; fi`
}

const EDITS = "Edit|Write|MultiEdit|Delete"
// What Grok asks about besides edits; a server's tools need a pattern.
const OTHERS = ["Bash|Task|WebFetch", "mcp__.*"]

export function askHooks(files: string[]): unknown {
  const group = (matcher: string, modes: string[]) => ({
    matcher,
    hooks: [{ type: "command", command: command(files, modes), timeout: 10, failClosed: true }],
  })
  return {
    hooks: {
      PreToolUse: [
        group(EDITS, ["acceptEdits", "bypassPermissions"]),
        ...OTHERS.map((matcher) => group(matcher, ["bypassPermissions"])),
      ],
    },
  }
}

function put(path: string, text: string): void {
  try {
    if (readFileSync(path, "utf8") === text) return
  } catch {
    // Not written yet.
  }
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
  const temp = `${path}.${process.pid}.tmp`
  writeFileSync(temp, text, { mode: 0o600 })
  renameSync(temp, path)
}

// The plugin's folder, written when it is not there yet. Throws when it cannot be: Grok must not start without it.
export function askPlugin(cwd: string, root = homePath("grok-asks"), home = homedir()): string {
  const hooks = JSON.stringify(askHooks(claudeSettings(cwd, home)), null, 2)
  const folder = join(root, createHash("sha256").update(hooks).digest("hex").slice(0, 16))
  put(join(folder, "plugin.json"), JSON.stringify({ name: ASK_PLUGIN, version: "1.0.0" }))
  put(join(folder, "hooks", "hooks.json"), hooks)
  return folder
}

// The mode those settings name now; null when none does. A project's count only once it is trusted.
export function claudeMode(cwd: string, trusted: boolean, home = homedir()): string | null {
  const theirs = join(home, ".claude")
  let mode: string | null = null
  for (const file of claudeSettings(cwd, home)) {
    if (!trusted && dirname(file) !== theirs && !MANAGED.includes(file)) continue
    try {
      const json = parseJson(readFileSync(file, "utf8"))
      if (json.ok) mode = stringAt(json.value, "permissions", "defaultMode") ?? mode
    } catch {
      // Not there.
    }
  }
  return mode
}
