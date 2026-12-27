import { join } from "node:path"
import type { Changes, ReadUncommitted } from "../../changes/changes.ts"
import type { ChangedFile, FileDiff } from "../../changes/changed-file.ts"
import type { TurnFile } from "../../changes/turns.ts"
import { tildePath } from "../../files.ts"
import { chatPaths } from "../../rewind/preview.ts"
import { theme } from "../../theme/theme.ts"
import { shownText } from "../../text.ts"

// A changed file as the window and the sidebar list it.
export type FileRow = {
  // As the engine names it, and as the chat does.
  id: string
  path: string
  full: string
  // The other name of a renamed file, by both.
  from: { id: string; path: string } | null
  letter: "M" | "A" | "D" | "R"
  plus: number | null
  minus: number | null
  // In place of the counts, where there are none.
  why: string | null
  // Whose work is in it besides the agent's, see TurnFile.
  by: TurnFile["by"]
  putBack: boolean
  read: () => Promise<FileDiff | null>
}

const LETTERS = { added: "A", changed: "M", deleted: "D" } as const

const WHY: Record<ChangedFile["what"], string | null> = {
  text: null,
  submodule: "submodule",
  binary: "binary",
  large: "too large",
  filtered: "not compared",
  folder: "new folder",
  unknown: "not kept",
}

// What the diff pane says of a file with no lines to show.
export const NO_LINES: Record<string, string> = {
  binary: "A binary file, so there are no lines to show.",
  "too large": "Too large to show.",
  "not compared": "A git filter such as git-lfs has to run to compare it, and YellowCode runs none.",
  "new folder": "A folder of new files, or a repository inside this one.",
  "not kept": "Its text before or after the change is not kept.",
}

function row(file: ChangedFile, root: string, shown: (path: string) => string, read: FileRow["read"]): FileRow {
  const outside = file.path.startsWith("/")
  const named = (path: string) => shownText(outside ? tildePath(path) : shown(path.replace(/\/$/, "")))
  return {
    id: file.path,
    path: named(file.path),
    full: outside ? file.path : join(root, file.path),
    from: file.from === null ? null : { id: file.from, path: named(file.from) },
    letter: file.from === null ? LETTERS[file.status] : "R",
    plus: file.plus,
    minus: file.minus,
    why: WHY[file.what],
    by: null,
    putBack: false,
    read,
  }
}

export const turnRows = (files: readonly TurnFile[], root: string, cwd: string, changes: Changes): FileRow[] =>
  files.map((file) => ({
    ...row(file, root, chatPaths(root, cwd), () => changes.diff(file)),
    by: file.by,
    putBack: file.putBack,
    why: file.outside ? "outside" : WHY[file.what],
  }))

export const uncommittedRows = (state: ReadUncommitted, cwd: string, changes: Changes): FileRow[] => {
  const shown = chatPaths(state.root, cwd)
  return state.files.map((file) => row(file, state.root, shown, () => changes.uncommittedDiff(state, file)))
}

export const letterColor = (letter: FileRow["letter"]) =>
  ({ M: theme.warning, A: theme.success, D: theme.error, R: theme.accent })[letter]

export const countText = (plus: number | null, minus: number | null) =>
  `${plus ? ` +${plus}` : ""}${minus ? ` −${minus}` : ""}`
