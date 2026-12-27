import type { AgentKindId } from "../agent/ids.ts"
import { accent, bold, dim } from "../cli-style.ts"
import { CAT_PALETTE } from "../ui/mascot.ts"
import { smallWordmark } from "../ui/wordmark.ts"

// A provider the list offers. `blocked` says why it cannot be added, such as "needs opencode 2".
export type ProviderRow = { id: AgentKindId; name: string; version: string | null; blocked: string | null }

const QUESTION = "Which providers do you want to use?"
const LATER = "Your own installs and logins. /providers changes it later."
const HINT = [
  ["↑↓", "move"],
  ["space", "select"],
  ["enter", "continue"],
  ["esc", "quit"],
]
const NONE = "Select at least one provider."

const UP = ["\x1b[A", "\x1bOA", "k"]
const DOWN = ["\x1b[B", "\x1bOB", "j"]
const MARGIN = "  "

const LOGO: Record<string, string | undefined> = {
  L: CAT_PALETTE.L,
  a: CAT_PALETTE.Y,
  A: CAT_PALETTE.D,
  M: "#f0f0ef",
  b: "#e6e6e5",
  B: "#b8b8b7",
}
const channels = (hex: string) => [1, 3, 5].map((at) => Number.parseInt(hex.slice(at, at + 2), 16)).join(";")

// The wordmark, two pixel rows to a line. Its colors are its own, so where a terminal has no true color, or is too
// narrow, the name stands in for it.
function logo(columns: number): string[] {
  const rows = smallWordmark()
  const wide = MARGIN.length + (rows[0]?.length ?? 0) <= columns
  if (!wide || process.env["NO_COLOR"] || !/^(truecolor|24bit)$/.test(process.env["COLORTERM"] ?? ""))
    return [bold(accent("YellowCode"))]
  const lines: string[] = []
  for (let y = 0; y < rows.length; y += 2) {
    const cell = (_: string, x: number) => {
      const top = LOGO[rows[y]?.[x] ?? ""]
      const bottom = LOGO[rows[y + 1]?.[x] ?? ""]
      if (top && bottom) return `\x1b[38;2;${channels(top)};48;2;${channels(bottom)}m▀\x1b[39;49m`
      if (top) return `\x1b[38;2;${channels(top)}m▀\x1b[39m`
      return bottom ? `\x1b[38;2;${channels(bottom)}m▄\x1b[39m` : " "
    }
    lines.push(Array.from(rows[y] ?? "", cell).join(""))
  }
  return lines
}

// Asks in the plain terminal which providers to use, `checked` already selected; null when the user quits with Ctrl+C.
export function askProviders(rows: ProviderRow[], checked: AgentKindId[]): Promise<AgentKindId[] | null> {
  const { stdin, stdout } = process
  const selected = new Set(checked.filter((id) => rows.some((row) => row.id === id)))
  const movable = rows.flatMap((row, index) => (row.blocked === null ? [index] : []))
  let at = movable[0] ?? 0
  let problem = false
  let drawn = 0
  const width = Math.max(...rows.map((row) => row.name.length))
  const art = logo(stdout.columns)

  function line(row: ProviderRow, index: number): string {
    const pointer = index === at ? accent("❯") : " "
    const version = row.version === null ? "" : `  ${row.version}`
    const name = row.name.padEnd(width)
    if (row.blocked !== null) return `  ${dim(`◯ ${name}${version} · ${row.blocked}`)}`
    const mark = selected.has(row.id) ? accent("●") : dim("◯")
    return `${pointer} ${mark} ${index === at ? bold(name) : name}${dim(version)}`
  }

  function draw(): void {
    const hint = HINT.map(([key, action]) => `${key} ${dim(action ?? "")}`).join(dim(" · "))
    const lines = [
      "",
      ...art,
      "",
      bold(QUESTION),
      dim(LATER),
      "",
      ...rows.map(line),
      "",
      problem ? accent(NONE) : hint,
      "",
    ].map((text) => (text ? MARGIN + text : ""))
    stdout.write(`${drawn > 0 ? `\x1b[${drawn}F` : ""}\x1b[J${lines.join("\n")}\n`)
    drawn = lines.length
  }

  function move(step: 1 | -1): void {
    const index = movable.indexOf(at)
    at = movable[(index + step + movable.length) % movable.length] ?? at
  }

  return new Promise((resolve) => {
    function finish(result: AgentKindId[] | null): void {
      stdin.off("data", onData)
      process.off("SIGTERM", onTerm)
      stdin.setRawMode(false)
      stdin.pause()
      stdout.write(`\x1b[${drawn}F\x1b[J\x1b[?25h`)
      if (result !== null)
        stdout.write(`Providers: ${rows.flatMap((row) => (result.includes(row.id) ? [row.name] : [])).join(", ")}\n`)
      resolve(result)
    }
    function onTerm(): void {
      finish(null)
      process.exit(143)
    }
    function onData(data: Buffer): void {
      let text = data.toString("utf8")
      // Esc alone: the arrows start with it too.
      if (text === "\x1b") return finish(null)
      while (text.length > 0) {
        const up = UP.find((key) => text.startsWith(key))
        const down = DOWN.find((key) => text.startsWith(key))
        const key = up ?? down ?? text[0] ?? ""
        text = text.slice(key.length)
        if (key === "\x03") return finish(null)
        if (up) move(-1)
        else if (down) move(1)
        else if (key === " ") {
          const row = rows[at]
          if (row && row.blocked === null) {
            if (selected.has(row.id)) selected.delete(row.id)
            else selected.add(row.id)
          }
        } else if (key === "\r" || key === "\n") {
          // In the list's order, not the order they were checked.
          const picked = rows.flatMap((row) => (selected.has(row.id) ? [row.id] : []))
          if (picked.length > 0) return finish(picked)
          problem = true
          continue
        }
        problem = false
      }
      draw()
    }
    stdin.setRawMode(true)
    stdin.on("data", onData)
    stdin.resume()
    process.on("SIGTERM", onTerm)
    stdout.write("\x1b[?25l")
    draw()
  })
}
