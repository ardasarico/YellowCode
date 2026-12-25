// The user's own MCP servers and programs, kept from running what a folder without a yes holds under their name: npx
// takes a program out of node_modules/.bin of the folder it runs in, python and uvx read files there, and a PATH with
// "./node_modules/.bin" in it finds the project's before the real one.
import { homedir } from "node:os"
import { isAbsolute, resolve } from "node:path"
import type { McpLaunch } from "../agent/agent.ts"
import { realPath } from "../rewind/common.ts"
import { folderTrusted, foldersUp, holdsHome, real, trustRoot } from "./folder.ts"

const under = (path: string, folder: string) => path === folder || path.startsWith(folder === "/" ? "/" : `${folder}/`)

// The project's folders, with everything in them. None in a folder that holds the home folder, or everything would be the
// project's, the user's own too.
export const projectFolders = (cwd: string, home = homedir()): string[] =>
  [...new Set([foldersUp(cwd, home).at(-1) ?? cwd, trustRoot(cwd, home)])].filter(
    (root) => !holdsHome(root, real(home)),
  )

function ofProject(path: string, cwd: string, home: string): boolean {
  // A path that is not there yet can still lead into the project through a link.
  const at = realPath(path) ?? path
  return projectFolders(cwd, home).some((root) => under(at, root))
}

// Where the user's servers run while the folder has no yes: the home folder, or / when that is the folder itself.
export const outsideFolder = (cwd: string, home = homedir()): string =>
  holdsHome(real(cwd), real(home)) ? "/" : real(home)

export const RUNS_HERE = "off · it runs from this folder, which you have not trusted"

type Program = { command: string; cwd?: string }

// The folder a server's program is started in; null for one that runs from the project itself.
export function placeOf({ command, cwd: own }: Program, cwd: string, home = homedir()): string | null {
  if (command.includes("/") && (!isAbsolute(command) || ofProject(command, cwd, home))) return null
  if (own === undefined) return outsideFolder(cwd, home)
  const folder = resolve(cwd, own)
  return ofProject(folder, cwd, home) || (!isAbsolute(own) && holdsHome(real(cwd), real(home))) ? null : folder
}

// A server of a mod or of YellowCode's own, which runs outside the project until the folder has a yes.
export const placeLaunch = (server: McpLaunch, cwd: string, trusted = folderTrusted(cwd)): McpLaunch =>
  trusted || "url" in server || server.cwd !== undefined ? server : { ...server, cwd: outsideFolder(cwd) }

// PATH without what is relative and what is in the project.
export const safePath = (path: string, cwd: string, home = homedir()): string =>
  path
    .split(":")
    .filter((entry) => isAbsolute(entry) && !ofProject(entry, cwd, home))
    .join(":")

const given = process.env["PATH"]

// For every program YellowCode starts from here on, and what those start. Bun looks at this value only where a start
// names its env, so each one does.
export function guardPath(cwd: string): void {
  if (given !== undefined) process.env["PATH"] = folderTrusted(cwd) ? given : safePath(given, cwd)
}
