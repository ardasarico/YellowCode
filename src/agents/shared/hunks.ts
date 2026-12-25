// Unified diff hunks as the chat draws them: read from the text of an agent's diff, or made from the two sides of a
// change.
import type { Hunk } from "../../agent/tools.ts"

const lineCount = (value: string | undefined) => (value === undefined ? 1 : Number(value))

// Lines before the first hunk header (`Index:`, `---`, `+++` and the like) are left out.
export function hunksOf(patch: string): Hunk[] {
  const hunks: Hunk[] = []
  for (const line of patch.replace(/\n$/, "").split("\n")) {
    const header = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line)
    if (header) {
      const [, oldStart, oldLines, newStart, newLines] = header
      hunks.push({
        oldStart: Number(oldStart),
        oldLines: lineCount(oldLines),
        newStart: Number(newStart),
        newLines: lineCount(newLines),
        lines: [],
      })
    } else if (/^[+\- ]/.test(line)) hunks.at(-1)?.lines.push(line)
  }
  return hunks
}

// A whole file as one hunk: what an added file holds, or what a deleted one held.
export function wholeFile(text: string, sign: "+" | "-"): Hunk[] {
  const lines = text.replace(/\n$/, "").split("\n")
  const count = text === "" ? 0 : lines.length
  return sign === "+"
    ? [{ oldStart: 0, oldLines: 0, newStart: 1, newLines: count, lines: lines.map((line) => `+${line}`) }]
    : [{ oldStart: 1, oldLines: count, newStart: 0, newLines: 0, lines: lines.map((line) => `-${line}`) }]
}

const linesOf = (text: string) => (text === "" ? [] : text.replace(/\n$/, "").split("\n"))

const CONTEXT = 3
// Past this many added and removed lines the changed part shows as one block out and one block in.
const MAX_EDITS = 1000

// The fewest lines out of `a` and into `b`, each line with its sign (Myers); null past MAX_EDITS.
function fewest(a: string[], b: string[]): string[] | null {
  const max = Math.min(a.length + b.length, MAX_EDITS)
  const reach = new Int32Array(2 * max + 3)
  const at = (k: number) => k + max + 1
  const trace: Int32Array[] = []
  const down = (row: Int32Array, k: number, d: number) =>
    k === -d || (k !== d && (row[at(k - 1)] ?? 0) < (row[at(k + 1)] ?? 0))
  for (let d = 0; d <= max; d++) {
    trace.push(reach.slice())
    for (let k = -d; k <= d; k += 2) {
      let x = down(reach, k, d) ? (reach[at(k + 1)] ?? 0) : (reach[at(k - 1)] ?? 0) + 1
      while (x < a.length && x - k < b.length && a[x] === b[x - k]) x++
      reach[at(k)] = x
      if (x < a.length || x - k < b.length) continue
      const back: string[] = []
      let y = b.length
      x = a.length
      for (let step = d; step > 0; step--) {
        const row = trace[step] ?? reach
        const inserted = down(row, x - y, step)
        const fromK = x - y + (inserted ? 1 : -1)
        const fromX = row[at(fromK)] ?? 0
        const fromY = fromX - fromK
        for (; x > (inserted ? fromX : fromX + 1); x--, y--) back.push(` ${a[x - 1]}`)
        back.push(inserted ? `+${b[fromY]}` : `-${a[fromX]}`)
        x = fromX
        y = fromY
      }
      for (; x > 0; x--) back.push(` ${a[x - 1]}`)
      return back.toReversed()
    }
  }
  return null
}

// Removed lines go before added ones within each run of changes.
function ordered(lines: string[]): string[] {
  const out: string[] = []
  let added: string[] = []
  for (const line of lines) {
    if (line.startsWith("+")) added.push(line)
    else {
      if (line.startsWith(" ")) {
        out.push(...added)
        added = []
      }
      out.push(line)
    }
  }
  return [...out, ...added]
}

const unchanged = (line: string) => ` ${line}`

// The hunks that turn `before` into `after`; none when their lines are the same.
export function diffText(before: string, after: string): Hunk[] {
  const a = linesOf(before)
  const b = linesOf(after)
  let head = 0
  while (head < a.length && head < b.length && a[head] === b[head]) head++
  let tail = 0
  while (tail < a.length - head && tail < b.length - head && a.at(-1 - tail) === b.at(-1 - tail)) tail++
  const gone = a.slice(head, a.length - tail)
  const come = b.slice(head, b.length - tail)
  const middle = fewest(gone, come) ?? [...gone.map((line) => `-${line}`), ...come.map((line) => `+${line}`)]
  const lines = [...a.slice(0, head).map(unchanged), ...ordered(middle), ...a.slice(a.length - tail).map(unchanged)]

  // Each run of changes with its context, joined with the next when they touch.
  const spans: { from: number; to: number }[] = []
  lines.forEach((line, index) => {
    if (line.startsWith(" ")) return
    const last = spans.at(-1)
    const from = Math.max(0, index - CONTEXT)
    const to = Math.min(lines.length, index + CONTEXT + 1)
    if (last && from <= last.to) last.to = to
    else spans.push({ from, to })
  })
  let seen = 0
  let oldLine = 1
  let newLine = 1
  return spans.map(({ from, to }) => {
    for (; seen < from; seen++) {
      oldLine++
      newLine++
    }
    const part = lines.slice(from, to)
    const oldLines = part.filter((line) => !line.startsWith("+")).length
    const newLines = part.filter((line) => !line.startsWith("-")).length
    const hunk = {
      oldStart: oldLines === 0 ? oldLine - 1 : oldLine,
      oldLines,
      newStart: newLines === 0 ? newLine - 1 : newLine,
      newLines,
      lines: part,
    }
    seen = to
    oldLine += oldLines
    newLine += newLines
    return hunk
  })
}
