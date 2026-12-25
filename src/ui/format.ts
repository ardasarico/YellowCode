// What an action the agent would run says when no agent is running (a replay or a saved conversation).
export const SAVED_NOTICE = "Not available in a saved conversation"
// Shown in place of a title when a session has no words to name it by.
export const NO_PROMPT = "(no prompt)"

export const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? "" : "s"}`

export function formatClock(ms: number): string {
  const date = new Date(ms)
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`
}

export function formatDuration(ms: number): string {
  if (ms < 1000) return "<1s"
  const seconds = Math.round(ms / 1000)
  if (seconds < 60) return `${seconds}s`
  return `${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, "0")}s`
}

// Escape sequences and other control characters would show as stray text.
export function plain(text: string): string {
  return Bun.stripANSI(text).replace(/\p{Cc}/gu, " ")
}

export function pad(text: string, width: number): string {
  return text + " ".repeat(Math.max(0, width - Bun.stringWidth(text)))
}

export function cut(raw: string, max: number): string {
  const text = plain(raw)
  if (Bun.stringWidth(text) <= max) return text
  if (max < 1) return ""
  let result = ""
  for (const char of text) {
    if (Bun.stringWidth(`${result}${char}…`) > max) break
    result += char
  }
  return `${result}…`
}

// Cut at the start instead, for a text being typed: its end, where the cursor is, stays in view.
export function cutStart(text: string, max: number): string {
  if (Bun.stringWidth(text) <= max) return text
  let tail = ""
  for (const char of Array.from(text).toReversed()) {
    if (Bun.stringWidth(char + tail) > max) break
    tail = char + tail
  }
  return tail
}

// Pasted terminal output carries escape sequences and control characters that would show as stray text. Format
// characters such as U+202E turn text around on screen; the joiners and tag characters stay, as emoji need them
// (subdivision flags are made of tags). shownText strips them all.
export function printable(text: string): string {
  return Bun.stripANSI(text).replace(/(?![\n\t])\p{Cc}|(?!\u200c|\u200d|[\u{e0020}-\u{e007f}])\p{Cf}/gu, "")
}

// One row of text from a file, which cannot start another row nor turn on screen: no escape sequence, no control or
// format character, no line break.
export const shownText = (text: string) =>
  Bun.stripANSI(text)
    .replace(/[\p{Cc}\p{Zl}\p{Zp}]/gu, " ")
    .replace(/\p{Cf}/gu, "")

const TITLE_MAX = 200

// The terminal rejects a window title with control characters or of a few KB.
export function windowTitle(text: string): string {
  const flat = Bun.stripANSI(text)
    .replace(/\p{Cc}/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
  return cut(flat, TITLE_MAX)
}

export function wrapLines(text: string, width: number, max: number): string[] {
  const lines: string[] = []
  for (const word of text.split(/\s+/).filter(Boolean)) {
    const last = lines.at(-1)
    if (last !== undefined && Bun.stringWidth(`${last} ${word}`) <= width) lines[lines.length - 1] = `${last} ${word}`
    else lines.push(word)
  }
  if (lines.length > max) lines.splice(max - 1, lines.length, lines.slice(max - 1).join(" "))
  return lines.map((line) => cut(line, width).replace(/\s+…$/, "…"))
}

export function cutPath(path: string, max: number): string {
  if (Bun.stringWidth(path) <= max) return path
  const parts = path.split("/")
  while (parts.length > 1 && Bun.stringWidth(`…/${parts.join("/")}`) > max) parts.shift()
  const short = `…/${parts.join("/")}`
  if (Bun.stringWidth(short) <= max) return short
  if (!path.includes("/")) return cut(path, max)
  if (max < 1) return ""
  let end = ""
  for (const char of Array.from(path).toReversed()) {
    if (Bun.stringWidth(`…${char}${end}`) > max) break
    end = char + end
  }
  return `…${end}`
}

export function modelName(id: string): string {
  const match = /^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?:-\d{8})?(\[.+\])?$/.exec(id)
  if (!match) return id
  const [, family = "", major, minor, suffix] = match
  const version = minor ? `${major}.${minor}` : major
  const name = `${family.charAt(0).toUpperCase()}${family.slice(1)} ${version}`
  return suffix ? `${name} ${suffix}` : name
}

export function formatTokens(n: number): string {
  if (n === 1_000_000) return "1m"
  if (n < 1000) return String(n)
  if (Math.round(n / 1000) < 1000) return `${Math.round(n / 1000)}k`
  return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`
}

export function formatSpan(ms: number): string {
  const minutes = Math.floor(ms / 60_000)
  if (minutes < 1) return "<1m"
  if (minutes < 60) return `${minutes}m`
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`
}

export function formatUntil(ms: number): string {
  const minutes = Math.max(0, Math.ceil(ms / 60_000))
  if (minutes < 60) return `${minutes}m`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours}h ${minutes % 60}m`
  return `${Math.floor(hours / 24)}d ${hours % 24}h`
}

const DAY = 86_400_000

function midnight(ms: number): number {
  const date = new Date(ms)
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime()
}

export function formatAgo(ms: number, now: number): string {
  const elapsed = now - ms
  if (elapsed < 60_000) return "now"
  if (elapsed < 3_600_000) return `${Math.floor(elapsed / 60_000)}m`
  if (elapsed < DAY) return `${Math.floor(elapsed / 3_600_000)}h`
  const days = Math.round((midnight(now) - midnight(ms)) / DAY)
  if (days === 1) return "yesterday"
  if (days < 7) return `${days}d`
  if (days < 35) return `${Math.floor(days / 7)}w`
  if (days < 365) return `${Math.floor(days / 30.4375)}mo`
  return `${Math.floor(days / 365)}y`
}
