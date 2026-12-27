// Finding a model by a name someone wrote: in an agent file, after --model or /model.
import type { ModelRef } from "../agent/ids.ts"

export type Named = { ref: ModelRef; label: string; resolves?: string | null | undefined }

export const modelText = (ref: ModelRef) => (ref.provider ? `${ref.provider}/${ref.id}` : ref.id)

// A dated or suffixed id such as claude-opus-5-5-20261001[1m] is its plain model's.
export const plainId = (id: string) => id.replace(/(?:-\d{8})?(?:\[.+\])?$/, "")

// The rows of one provider a name stands for: an id or a label, with or without the inner provider, or the full id an
// alias row resolves to.
export function rowsNamed<Row extends Named>(rows: Row[], name: string): Row[] {
  const wanted = name.trim().toLowerCase()
  const found = new Map<string, Row>()
  for (const row of rows) {
    const names = [row.ref.id, row.label, modelText(row.ref)]
    if (row.ref.provider) names.push(`${row.ref.provider}/${row.label}`)
    if (names.some((one) => one.toLowerCase() === wanted)) found.set(modelText(row.ref), row)
  }
  if (found.size > 0) return [...found.values()]
  const resolving = (read: (id: string) => string) =>
    rows.filter((row) => row.resolves && read(row.resolves).toLowerCase() === wanted)
  const whole = resolving((id) => id)
  const aliases = whole.length > 0 ? whole : resolving(plainId)
  // Claude's `default` and `opus` can stand for one model; its own alias goes first.
  const alias = aliases.find((row) => row.ref.id !== "default") ?? aliases[0]
  return alias ? [alias] : []
}

// The one row an agent file's `model:` names.
export const rowNamed = <Row extends Named>(rows: Row[], name: string): Row | undefined =>
  rows.find((row) => modelText(row.ref) === name) ?? rowsNamed(rows, name)[0]
