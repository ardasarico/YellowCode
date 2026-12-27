import { CliRenderEvents, type CliRenderer, type TerminalCapabilities } from "@opentui/core"
import { useKeyboard, useRenderer, useTerminalDimensions } from "@opentui/solid"
import { createSignal, Index, type JSX, onCleanup, Show, untrack } from "solid-js"
import { theme } from "../theme/theme.ts"
import { canDraw } from "./images.ts"
import { PixelArt } from "./pixel-art.tsx"
import { barChars } from "./user-message.tsx"
import { wordmarkPalette } from "./welcome.tsx"
import { wordmark } from "./wordmark.ts"

// `name` is what the screen calls it and what is remembered: the multiplexer, which hides the terminal around it, else
// the terminal.
export type TerminalProblem = { name: string; multiplexer: boolean; capabilities: TerminalCapabilities }

const ANSWER_MS = 500
const STEP_MS = 20
const WORDMARK = wordmark()
const WORDMARK_ROWS = 26
const PANEL_WIDTH = 76
const LABEL_WIDTH = 15
const NAMES: Record<string, string> = { Apple_Terminal: "Terminal.app" }
const GOOD = [
  { name: "Ghostty", url: "ghostty.org" },
  { name: "kitty", url: "sw.kovidgoyal.net/kitty" },
]
const HINTS: [string, string][] = [
  ["↑↓", "select"],
  ["enter", "confirm"],
  ["esc", "quit"],
]

// What the renderer knows before the terminal answers is a guess from the environment, so an answer is waited for, and
// for Sixel images also the size of a cell. After a busy start it can be there already, and then only the terminal's name
// tells.
export async function terminalProblem(renderer: CliRenderer): Promise<TerminalProblem | null> {
  let answered = renderer.capabilities?.terminal.from_xtversion ?? false
  const answer = () => (answered = true)
  renderer.once(CliRenderEvents.CAPABILITIES, answer)
  const waiting = () => !answered || (renderer.capabilities?.sixel === true && !canDraw(renderer))
  // In steps: one long timer can end before the answer is read when something kept the process busy.
  // oxlint-disable-next-line no-await-in-loop
  for (let waited = 0; waited < ANSWER_MS && waiting(); waited += STEP_MS) await Bun.sleep(STEP_MS)
  renderer.off(CliRenderEvents.CAPABILITIES, answer)
  const { capabilities } = renderer
  if (!capabilities || canDraw(renderer)) return null
  const { multiplexer, terminal } = capabilities
  if (multiplexer !== "none" && multiplexer !== "unknown") return { name: multiplexer, multiplexer: true, capabilities }
  return { name: NAMES[terminal.name] ?? (terminal.name || "this terminal"), multiplexer: false, capabilities }
}

// What works differently in it, as "what" and "how".
function differences({ kitty_keyboard, notifications, remote, rgb }: TerminalCapabilities): [string, string][] {
  const rows: [string, string][] = [
    ["Images", `Drawn as coarse blocks.${remote ? "" : " Open one in the chat to see it in your image app."}`],
  ]
  if (!kitty_keyboard) rows.push(["New line", "Ctrl+J. Shift+Enter may send the message instead."])
  if (!notifications) rows.push(["Notifications", "The terminal's bell rings instead."])
  if (!rgb) rows.push(["Colors", "Close to the theme's, not exact."])
  return rows
}

function Hints() {
  return (
    <text>
      <Index each={HINTS}>
        {(hint, index) => (
          <>
            <span style={{ fg: theme.text }}>{`${index === 0 ? "" : "   "}${hint()[0]}`}</span>
            <span style={{ fg: theme.muted }}>{` ${hint()[1]}`}</span>
          </>
        )}
      </Index>
    </text>
  )
}

function Row(props: { label: string; children: JSX.Element }) {
  return (
    <box flexDirection="row">
      <text width={LABEL_WIDTH} flexShrink={0} fg={theme.muted}>
        {props.label}
      </text>
      <text flexGrow={1} flexShrink={1} fg={theme.text} wrapMode="word">
        {props.children}
      </text>
    </box>
  )
}

export function TerminalCheck(props: { problem: TerminalProblem; onContinue: () => void; onQuit: () => void }) {
  const renderer = useRenderer()
  const dimensions = useTerminalDimensions()
  const [cursor, setCursor] = createSignal(0)
  // Some answers come after the first one, which opened the screen.
  const [capabilities, setCapabilities] = createSignal(untrack(() => props.problem.capabilities))
  renderer.on(CliRenderEvents.CAPABILITIES, setCapabilities)
  onCleanup(() => renderer.off(CliRenderEvents.CAPABILITIES, setCapabilities))
  const choices = () => [
    { label: "Continue", note: `not asked again in ${props.problem.name}`, run: props.onContinue },
    { label: "Quit", note: "", run: props.onQuit },
  ]
  const width = () => Math.min(PANEL_WIDTH, dimensions().width - 4)
  const showWordmark = () =>
    dimensions().height >= WORDMARK_ROWS && dimensions().width >= (WORDMARK[0]?.length ?? 0) + 4

  useKeyboard((key) => {
    // The app's prompt mounts during this key event when Continue is picked, and would get the key too.
    key.preventDefault()
    if (key.name === "escape" || (key.ctrl && key.name === "c")) props.onQuit()
    else if (key.name === "up") setCursor(0)
    else if (key.name === "down") setCursor(1)
    else if (key.name === "return") choices()[cursor()]?.run()
  })

  return (
    <box
      flexDirection="column"
      flexGrow={1}
      alignItems="center"
      justifyContent="center"
      backgroundColor={theme.background ?? undefined}
    >
      <Show when={showWordmark()}>
        <PixelArt art={WORDMARK} palette={wordmarkPalette()} />
        <box height={1} />
      </Show>
      <box
        flexDirection="column"
        width={width()}
        flexShrink={0}
        paddingX={2}
        paddingY={1}
        backgroundColor={theme.tile ?? theme.band ?? undefined}
        border={["left"]}
        borderColor={theme.accent}
        customBorderChars={barChars}
      >
        <text fg={theme.text} wrapMode="word">
          <span style={{ bold: true }}>{`${props.problem.name} can't draw images`}</span>
        </text>
        <text fg={theme.muted} wrapMode="word">
          YellowCode works here, with these differences:
        </text>
        <box height={1} />
        <Index each={differences(capabilities())}>{(row) => <Row label={row()[0]}>{row()[1]}</Row>}</Index>
        <box height={1} />
        <text fg={theme.text} wrapMode="word">
          {`To have it all, run YellowCode ${props.problem.multiplexer ? `outside ${props.problem.name}, ` : ""}in one of these:`}
        </text>
        <Index each={GOOD}>
          {(terminal) => (
            <Row label={terminal().name}>
              <a href={`https://${terminal().url}`} style={{ fg: theme.accent, underline: true }}>
                {terminal().url}
              </a>
            </Row>
          )}
        </Index>
        <box height={1} />
        <Index each={choices()}>
          {(choice, index) => (
            <text wrapMode="none" onMouseDown={() => choice().run()}>
              <span style={{ fg: cursor() === index ? theme.accent : theme.text }}>
                {`${cursor() === index ? "❯" : " "} ${choice().label}`}
              </span>
              <span style={{ fg: theme.muted }}>{choice().note ? `  ${choice().note}` : ""}</span>
            </text>
          )}
        </Index>
      </box>
      <box marginTop={1} flexShrink={0}>
        <Hints />
      </box>
    </box>
  )
}
