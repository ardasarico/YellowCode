import { CliRenderEvents, type CliRenderer } from "@opentui/core"
import { createEffect, createMemo, createSignal, on, onCleanup, type Accessor } from "solid-js"
import { editorOpen } from "../input/editor.ts"
import { log } from "../log/log.ts"
import type { NotificationSetting } from "../settings/settings-file.ts"
import type { Session } from "../session/types.ts"
import { asksQuestions, pendingAsk } from "./ask/ask-surface.tsx"

const BELL_WAIT_MS = 500

export type Attention =
  | { state: "idle" | "working"; id: null }
  | { state: "done"; id: string }
  | { state: "error"; id: string; error: string }
  | { state: "blocked"; id: string; kind: "permission" | "question"; tool: string }

export function attentionState(session: Session): Attention {
  const ask = pendingAsk(session)
  if (ask) {
    return { state: "blocked", id: ask.id, kind: asksQuestions(ask) ? "question" : "permission", tool: ask.displayName }
  }
  if (session.status === "running") return { state: "working", id: null }
  for (let index = session.items.length - 1; index >= 0; index--) {
    const item = session.byId[session.items[index] ?? ""]
    if (item?.kind === "system" && item.level === "error") return { state: "error", id: item.id, error: item.text }
    if (item?.kind !== "turn-end") continue
    if (item.error !== null) return { state: "error", id: item.id, error: item.error }
    // A turn the agent started itself (a background task's end) is not the user's answer, so it does not say done.
    if (item.by === "agent") return { state: "idle", id: null }
    return { state: "done", id: item.id }
  }
  return { state: "idle", id: null }
}

// `agent` is the agent's short name.
function attentionMessage(attention: Attention, agent: string): string | null {
  if (attention.state === "blocked")
    return attention.kind === "question" ? `${agent} has a question` : `Permission needed: ${attention.tool}`
  if (attention.state === "done") return "Done"
  if (attention.state === "error") return `Error: ${attention.error.split("\n")[0]}`
  return null
}

export function notification(attention: Attention, level: NotificationSetting, agent: string): string | null {
  if (level === "off") return null
  if (level === "waiting" && attention.state === "done") return null
  return attentionMessage(attention, agent)
}

// Between two frames, so the byte does not land inside what the renderer writes.
function ringBell(renderer: CliRenderer): void {
  const frame = editorOpen() ? Promise.resolve() : Promise.race([renderer.idle(), Bun.sleep(BELL_WAIT_MS)])
  void frame.then(() => process.stdout.write("\x07"))
}

// Whether the terminal has focus, watched from the renderer's start: Ghostty reports focus-out as soon as focus
// tracking is on, before the app is drawn.
const [terminalFocused, setTerminalFocused] = createSignal(true)

export { terminalFocused }

// tmux says it tells the focus, but does so only with its option on, which it is not by default.
let silentTmux = false

async function tmuxTellsFocus(): Promise<boolean> {
  try {
    const child = Bun.spawn(["tmux", "show-options", "-sv", "focus-events"], { stderr: "ignore", timeout: 2000 })
    return (await new Response(child.stdout).text()).trim() === "on"
  } catch (error) {
    log.warn("tmux did not say whether it tells the focus", String(error))
    return false
  }
}

export function watchFocus(renderer: CliRenderer): void {
  // OpenTUI keeps the last reported focus in a private field (null until one came) and offers no getter for it.
  if (Reflect.get(renderer, "_terminalFocusState") === false) setTerminalFocused(false)
  renderer.on(CliRenderEvents.FOCUS, () => setTerminalFocused(true))
  renderer.on(CliRenderEvents.BLUR, () => setTerminalFocused(false))
  if (process.env["TMUX"]) void tmuxTellsFocus().then((tells) => (silentTmux = !tells))
}

// Whether the user is somewhere else. A terminal that does not tell its focus counts as left alone.
export const userAway = (renderer: CliRenderer): boolean =>
  editorOpen() || silentTmux || renderer.capabilities?.focus_tracking === false || !terminalFocused()

export function useAttention(
  renderer: CliRenderer,
  session: () => Session,
  level: () => NotificationSetting,
  agent: () => string,
): Accessor<boolean> {
  // Set from a notification until the user comes back to the terminal or replies.
  const [flagged, setFlagged] = createSignal(false)
  const onFocus = () => setFlagged(false)
  renderer.on(CliRenderEvents.FOCUS, onFocus)
  onCleanup(() => renderer.off(CliRenderEvents.FOCUS, onFocus))

  const attention = createMemo(() => attentionState(session()), undefined, {
    equals: (a, b) => a.state === b.state && a.id === b.id,
  })
  createEffect(
    on(attention, (current) => {
      const capabilities = renderer.capabilities
      const message = attentionMessage(current, agent()) ?? undefined
      if (capabilities?.program_status) {
        renderer.setProgramStatus(
          current.state === "blocked"
            ? { app: "yellowcode", state: "blocked", kind: current.kind, message }
            : { app: "yellowcode", state: current.state, message },
        )
      }
      const away = userAway(renderer)
      const text = notification(current, level(), agent())
      const notified = away && text !== null && !editorOpen() && renderer.triggerNotification(text, "YellowCode")
      if (away && text !== null && !notified) ringBell(renderer)
      if (away && text !== null) setFlagged(true)
      // Terminals without focus reports never send the focus that clears the flag; working again means the user replied.
      else if (current.state === "working") setFlagged(false)
      log.debug(`attention ${current.state}`, {
        away,
        notified,
        focusTracking: capabilities?.focus_tracking,
        programStatus: capabilities?.program_status,
      })
    }),
  )
  return flagged
}
