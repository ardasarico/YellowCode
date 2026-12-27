import type { ModelRow } from "../agent/lists.ts"
import { modelText } from "./children.ts"

type Named = Pick<ModelRow, "ref" | "label" | "resolves">
type Choice = { provider: { id: string }; row: Named }
type Picked = { provider: { id: string }; row: Pick<Named, "ref"> }

// The rows a name stands for: an id or a label, with or without the inner provider, or the id an alias row stands for.
function rowsNamed<Row extends Named>(rows: Row[], name: string): Row[] {
  const wanted = name.trim().toLowerCase()
  const found = new Map<string, Row>()
  for (const row of rows) {
    const names = [row.ref.id, row.label, modelText(row.ref)]
    if (row.ref.provider) names.push(`${row.ref.provider}/${row.label}`)
    if (names.some((one) => one.toLowerCase() === wanted)) found.set(modelText(row.ref), row)
  }
  if (found.size > 0) return [...found.values()]
  // Claude's `default` and `opus` can stand for one model; its own alias goes first.
  const aliases = rows.filter((row) => row.resolves?.toLowerCase() === wanted)
  const alias = aliases.find((row) => row.ref.id !== "default") ?? aliases[0]
  return alias ? [alias] : []
}

const fullName = ({ provider, row }: Picked) => `${provider.id}/${modelText(row.ref)}`

// The rows of every added provider a name stands for; `<provider>/<model>` names one provider's row.
export function resolveName<One extends Choice>(name: string, all: One[]): One[] {
  const wanted = name.trim().toLowerCase()
  const full = all.filter((choice) => fullName(choice).toLowerCase() === wanted)
  if (full.length > 0) return full
  const byProvider = new Map<string, One[]>()
  for (const choice of all) byProvider.set(choice.provider.id, [...(byProvider.get(choice.provider.id) ?? []), choice])
  const found = [...byProvider.values()].flatMap((choices) => {
    const named = new Set(
      rowsNamed(
        choices.map((choice) => choice.row),
        name,
      ),
    )
    return choices.filter((choice) => named.has(choice.row))
  })
  const slash = wanted.indexOf("/")
  if (found.length > 0 || slash < 0) return found
  // Any other name of a row, with its provider in front: `claude/claude-opus-5-6` for `claude/opus`.
  return resolveName(wanted.slice(slash + 1), byProvider.get(wanted.slice(0, slash)) ?? [])
}

// The rows of `resolveName`, only those of the session's own provider when it has the model too, whatever it calls it.
// A name with a provider in front keeps its row.
export function resolveOwnFirst<One extends Choice>(name: string, all: One[], session: string): One[] {
  const found = resolveName(name, all)
  const own = found.filter((choice) => choice.provider.id === session)
  if (own.length > 0) return own
  if (name.includes("/")) return found
  const rows = all.filter((choice) => choice.provider.id === session)
  const same = new Set(found.flatMap(({ row }) => resolveName(row.resolves ?? row.ref.id, rows)))
  return same.size > 0 ? [...same] : found
}

// The shortest name that stands for this row alone: its id, else the provider and model in full.
export const mentionName = (choice: Picked, all: Choice[]): string =>
  resolveName(choice.row.ref.id, all).length === 1 ? choice.row.ref.id : fullName(choice)
