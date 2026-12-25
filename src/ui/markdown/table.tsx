import type { Tokens } from "marked"
import { useRenderer } from "@opentui/solid"
import { createMemo, For } from "solid-js"
import { theme } from "../../theme/theme.ts"
import { openUrl } from "../dialog/open-file.ts"
import { type Run, toRuns } from "./inline.tsx"
import { fitColumns, wrapText } from "./layout.ts"

const textOf = (runs: Run[]) => runs.map((run) => run.text).join("")

// The wrapped lines of a cell, each cut back into the styles of its runs. Wrapping only moves and drops blanks, so every
// other character is found again in order.
function styled(lines: string[], runs: Run[]): Run[][] {
  const chars = runs.flatMap((run) => Array.from(run.text, (char) => ({ char, run })))
  let at = 0
  return lines.map((line) => {
    const out: Run[] = []
    for (const char of line) {
      const blank = char === " "
      // Past the blanks and line breaks the wrapping dropped, to this character.
      const found = blank ? at : chars.findIndex((one, index) => index >= at && one.char === char)
      const source = chars[found]
      if (!source) continue
      // A blank the wrapping put between two words stands for blanks or a line break, which are skipped later.
      at = blank && !/\s/.test(source.char) ? found : found + 1
      const last = out.at(-1)
      if (last?.style === source.run.style && last.url === source.run.url) last.text += char
      else out.push({ ...source.run, text: char })
    }
    return out
  })
}

// The table's lines, each the runs that make it up.
function tableLines(token: Tokens.Table, width: number, hyperlinks: boolean): Run[][] {
  const frame = { fg: theme.frame }
  const cellRuns = (cell: Tokens.TableCell, bold: boolean) => toRuns(cell.tokens, { fg: theme.text, bold }, hyperlinks)
  const header = token.header.map((cell) => cellRuns(cell, true))
  const rows = token.rows.map((row) => row.map((cell) => cellRuns(cell, false)))
  const columns = header.map((cell, index) => [cell, ...rows.map((row) => row[index] ?? [])].map(textOf))
  const widths = fitColumns(columns, Math.max(header.length, width - (3 * header.length + 1)))

  const lines: Run[][] = []
  const rule = (left: string, middle: string, right: string) => {
    const text = left + widths.map((cell) => "─".repeat(cell + 2)).join(middle) + right
    lines.push([{ text, style: frame }])
  }
  const row = (cells: Run[][]) => {
    const wrapped = widths.map((cellWidth, index) => {
      const runs = cells[index] ?? []
      return styled(wrapText(textOf(runs), cellWidth), runs)
    })
    const height = Math.max(...wrapped.map((cell) => cell.length))
    for (let line = 0; line < height; line++) {
      const out: Run[] = [{ text: "│", style: frame }]
      wrapped.forEach((cell, index) => {
        const runs = cell[line] ?? []
        const pad = Math.max(0, (widths[index] ?? 0) - Bun.stringWidth(textOf(runs)))
        const align = token.align[index]
        const before = align === "right" ? pad : align === "center" ? Math.floor(pad / 2) : 0
        out.push({ text: ` ${" ".repeat(before)}`, style: { fg: theme.text } }, ...runs)
        out.push({ text: `${" ".repeat(pad - before)} `, style: { fg: theme.text } }, { text: "│", style: frame })
      })
      lines.push(out)
    }
  }

  rule("┌", "┬", "┐")
  row(header)
  for (const cells of rows) {
    rule("├", "┼", "┤")
    row(cells)
  }
  rule("└", "┴", "┘")
  return lines
}

export function Table(props: { token: Tokens.Table; width: number }) {
  const renderer = useRenderer()
  const lines = createMemo(() => tableLines(props.token, props.width - 2, renderer.capabilities?.hyperlinks === true))
  const runs = () => {
    const newline: Run = { text: "\n", style: { fg: theme.text } }
    return lines().flatMap((line, index) => (index === 0 ? line : [newline].concat(line)))
  }
  // A link opens on release where it was pressed, as one in a paragraph does.
  let pressed: { x: number; y: number } | null = null
  const linkAt = (row: number, column: number) => {
    for (const run of lines()[row] ?? []) {
      column -= Bun.stringWidth(run.text)
      if (column < 0) return run.url
    }
    return undefined
  }
  return (
    <box paddingLeft={2}>
      <text
        fg={theme.text}
        wrapMode="none"
        onMouseDown={(event) => {
          pressed = { x: event.x, y: event.y }
        }}
        onMouseUp={function (event) {
          const start = pressed
          pressed = null
          if (start?.x !== event.x || start.y !== event.y) return
          const url = linkAt(event.y - this.y, event.x - this.x)
          if (!url || !/^https?:\/\//i.test(url)) return
          event.preventDefault()
          void openUrl(url)
        }}
      >
        <For each={runs()}>
          {(run) =>
            run.url ? (
              <a href={run.url} style={run.style}>
                {run.text}
              </a>
            ) : (
              <span style={run.style}>{run.text}</span>
            )
          }
        </For>
      </text>
    </box>
  )
}
