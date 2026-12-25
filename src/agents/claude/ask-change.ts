// What an Edit, Write or NotebookEdit ask would change, worked out from its input and the file as it is now. Claude
// sends a diff only after the call has run.
import { readFileSync, statSync } from "node:fs"
import { isAbsolute } from "node:path"
import { z } from "zod"
import type { Hunk } from "../../agent/tools.ts"
import { parseJson } from "../../json.ts"
import { diffText, wholeFile } from "../shared/hunks.ts"
import { writtenContent } from "./summary.ts"

// Longer than this, a file or a new content is not compared: the ask would wait on it.
const LIMIT = 256 * 1024

type Problem = "missing" | "binary" | "large" | "unreadable"
type Disk = { text: string } | { problem: Problem }

const WHY: Record<Problem, string> = {
  missing: "is not there",
  binary: "is binary",
  large: "is too large to compare",
  unreadable: "cannot be read",
}

const unix = (text: string) => text.replaceAll("\r\n", "\n")

function readText(path: string): Disk {
  if (!isAbsolute(path)) return { problem: "unreadable" }
  try {
    const stat = statSync(path)
    // Reading a pipe or a device could block.
    if (!stat.isFile()) return { problem: "unreadable" }
    if (stat.size > LIMIT) return { problem: "large" }
    const text = readFileSync(path, "utf8")
    return text.includes("\0") ? { problem: "binary" } : { text: unix(text) }
  } catch (error) {
    return { problem: error instanceof Error && "code" in error && error.code === "ENOENT" ? "missing" : "unreadable" }
  }
}

// `hunks` null: no diff can be shown. `notes` say what the diff alone does not.
export type Change = { hunks: Hunk[] | null; notes: string[] }

function unshowable(...texts: string[]): Change | null {
  const why = texts.some((text) => text.includes("\0"))
    ? "binary"
    : texts.some((text) => text.length > LIMIT)
      ? "too large"
      : null
  return why ? { hunks: null, notes: [`no diff: the new content is ${why}`] } : null
}

function written(content: string, path: string): Change {
  const old = readText(path)
  const replaces = "problem" in old && old.problem === "missing" ? [] : ["replaces the whole file"]
  const bad = unshowable(content)
  if (bad) return { hunks: null, notes: [...replaces, ...bad.notes] }
  if ("problem" in old) {
    const notes = replaces.map((note) => `${note}; the old one ${WHY[old.problem]}`)
    return { hunks: wholeFile(unix(content), "+"), notes }
  }
  const hunks = diffText(old.text, unix(content))
  return { hunks, notes: old.text === unix(content) ? ["the file already holds this content"] : replaces }
}

const replacement = z.looseObject({
  old_string: z.string(),
  new_string: z.string(),
  replace_all: z.boolean().optional(),
})
type Replacement = z.output<typeof replacement>

// The file after the edits, and how often an edit of every match found its text; null when a text is not where
// claude needs it to be.
function applied(before: string, edits: Replacement[]): { text: string; matches: number } | null {
  let text = before
  let matches = 0
  for (const { old_string, new_string, replace_all } of edits) {
    const old = unix(old_string)
    const parts = old === "" ? [text] : text.split(old)
    if (old === "" ? text !== "" : replace_all ? parts.length < 2 : parts.length !== 2) return null
    if (replace_all) matches += parts.length - 1
    text = old === "" ? unix(new_string) : parts.join(unix(new_string))
  }
  return { text, matches }
}

function edited(edits: Replacement[], path: string): Change {
  const bad = unshowable(...edits.flatMap((edit) => [edit.old_string, edit.new_string]))
  const every = edits.some((edit) => edit.replace_all)
  if (bad) return { hunks: null, notes: [...(every ? ["replaces every match"] : []), ...bad.notes] }
  const old = readText(path)
  const after = "text" in old ? applied(old.text, edits) : null
  if ("text" in old && after)
    return { hunks: diffText(old.text, after.text), notes: every ? [`replaces every match (${after.matches})`] : [] }
  const hunks = edits.flatMap((edit) => diffText(unix(edit.old_string), unix(edit.new_string)))
  const notes = every ? ["replaces every match"] : []
  // An edit with no old text makes the file, so there is nothing to number by.
  if ("problem" in old && old.problem === "missing" && edits.every((edit) => edit.old_string === ""))
    return { hunks, notes }
  const why = "problem" in old ? `the file ${WHY[old.problem]}` : "the text is not found once in the file"
  return { hunks, notes: [...notes, `line numbers are not the file's: ${why}`] }
}

const cellEdit = z.looseObject({
  new_source: z.string(),
  cell_id: z.string().optional(),
  edit_mode: z.string().optional(),
})
const notebook = z.looseObject({
  cells: z.array(z.looseObject({ id: z.string().optional(), source: z.union([z.string(), z.array(z.string())]) })),
})

function cellSource(path: string, id: string | undefined): string | null {
  const file = readText(path)
  if (!("text" in file) || id === undefined) return null
  const parsed = parseJson(file.text)
  if (!parsed.ok) return null
  const source = notebook.safeParse(parsed.value).data?.cells.find((one) => one.id === id)?.source
  return source === undefined ? null : unix([source].flat().join(""))
}

function cell({ new_source, cell_id, edit_mode = "replace" }: z.output<typeof cellEdit>, path: string): Change {
  const named = cell_id === undefined ? "a cell" : `cell ${cell_id}`
  const next = unix(new_source)
  if (edit_mode === "insert") {
    const where = cell_id === undefined ? "inserts a cell" : `inserts a cell after ${named}`
    const bad = unshowable(next)
    return bad ? { hunks: null, notes: [where, ...bad.notes] } : { hunks: wholeFile(next, "+"), notes: [where] }
  }
  const old = cellSource(path, cell_id)
  if (edit_mode === "delete") {
    const notes = [`deletes ${named}`]
    return old === null
      ? { hunks: null, notes: [...notes, "no diff: the cell cannot be read"] }
      : { hunks: wholeFile(old, "-"), notes }
  }
  const notes = [`replaces ${named}`]
  const bad = unshowable(next)
  if (bad) return { hunks: null, notes: [...notes, ...bad.notes] }
  return old === null
    ? { hunks: wholeFile(next, "+"), notes: [...notes, "the old cell is not shown"] }
    : { hunks: diffText(old, next), notes }
}

// Null for an input this cannot read, which then shows as it came.
export function changeOf(name: string, input: unknown, path: string): Change | null {
  if (name === "Write") {
    const content = writtenContent(input)
    return content === null ? null : written(content, path)
  }
  if (name === "NotebookEdit") {
    const parsed = cellEdit.safeParse(input).data
    return parsed ? cell(parsed, path) : null
  }
  const several = z.looseObject({ edits: z.array(replacement).min(1) }).safeParse(input).data?.edits
  const one = replacement.safeParse(input).data
  const edits = several ?? (one ? [one] : null)
  return edits ? edited(edits, path) : null
}
