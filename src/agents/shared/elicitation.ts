// An MCP elicitation's JSON schema as a form's fields, for the agents that pass one on.
import type { FormField } from "../../agent/ask.ts"
import { isRecord } from "../../json.ts"

const text = (value: unknown) => (typeof value === "string" ? value : null)
const count = (value: unknown) => (typeof value === "number" ? value : null)
const strings = (value: unknown) => (Array.isArray(value) ? value.filter((one) => typeof one === "string") : [])

type Choice = { value: string; label: string; description: null }

// An enum's choices: `oneOf` / `anyOf` const and title, or `enum` with `enumNames`.
function choicesOf(schema: Record<string, unknown>): Choice[] | null {
  const titled = Array.isArray(schema["oneOf"])
    ? schema["oneOf"]
    : Array.isArray(schema["anyOf"])
      ? schema["anyOf"]
      : null
  if (titled)
    return titled.flatMap((entry) => {
      if (!isRecord(entry) || text(entry["const"]) === null) return []
      const value = String(entry["const"])
      return [{ value, label: text(entry["title"]) ?? value, description: null }]
    })
  if (!Array.isArray(schema["enum"])) return null
  const names = strings(schema["enumNames"])
  return strings(schema["enum"]).map((value, index) => ({ value, label: names[index] ?? value, description: null }))
}

const FORMATS = ["email", "uri", "date", "date-time"] as const

// The marks a schema puts on a value that must not be seen.
const secret = (schema: Record<string, unknown>) =>
  schema["format"] === "password" ||
  ["writeOnly", "secret", "isSecret", "x-secret"].some((mark) => schema[mark] === true)

function controlOf(schema: Record<string, unknown>): { control: FormField["control"]; default: FormField["default"] } {
  const items = isRecord(schema["items"]) ? schema["items"] : null
  const multi = schema["type"] === "array" && items !== null
  const options = choicesOf(multi && items ? items : schema)
  const given = schema["default"]
  if (options) {
    const limits = { min: count(schema["minItems"]), max: count(schema["maxItems"]) }
    const control = { type: "choice" as const, multi, options, custom: false, ...limits }
    return { control, default: multi ? (Array.isArray(given) ? strings(given) : null) : text(given) }
  }
  const type = schema["type"]
  if (type === "boolean") return { control: { type: "toggle" }, default: typeof given === "boolean" ? given : null }
  if (type === "number" || type === "integer") {
    const range = { min: count(schema["minimum"]), max: count(schema["maximum"]) }
    return { control: { type: "number", integer: type === "integer", ...range }, default: count(given) }
  }
  const format = text(schema["format"])
  const control = {
    type: "text" as const,
    format: FORMATS.find((known) => known === format) ?? null,
    minLength: count(schema["minLength"]),
    maxLength: count(schema["maxLength"]),
    placeholder: null,
  }
  return { control, default: text(given) }
}

// A name that tells of a secret, for a text that carries no mark.
const SECRET_NAME = /\b(?:password|passwd|passphrase|secret|token|api ?keys?|(?:private|access) key|credentials?)\b/i

function namedSecret(key: string, schema: Record<string, unknown>): boolean {
  const { control } = controlOf(schema)
  if (control.type !== "text" || control.format !== null) return false
  const name = `${key} ${text(schema["title"]) ?? ""}`.replace(/([a-z\d])([A-Z])/g, "$1 $2").replace(/[_-]+/g, " ")
  return SECRET_NAME.test(name)
}

// The fields in the schema's order; null when one is secret, as such a form is never shown.
export function schemaFields(schema: unknown): FormField[] | null {
  if (!isRecord(schema) || !isRecord(schema["properties"])) return []
  const required = new Set(strings(schema["required"]))
  const properties = Object.entries(schema["properties"]).flatMap(([key, inner]) =>
    isRecord(inner) ? [{ key, inner }] : [],
  )
  const hidden = properties.some(
    ({ key, inner }) =>
      secret(inner) || (isRecord(inner["items"]) && secret(inner["items"])) || namedSecret(key, inner),
  )
  if (hidden) return null
  return properties.map(({ key, inner }) => {
    const { control, default: given } = controlOf(inner)
    const title = text(inner["title"]) ?? key
    const description = text(inner["description"])
    return { key, title, description, required: required.has(key), when: [], control, default: given }
  })
}

// A page the user opens, such as a sign-in; it takes no value.
export const linkField = (url: string): FormField => ({
  key: "url",
  title: "Open",
  description: null,
  control: { type: "link", url },
  required: false,
  default: null,
  when: [],
})

export const secretNotice = (server: string) =>
  `The ${server} MCP server asked for a secret in a form. YellowCode does not take secrets, so it said no.`
