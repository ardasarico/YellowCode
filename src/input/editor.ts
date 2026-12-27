import type { CliRenderer } from "@opentui/core"
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { basename, join } from "node:path"
import { createSignal } from "solid-js"
import { log } from "../log/log.ts"
import { removedOnExit } from "../temp-files.ts"
import { type Draft, normalizePaste, type PlacedChip, chipLabel } from "./draft.ts"

// `name`: "vim" for `/usr/bin/vim -u NONE`. `wait`: what makes an editor with a window of its own return only when the
// file is closed there; null for one that runs in the terminal.
export type UserEditor = { command: string; name: string; wait: string | null }

// The editors with a window, and that option. One that is not here is taken as a terminal one, as git does.
const WINDOWED: Record<string, string> = {
  code: "--wait",
  "code-insiders": "--wait",
  codium: "--wait",
  cursor: "--wait",
  windsurf: "--wait",
  zed: "--wait",
  zeditor: "--wait",
  subl: "--wait",
  atom: "--wait",
  mate: "--wait",
  bbedit: "--wait",
  gedit: "--wait",
  xed: "--wait",
  "gnome-text-editor": "--standalone",
  kate: "--block",
  gvim: "-f",
  mvim: "-f",
  idea: "--wait",
  webstorm: "--wait",
  pycharm: "--wait",
  goland: "--wait",
  open: "-W",
}
const WAITS = /(^|\s)(--wait|-w|--block|-b|--nofork|-f|--standalone|-W)(\s|$)/
const PLUS_LINE = /^(n?vim?|view|nano|pico|emacs|emacsclient|micro|kak|joe|jed|ne|mg)$/
const COLON_LINE = /^(hx|helix)$/

// $VISUAL, then $EDITOR. They hold a shell command, such as `code --wait` or `emacsclient -a ''`.
export function userEditor(env: Record<string, string | undefined> = process.env): UserEditor | null {
  const command = env["VISUAL"]?.trim() || env["EDITOR"]?.trim()
  if (!command) return null
  const program = command.split(/\s+/).find((word) => !/^\w+=/.test(word)) ?? command
  const name = basename(program.replaceAll(/["']/g, ""))
  return { command, name, wait: WINDOWED[name] ?? null }
}

export function editorArgs({ command, name, wait }: UserEditor, file: string, line?: number): string[] {
  const full = wait !== null && !WAITS.test(command) ? `${command} ${wait}` : command
  const place = !line
    ? [file]
    : PLUS_LINE.test(name)
      ? [`+${line}`, file]
      : [COLON_LINE.test(name) ? `${file}:${line}` : file]
  return ["sh", "-c", `${full} "$@"`, full, ...place]
}

type Host = Pick<CliRenderer, "suspend" | "resume" | "kittyImageTransport">
let host: Host | undefined
export const setEditorHost = (renderer: Host) => (host = renderer)

// A terminal editor has the screen; nothing of YellowCode's may be written to it.
const [editorOpen, setEditorOpen] = createSignal(false)
export { editorOpen }

let child: Bun.Subprocess | undefined
let stopped = false
process.on("exit", () => child?.kill())

// The editor's exit code once the file is closed; null when it could not start.
export async function runEditor(editor: UserEditor, file: string, line?: number): Promise<number | null> {
  const takesScreen = editor.wait === null
  if (!host || child || editorOpen()) return null
  if (takesScreen) {
    setEditorOpen(true)
    await host.suspend()
  }
  const io = takesScreen ? "inherit" : "ignore"
  stopped = false
  try {
    child = Bun.spawn(editorArgs(editor, file, line), { env: process.env, stdin: io, stdout: io, stderr: io })
    const code = await child.exited
    // What the shell gives for a command it does not find or cannot run.
    return code === 126 || code === 127 ? null : code
  } catch (error) {
    log.warn("the editor did not start", error)
    return null
  } finally {
    child = undefined
    if (takesScreen) {
      await host.resume()
      // OpenTUI drops the file transport for good on suspend, and would send every picture raw from here on.
      host.kittyImageTransport = "zlib"
      setEditorOpen(false)
    }
  }
}

// Ends the wait for an editor with a window.
export function stopWaiting(): void {
  stopped = true
  child?.kill()
}

// The draft with the edited text. A chip goes on where its label still is, and is gone with it.
export function editedDraft(before: Draft, edited: string): Draft {
  const text = normalizePaste(edited).replace(/\n+$/, "")
  const chips: PlacedChip[] = []
  for (const { chip } of before.chips) {
    const label = chipLabel(chip)
    const start = text.indexOf(label)
    if (start >= 0) chips.push({ start, end: start + label.length, chip })
  }
  return { ...before, text, chips: chips.toSorted((a, b) => a.start - b.start) }
}

// An editor YellowCode does not know that is back this soon, with nothing changed, most likely opened a window.
const AT_ONCE_MS = 700
const known = ({ name }: UserEditor) => PLUS_LINE.test(name) || COLON_LINE.test(name)

// Lets the user change a text in their editor; `what` names it. `problem` says why it stays as it is.
export async function editText(
  editor: UserEditor,
  before: string,
  what: "prompt" | "plan",
): Promise<{ text: string } | { problem: string }> {
  const folder = mkdtempSync(join(tmpdir(), `yellowcode-prompt-${process.pid}-`))
  const remove = removedOnExit(folder)
  try {
    const file = join(folder, `${what}.md`)
    writeFileSync(file, before, { mode: 0o600 })
    const start = performance.now()
    const code = await runEditor(editor, file)
    if (stopped) return { problem: `Stopped waiting for ${editor.name}, the ${what} is unchanged` }
    if (code === null) return { problem: `Couldn't start ${editor.name}, see $VISUAL and $EDITOR` }
    if (code !== 0) return { problem: `${editor.name} ended with an error, the ${what} is unchanged` }
    const text = readFileSync(file, "utf8")
    if (text === before && !known(editor) && performance.now() - start < AT_ONCE_MS)
      return { problem: `${editor.name} returned at once. Add its option to wait for the file to $VISUAL` }
    return { text }
  } finally {
    remove()
  }
}

// The same for a draft. A string says why it stays as it is.
export async function editDraft(editor: UserEditor, draft: Draft): Promise<Draft | string> {
  const result = await editText(editor, draft.text, "prompt")
  return "text" in result ? editedDraft(draft, result.text) : result.problem
}
