// The terminal while the app runs: the renderer with what the UI hangs on it, the errors that would write over the
// screen, and the colours.
import { errorText } from "../errors.ts"
import { blameMod } from "../mods/mods.ts"
import { log } from "../log/log.ts"
import { type CliRenderer, createCliRenderer, CliRenderEvents } from "@opentui/core"
import { readTerminal } from "../theme/palette.ts"
import { setTerminal, startTheme, theme } from "../theme/theme.ts"
import { takesResume } from "../program-resume.ts"
import { watchFocus } from "./attention.ts"
import { watchImages } from "./images.ts"
import { setEditorHost } from "../input/editor.ts"
import { terminalProblem } from "./terminal-check.tsx"
import { invertQueued } from "./invert.ts"
import { extendTextFields } from "./text-fields.ts"
import { noteKey } from "./ask/typing.ts"
import { createRoot, createEffect } from "solid-js"
import { settings } from "../settings/settings.ts"
import { controlProblem, setControlProblem } from "../session/problem.ts"

// Longer than OpenTUI gives the terminal to take an image as a file.
const PROBE_WAIT_MS = 5000

// Where the terminal takes no file, as over SSH, a picture goes through the terminal compressed rather than raw.
function compressUnlessFiles(renderer: CliRenderer): void {
  if (renderer.isDestroyed) return
  const { fileState } = renderer.kittyImageTransportStatus
  if (fileState === "unsupported" || fileState === "timeout" || fileState === "io-error")
    renderer.kittyImageTransport = "zlib"
}

const NOTICE = "Something went wrong · /report copies details for a bug report"
const reported = new Set<string>()

function reportProblem(error: unknown): void {
  try {
    const message = errorText(error)
    if (reported.has(message)) return
    reported.add(message)
    const notice = { text: NOTICE }
    setControlProblem(notice)
    setTimeout(() => {
      if (controlProblem() === notice) setControlProblem(null)
    }, 5000).unref()
  } catch {}
}

// The renderer's own handlers and Node's warning printer write to the terminal, so ours replace them.
function catchErrors(): void {
  process.removeAllListeners("uncaughtException")
  process.removeAllListeners("unhandledRejection")
  process.removeAllListeners("warning")
  process.on("uncaughtException", (error) => {
    if (blameMod(error)) return
    log.error("uncaught exception", error)
    reportProblem(error)
  })
  process.on("unhandledRejection", (reason) => {
    if (blameMod(reason)) return
    log.error("unhandled rejection", reason)
    reportProblem(reason)
  })
  process.on("warning", (warning) => log.warn("process warning", warning))
}

async function applyTerminal(renderer: CliRenderer): Promise<void> {
  const look = await readTerminal(renderer)
  // A terminal that answers palette queries supports truecolor in practice, so that stands in until capabilities arrive.
  const rgb = renderer.capabilities?.rgb ?? look.tints !== null
  log.info("terminal", { tints: look.tints !== null, dark: look.dark, rgb })
  setTerminal({ ...look, rgb })
}

// `checked`: what the terminal lacks, told a moment later; null when it is not asked. `onFocus`: the user came back.
export async function openScreen({ skipCheck, onFocus }: { skipCheck: boolean; onFocus: () => void }) {
  const renderer = await createCliRenderer({
    exitOnCtrlC: false,
    consoleMode: "disabled",
    openConsoleOnError: false,
    // A click would otherwise focus the chat's scrollbox and take the keys from the prompt.
    autoFocus: false,
    // OpenTUI sends an image again whenever an image above it scrolls in or out; a file path is cheap to send again.
    kittyImageTransport: "file",
  })
  // OpenTUI reports a failed frame with console.error, which would print over the screen.
  /* oxlint-disable no-console */
  console.error = (...parts: unknown[]) => log.error("console", parts.map(String).join(" "))
  console.warn = (...parts: unknown[]) => log.warn("console", parts.map(String).join(" "))
  /* oxlint-enable no-console */
  extendTextFields(renderer)
  takesResume(renderer)
  watchFocus(renderer)
  watchImages(renderer)
  setTimeout(() => compressUnlessFiles(renderer), PROBE_WAIT_MS).unref()
  setEditorHost(renderer)
  const checked = skipCheck ? null : terminalProblem(renderer)
  renderer.addPostProcessFn(invertQueued)
  renderer.keyInput.on("keypress", noteKey)

  catchErrors()
  await applyTerminal(renderer)
  startTheme(renderer.nativeScene, settings.theme)
  // OpenTUI clears its palette cache before it reports a light/dark switch, so the same read picks up the new colors.
  renderer.on(CliRenderEvents.THEME_MODE, () => void applyTerminal(renderer))
  // A palette changed in the same light or dark mode reports nothing, so it is read again when the user comes back.
  renderer.on(CliRenderEvents.FOCUS, () => {
    renderer.clearPaletteCache()
    void applyTerminal(renderer)
    onFocus()
  })
  // OpenTUI catches what a mouse handler or the drawing of a frame throws. One from a mod's own element turns that mod off;
  // a frame that fails is not shown, so the mod's element has to go for the next one to be.
  renderer.on(CliRenderEvents.HANDLER_ERROR, ({ error, event }: { error: unknown; event: { target?: unknown } }) => {
    if (!blameMod(error, event.target)) log.error("a mouse handler failed", error)
  })
  renderer.on(CliRenderEvents.RENDER_ERROR, ({ error, renderable }: { error: unknown; renderable?: unknown }) => {
    if (blameMod(error, renderable)) renderer.requestRender()
    else log.error("a frame failed", error)
  })
  // The themes' selection colour is also that of their bands and tiles; the frame colour stands out on all of them.
  createRoot(() => createEffect(() => renderer.setSelectionColors(theme.frame, theme.text)))
  return { renderer, checked }
}
