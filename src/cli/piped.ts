// Input piped into yellowcode: read to its end, then the terminal takes standard input's place, for the keys.
import { closeSync, openSync } from "node:fs"
import tty from "node:tty"
import { chipLabel, type Draft, normalizePaste } from "../input/draft.ts"
import type { Submission } from "../ui/completion.ts"
import { printable } from "../ui/format.ts"

// Of a longer input the start and the end are kept; a failing command says why at its end.
export const HEAD_BYTES = 30_000
export const TAIL_BYTES = 70_000

const size = (bytes: number) =>
  bytes < 1_000_000 ? `${Math.round(bytes / 1000)} KB` : `${(bytes / 1_000_000).toFixed(1)} MB`

// The input as the block that goes with a message, null for none; an input that is not text has no block.
export async function readPiped(chunks: AsyncIterable<Uint8Array>): Promise<{ text: boolean; block: string | null }> {
  const head: Uint8Array[] = []
  let headBytes = 0
  let tail: Uint8Array[] = []
  let tailBytes = 0
  let total = 0
  for await (const chunk of chunks) {
    total += chunk.length
    const first = chunk.subarray(0, HEAD_BYTES - headBytes)
    if (first.length > 0) {
      if (first.includes(0)) return { text: false, block: null }
      head.push(first.slice())
      headBytes += first.length
    }
    if (chunk.length === first.length) continue
    tail.push(chunk.slice(first.length))
    tailBytes += chunk.length - first.length
    while (tailBytes - (tail[0]?.length ?? 0) >= TAIL_BYTES) tailBytes -= tail.shift()?.length ?? 0
  }
  const rest = Buffer.concat(tail)
  const cut = rest.length > TAIL_BYTES
  let text: string
  if (cut) {
    let from = rest.length - TAIL_BYTES
    // Not in the middle of a character.
    while (from < rest.length && ((rest[from] ?? 0) & 0xc0) === 0x80) from++
    const start = new TextDecoder().decode(Buffer.concat(head), { stream: true })
    const end = rest.toString("utf8", from)
    text = `${start}\n[… ${size(total - HEAD_BYTES - TAIL_BYTES)} left out …]\n${end}`
  } else text = Buffer.concat([...head, rest]).toString("utf8")
  text = printable(normalizePaste(Bun.stripANSI(text))).replace(/\n+$/, "")
  if (text.trim() === "") return { text: true, block: null }
  // A fence the input cannot close.
  const ticks = [...text.matchAll(/`{3,}/g)].reduce((most, [run]) => Math.max(most, run.length), 2)
  const fence = "`".repeat(ticks + 1)
  const name = cut ? `Piped input (cut: ${size(total)} came, its start and end are here)` : "Piped input"
  return { text: true, block: `${name}:\n${fence}\n${text}\n${fence}` }
}

// The message of the command line with what was piped, folded in the prompt like a paste. With no message the block
// waits there unsent.
export function firstMessage(
  message: string | null,
  piped: string | null,
): { send: Submission } | { draft: Draft } | null {
  if (piped === null) {
    return message === null ? null : { send: { text: message, images: [], draft: { text: message, chips: [] } } }
  }
  const chip = { kind: "text" as const, n: 1, content: piped }
  const label = chipLabel(chip)
  const before = message === null ? "" : `${message}\n\n`
  const chips = [{ start: before.length, end: before.length + label.length, chip }]
  if (message === null) return { draft: { text: `${label}\n`, chips } }
  return { send: { text: `${before}${piped}`, images: [], draft: { text: `${before}${label}`, chips } } }
}

// Standard input becomes the terminal again, for the app and for every program it starts. False with no terminal.
export function takeTerminal(): boolean {
  closeSync(0)
  try {
    if (openSync("/dev/tty", "r") !== 0) return false
  } catch {
    return false
  }
  Object.defineProperty(process, "stdin", { value: new tty.ReadStream(0), configurable: true })
  return true
}
