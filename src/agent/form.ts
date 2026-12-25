// What the user put into a form's fields, and whether it is what each field asks for.
import type { FieldValue, FormField } from "./ask.ts"

// A field as the user has it: the typed text, and the options picked by index.
export type Entry = { text: string; picked: number[] }

type Choice = { value: string | boolean; label: string; description: string | null }

const TOGGLE: Choice[] = [
  { value: true, label: "Yes", description: null },
  { value: false, label: "No", description: null },
]

export function choicesOf({ control }: FormField): Choice[] {
  if (control.type === "toggle") return TOGGLE
  return control.type === "choice" ? control.options : []
}

// Text and numbers are typed, and so is an answer of the user's own to a choice that takes one.
export const typed = ({ control }: FormField) =>
  control.type === "text" || control.type === "number" || (control.type === "choice" && control.custom)

export const takesValue = ({ control }: FormField) => control.type !== "link"

export function startEntry(field: FormField): Entry {
  const given = field.default === null ? [] : [field.default].flat()
  const picked = choicesOf(field).flatMap((choice, index) => (given.some((one) => one === choice.value) ? [index] : []))
  const text = field.control.type === "text" || field.control.type === "number" ? given.join("") : ""
  return { text, picked }
}

// Undefined while the field is left empty.
export function valueOf(field: FormField, entry: Entry): FieldValue | undefined {
  const { control } = field
  const own = entry.text.trim()
  if (control.type === "link") return undefined
  if (control.type === "text") return own === "" ? undefined : entry.text
  if (control.type === "number") return own === "" ? undefined : Number(own)
  const picked = entry.picked.toSorted((a, b) => a - b).flatMap((index) => choicesOf(field)[index]?.value ?? [])
  if (control.type === "toggle") return picked[0]
  const custom = control.custom && own !== "" ? [own] : []
  const all = [...picked.map(String), ...custom]
  if (control.multi) return all.length > 0 ? all : undefined
  return all[0]
}

const DATE = /^\d{4}-\d{2}-\d{2}$/
const DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/

const real = (date: string) => {
  const time = Date.parse(`${date}T00:00:00Z`)
  return !Number.isNaN(time) && new Date(time).toISOString().startsWith(date)
}

type Format = "email" | "uri" | "date" | "date-time"

const FORMATS: Record<Format, { example: string; problem: string; fits(text: string): boolean }> = {
  email: {
    example: "name@example.com",
    problem: "enter an email address",
    fits: (text) => /^[^\s@]+@[^\s@]+$/.test(text),
  },
  uri: { example: "https://…", problem: "enter a full address, such as https://…", fits: (text) => URL.canParse(text) },
  date: {
    example: "YYYY-MM-DD",
    problem: "enter a date as YYYY-MM-DD",
    fits: (text) => DATE.test(text) && real(text),
  },
  "date-time": {
    example: "YYYY-MM-DDThh:mmZ",
    problem: "enter a date and time as YYYY-MM-DDThh:mmZ",
    fits: (text) => DATE_TIME.test(text) && real(text.slice(0, 10)) && !Number.isNaN(Date.parse(text)),
  },
}

// "1 to 10", "at least 3 characters".
function limits(min: number | null, max: number | null, unit = ""): string | null {
  const of = (count: number) => (unit ? `${count} ${unit}${count === 1 ? "" : "s"}` : `${count}`)
  if (min !== null && max !== null) return min === max ? of(min) : `${min} to ${of(max)}`
  if (min !== null) return `at least ${of(min)}`
  return max === null ? null : `at most ${of(max)}`
}

// What the empty field shows.
export function hintOf({ control }: FormField): string {
  if (control.type === "number") {
    const range = limits(control.min, control.max)
    const what = control.integer ? "a whole number" : "a number"
    return range ? `${what}, ${range}` : what
  }
  if (control.type !== "text") return "or type your own answer…"
  if (control.placeholder) return control.placeholder
  if (control.format) return FORMATS[control.format].example
  return limits(control.minLength, control.maxLength, "character") ?? "type your answer…"
}

const within = (value: number, min: number | null, max: number | null) =>
  (min === null || value >= min) && (max === null || value <= max)

// Why the field cannot go as it is; null when it can.
export function problemOf(field: FormField, entry: Entry): string | null {
  const { control } = field
  const value = valueOf(field, entry)
  if (value === undefined) return field.required && takesValue(field) ? "this one needs an answer" : null
  if (control.type === "number") {
    const number = Number(value)
    if (!Number.isFinite(number)) return "enter a number"
    if (control.integer && !Number.isInteger(number)) return "enter a whole number"
    return within(number, control.min, control.max) ? null : `enter ${limits(control.min, control.max)}`
  }
  if (control.type === "text") {
    const text = String(value)
    if (!within(Array.from(text).length, control.minLength, control.maxLength))
      return `enter ${limits(control.minLength, control.maxLength, "character")}`
    const format = control.format ? FORMATS[control.format] : null
    return format && !format.fits(text) ? format.problem : null
  }
  if (control.type === "choice" && Array.isArray(value) && !within(value.length, control.min, control.max))
    return `pick ${limits(control.min, control.max)}`
  return null
}

function holds(condition: FormField["when"][number], value: FieldValue | undefined): boolean {
  if (value === undefined) return false
  const same = Array.isArray(value) ? value.includes(String(condition.value)) : value === condition.value
  return condition.op === "eq" ? same : !same
}

// The fields to ask now: one with conditions shows only while they all hold.
export function shownFields(fields: readonly FormField[], entries: Readonly<Record<string, Entry>>): FormField[] {
  const values = new Map<string, FieldValue | undefined>()
  return fields.filter((field) => {
    const shown = field.when.every((condition) => holds(condition, values.get(condition.key)))
    const entry = entries[field.key]
    if (shown && entry) values.set(field.key, valueOf(field, entry))
    return shown
  })
}

// What goes to the agent: every shown field that has a value.
export function formValues(
  fields: readonly FormField[],
  entries: Readonly<Record<string, Entry>>,
): Record<string, FieldValue> {
  return Object.fromEntries(
    shownFields(fields, entries).flatMap((field): [string, FieldValue][] => {
      const entry = entries[field.key]
      const value = entry ? valueOf(field, entry) : undefined
      return value === undefined ? [] : [[field.key, value]]
    }),
  )
}
