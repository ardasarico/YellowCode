import { existsSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { log } from "../../log/log.ts"
import type { Editor } from "../../session/settings-file.ts"
import { settings } from "../../session/settings.ts"

// On macOS an editor is found by its app and opened by its URL scheme, elsewhere by its command, which takes "path:line"
// after `args`.
type App = { name: string; app: string; scheme: string; commands: string[]; args: string[] }
const APPS: Record<Exclude<Editor, "default">, App> = {
  zed: { name: "Zed", app: "Zed.app", scheme: "zed", commands: ["zed", "zeditor"], args: [] },
  vscode: {
    name: "VS Code",
    app: "Visual Studio Code.app",
    scheme: "vscode",
    commands: ["code"],
    args: ["--goto"],
  },
  cursor: { name: "Cursor", app: "Cursor.app", scheme: "cursor", commands: ["cursor"], args: ["--goto"] },
}
const MAC = process.platform === "darwin"

export const editorName = (editor: Editor) => (editor === "default" ? "System default" : APPS[editor].name)

const commandOf = ({ commands }: App) => commands.find((command) => Bun.which(command) !== null)

const installed = (editor: App) =>
  MAC
    ? existsSync(join("/Applications", editor.app)) || existsSync(join(homedir(), "Applications", editor.app))
    : commandOf(editor) !== undefined

// System default plus the editors found on this machine; a chosen editor stays listed after it is removed.
export function editorChoices(current: Editor): Editor[] {
  return ["default", ...(["zed", "vscode", "cursor"] as const).filter((id) => id === current || installed(APPS[id]))]
}

// Each path segment is escaped, so a space, "#" or "?" in a name stays part of the path.
export const editorUrl = (scheme: string, path: string, line?: number) =>
  `${scheme}://file${path.split("/").map(encodeURIComponent).join("/")}${line ? `:${line}` : ""}`

const OPENER = MAC ? "open" : "xdg-open"

async function open(args: string[], command = OPENER): Promise<boolean> {
  try {
    const child = Bun.spawn([command, ...args], { env: process.env, stdout: "ignore", stderr: "pipe" })
    if ((await child.exited) === 0) return true
    log.warn("open failed", await new Response(child.stderr).text())
  } catch (error) {
    log.warn("open failed", error)
  }
  return false
}

export const openPath = (path: string) => open([path])
export const openUrl = (url: string) => open([url])

function openIn(editor: App, path: string, line?: number): Promise<boolean> {
  if (MAC) return open([editorUrl(editor.scheme, path, line)])
  const command = commandOf(editor)
  return command ? open([...editor.args, line ? `${path}:${line}` : path], command) : Promise.resolve(false)
}

// False when it did not open, or the default app was used because the chosen editor could not open it.
export async function openFile(path: string, line?: number): Promise<boolean> {
  const editor = settings.editor
  if (editor !== "default" && (await openIn(APPS[editor], path, line))) return true
  // A file no app claims, such as settings.json.bak, opens in the default text editor.
  const opened = (await open([path])) || (MAC && (await open(["-t", path])))
  return opened && editor === "default"
}
