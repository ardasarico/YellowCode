// Lasting yeses YellowCode keeps itself, where the agent's own would cover more than what was asked about.
import { realPath } from "../../files.ts"
import type { Always } from "./profile.ts"
import { absolute, type Call, type Facts, pathsOf } from "./tools.ts"

export const EDITS = "file changes here"
const hidden = (path: string) => path.split("/").some((part) => part.startsWith("."))

// A yes to a command holds for the line in the folder it runs in. None for a folder outside of the project, or one
// nothing tells.
export function shellAlways({ command }: Facts, cwd: string, folder: string | null): Always | null {
  const root = realPath(cwd)
  const inside = folder === null ? null : realPath(folder)
  if (command === null || root === null || inside === null || (inside !== root && !inside.startsWith(`${root}/`)))
    return null
  const subject = inside === root ? command : `${command} in ${inside.slice(root.length + 1)}`
  return { lasts: "session", subject, key: `shell ${JSON.stringify([inside, command])}` }
}

// A yes to a server's tool, or to file changes. Files outside of the project, and those that set up tools, such as
// .git/hooks, are asked about each time.
export function toolAlways(call: Call, facts: Facts, cwd: string): Always | null {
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
