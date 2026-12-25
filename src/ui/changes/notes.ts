import type { DiffRow } from "../diff.ts"

export type Line = Extract<DiffRow, { number: number }>
export type Note = { path: string; line: Line; text: string }

export const sameLine = (a: Line, b: Line) => a.kind === b.kind && a.number === b.number && a.text === b.text

const at = (path: string, line: Line) => (note: Note) => note.path === path && sameLine(note.line, line)

export const noteAt = (notes: readonly Note[], path: string, line: Line): string =>
  notes.find(at(path, line))?.text ?? ""

// An empty text takes the line's note away.
export function withNote(notes: readonly Note[], note: Note): Note[] {
  const text = note.text.trim()
  const known = notes.findIndex(at(note.path, note.line))
  if (known === -1) return text === "" ? [...notes] : [...notes, { ...note, text }]
  return notes.flatMap((one, index) => (index !== known ? [one] : text === "" ? [] : [{ ...note, text }]))
}

const QUOTED = 100

function quoted(text: string): string {
  const line = text.trim()
  if (line === "") return ""
  const short = line.length > QUOTED ? `${line.slice(0, QUOTED)}…` : line
  return short.includes("`") ? ` \`\` ${short} \`\`` : ` \`${short}\``
}

// The notes for the prompt. The line is quoted, as its number is of the diff the note was written on and the file may
// have moved on.
export function notesMessage(notes: readonly Note[]): string {
  const byFile = [...Map.groupBy(notes, (note) => note.path)]
  const lines = byFile.flatMap(([path, own]) =>
    own
      .toSorted((a, b) => a.line.number - b.line.number)
      .map(({ line, text }) => {
        const where = `${path}:${line.number}${line.kind === "del" ? " (removed line)" : ""}`
        return `- ${where}${quoted(line.text)}: ${text}`
      }),
  )
  return `Notes on the changes:\n${lines.join("\n")}`
}

// Cuts a line into pieces no wider than `width` columns, as the diff wraps it.
export function chunks(text: string, width: number): string[] {
  if (Bun.stringWidth(text) <= width) return [text]
  const pieces: string[] = []
  let piece = ""
  let used = 0
  for (const char of text) {
    const size = Bun.stringWidth(char)
    if (used + size > width && piece !== "") {
      pieces.push(piece)
      piece = ""
      used = 0
    }
    piece += char
    used += size
  }
  pieces.push(piece)
  return pieces
}
