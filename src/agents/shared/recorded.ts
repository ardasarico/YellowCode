// Comparing what an adapter asks with what a fixture has recorded.
import { isRecord } from "../../json.ts"

export function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`
  if (typeof value === "object" && value !== null) {
    const entries = Object.entries(value)
      .filter(([, inner]) => inner !== undefined)
      .toSorted(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    return `{${entries.map(([key, inner]) => `${JSON.stringify(key)}:${canonical(inner)}`).join(",")}}`
  }
  return JSON.stringify(value) ?? "undefined"
}

// Where two values differ, as paths with both sides, e.g. `params.cwd: asked "a", recorded "b"`.
export function diffOf(asked: unknown, recorded: unknown, path: string, out: string[] = []): string[] {
  if (canonical(asked) === canonical(recorded)) return out
  if (isRecord(asked) && isRecord(recorded)) {
    for (const key of [...new Set([...Object.keys(asked), ...Object.keys(recorded)])].toSorted())
      diffOf(asked[key], recorded[key], path === "" ? key : `${path}.${key}`, out)
    return out
  }
  const shown = (value: unknown) => (value === undefined ? "nothing" : canonical(value).slice(0, 120))
  out.push(`${path}: asked ${shown(asked)}, recorded ${shown(recorded)}`)
  return out
}
