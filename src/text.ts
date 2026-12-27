// İ, I, ı and i are one letter to a search, so Turkish words are found in any case. The length stays.
export const foldCase = (text: string) => text.replace(/[İIı]/g, "i").toLowerCase()

// A query as the source of a case-blind regular expression with the `u` flag, the four i's alike.
export const searchSource = (query: string) =>
  query.replace(/[iİIı]|[\\^$.*+?()[\]{}|/]/g, (char) => (/[iİIı]/.test(char) ? "[iİı]" : `\\${char}`))

// Escape sequences and other control characters would show as stray text.
export function plain(text: string): string {
  return Bun.stripANSI(text).replace(/\p{Cc}/gu, " ")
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

// Pasted terminal output carries escape sequences and control characters that would show as stray text. Format
// characters such as U+202E turn text around on screen; the joiners and tag characters stay, as emoji need them
// (subdivision flags are made of tags). shownText strips them all.
export function printable(text: string): string {
  return Bun.stripANSI(text).replace(/(?![\n\t])\p{Cc}|(?!\u200c|\u200d|[\u{e0020}-\u{e007f}])\p{Cf}/gu, "")
}

const unseen = (char: string) => {
  const code = char.charCodeAt(0)
  if (code < 0x20) return String.fromCharCode(0x2400 + code)
  return /[\x85\u2028\u2029]/.test(char) ? "␤" : "\uFFFD"
}

// A command or a line of a file as the user has to see it before a yes. What would start another row, turn the text
// around or not show at all has a sign in its place, so nothing written goes unseen.
export const drawn = (text: string) =>
  text.replace(/^\uFEFF|\r(?=\n|$)/g, "").replace(/(?![\n\t\u200c\u200d])[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, unseen)

// One row of text from a file, which cannot start another row nor turn on screen: no escape sequence, no control or
// format character, no line break.
export const shownText = (text: string) =>
  Bun.stripANSI(text)
    .replace(/[\p{Cc}\p{Zl}\p{Zp}]/gu, " ")
    .replace(/\p{Cf}/gu, "")

// A name is drawn on one row, so it keeps no escapes, line breaks or tabs.
export const oneLine = (text: string | undefined) =>
  Bun.stripANSI(text ?? "")
    .replace(/\p{Cc}/gu, " ")
    .replace(/\s+/g, " ")
    .trim()

// A Markdown file's YAML block and the text after it; null when it starts with none.
export function splitFrontmatter(text: string): { front: string; body: string } | null {
  const match = /^---\r?\n(?:([\s\S]*?)\r?\n)?---[ \t]*(?:\r?\n|$)([\s\S]*)$/.exec(text)
  return match ? { front: match[1] ?? "", body: match[2] ?? "" } : null
}
