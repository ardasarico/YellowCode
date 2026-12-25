// The user's answer about the folder, for one app-server: it wins over Codex's config.toml and nothing is written there.
// Without it, a thread that starts with a sandbox marks the folder trusted in config.toml.
import { folderTrusted, trustFolders } from "../../trust/folder.ts"

// A TOML string takes JSON's escapes, and no bare DEL.
const quoted = (text: string) => JSON.stringify(text).replaceAll("\x7f", "\\u007f")

// As one table: Codex ignores `projects."<path>".trust_level` for a path with a dot in it, without a word.
export function trustArgs(cwd: string, trusted = folderTrusted(cwd)): string[] {
  const entries = trustFolders(cwd).map(
    ({ folder, covered }) => `${quoted(folder)}={trust_level="${trusted && covered ? "trusted" : "untrusted"}"}`,
  )
  return ["-c", `projects={${entries.join(",")}}`]
}
