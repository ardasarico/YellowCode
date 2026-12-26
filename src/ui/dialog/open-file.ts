import { existsSync, realpathSync, statSync, type Stats } from "node:fs"
import { homedir } from "node:os"
import { dirname, extname, join } from "node:path"
import { runEditor, userEditor, type UserEditor } from "../../input/editor.ts"
import { log } from "../../log/log.ts"
import type { Editor } from "../../settings/settings-file.ts"
import { settings } from "../../settings/settings.ts"

// On macOS an editor is found by its app and opened by its URL scheme, elsewhere by its command, which takes "path:line"
// after `args`.
type App = { name: string; app: string; scheme: string; commands: string[]; args: string[] }
const APPS: Record<Exclude<Editor, "default" | "system">, App> = {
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

// The user's own editor, when it runs in the terminal.
function terminalEditor(): UserEditor | null {
  const editor = userEditor()
  return editor?.wait === null ? editor : null
}

export function editorName(editor: Editor): string {
  const own = editor === "default" ? terminalEditor() : null
  if (own) return own.name
  return editor === "default" || editor === "system" ? "System default" : APPS[editor].name
}

const commandOf = ({ commands }: App) => commands.find((command) => Bun.which(command) !== null)

const installed = (editor: App) =>
  MAC
    ? existsSync(join("/Applications", editor.app)) || existsSync(join(homedir(), "Applications", editor.app))
    : commandOf(editor) !== undefined

// The user's own editor, the system default and the editors found on this machine; a chosen editor stays listed after it
// is removed.
export function editorChoices(current: Editor): Editor[] {
  return [
    "default",
    ...(terminalEditor() || current === "system" ? (["system"] as const) : []),
    ...(["zed", "vscode", "cursor"] as const).filter((id) => id === current || installed(APPS[id])),
  ]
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

export const openUrl = (url: string) => open([url])

function openIn(editor: App, path: string, line?: number): Promise<boolean> {
  if (MAC) return open([editorUrl(editor.scheme, path, line)])
  const command = commandOf(editor)
  return command ? open([...editor.args, line ? `${path}:${line}` : path], command) : Promise.resolve(false)
}

// As git tells: a text file has no NUL in its first bytes.
async function isText(path: string): Promise<boolean> {
  try {
    return !(await Bun.file(path).slice(0, 8000).bytes()).includes(0)
  } catch {
    return false
  }
}

// What may open with the file's own app. Anything else could run or install something there.
const VIEWED = /\.(?:png|jpe?g|gif|webp|avif|bmp|tiff?|heic|pdf|mp4|m4v|mov|webm|mkv)$/i

async function openAsText(path: string): Promise<boolean> {
  if (MAC) return open(["-t", path])
  // xdg-open goes by the file's type and runs or installs some, so the editor for plain text is started itself.
  try {
    const query = Bun.spawn(["xdg-mime", "query", "default", "text/plain"], { env: process.env, stderr: "ignore" })
    const editor = (await new Response(query.stdout).text()).trim()
    return editor !== "" && (await open([editor, path], "gtk-launch"))
  } catch (error) {
    log.warn("open failed", error)
    return false
  }
}

type Way = { how: "app" | "text" | "shown"; real: string }

// How the system may open a file or folder without ever running it; null for one that is not there.
export async function wayToOpen(path: string): Promise<Way | null> {
  let real: string
  let found: Stats
  try {
    // The real file counts, as `open` follows a link.
    real = realpathSync(path)
    found = statSync(real)
  } catch {
    return null
  }
  const folder = found.isDirectory()
  // On macOS a folder with an extension can be an app or a workflow.
  const safe = folder ? !MAC || extname(real) === "" : (found.mode & 0o111) === 0 && VIEWED.test(real)
  if (safe) return { how: "app", real }
  // What is neither text nor safe is only shown where it is.
  return { how: !folder && (await isText(real)) ? "text" : "shown", real }
}

export async function openPath(path: string): Promise<boolean> {
  const way = await wayToOpen(path)
  if (!way) return false
  if (way.how === "app") return open([way.real])
  if (way.how === "text") return openAsText(way.real)
  return open(MAC ? ["-R", way.real] : [dirname(way.real)])
}

// False when it did not open, or the system's default app was used because the chosen editor could not open it.
export async function openFile(path: string, line?: number): Promise<boolean> {
  const editor = settings.editor
  const own = editor === "default" ? terminalEditor() : null
  if (own && (await isText(path))) return (await runEditor(own, path, line)) !== null
  const app = editor === "default" || editor === "system" ? null : APPS[editor]
  if (app && (await openIn(app, path, line))) return true
  const opened = await openPath(path)
  return opened && app === null
}
