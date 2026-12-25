// The fields a summary picks from, in its order.
import { z } from "zod"

const MAIN = ["file_path", "command", "pattern", "path", "url", "query", "skill", "description", "prompt"]

const words = (value: unknown) => (typeof value === "string" ? value : JSON.stringify(value))

// The whole input, for an ask: the summarized field first and uncut, then every other one by name.
export function wholeToolInput(input: unknown): string {
  const record = z.record(z.string(), z.unknown()).safeParse(input).data
  if (!record) return ""
  const main = MAIN.find((key) => typeof record[key] === "string")
  const rest = Object.entries(record).filter(([key]) => key !== main)
  const lines = [
    ...(main === undefined ? [] : [words(record[main])]),
    ...rest.map(([key, value]) => `${key}: ${words(value)}`),
  ]
  return Bun.stripANSI(lines.join("\n")).replaceAll("\r", "")
}

const writeFields = z.looseObject({ content: z.string() })

export function writtenContent(input: unknown): string | null {
  const parsed = writeFields.safeParse(input)
  return parsed.success ? parsed.data.content : null
}
