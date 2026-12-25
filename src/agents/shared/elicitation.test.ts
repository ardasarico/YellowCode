import { expect, test } from "bun:test"
import { schemaFields } from "./elicitation.ts"
import { formValues, problemOf, startEntry } from "../../agent/form.ts"

const schema = {
  properties: {
    port: { type: "integer", minimum: 1, maximum: 10 },
    mail: { type: "string", format: "email" },
    day: { type: "string", format: "date" },
    name: { type: "string", default: "demo" },
    live: { type: "boolean", default: false },
  },
  required: ["port"],
}

test("a form's values go as their fields are typed, and what a field does not take is held back", () => {
  const fields = schemaFields(schema) ?? []
  const problem = (key: string, text: string) => {
    const field = fields.find((one) => one.key === key)
    return field ? problemOf(field, { text, picked: [] }) : "no field"
  }
  expect([problem("port", ""), problem("port", "1.5"), problem("port", "11"), problem("port", "7")]).toEqual([
    "this one needs an answer",
    "enter a whole number",
    "enter 1 to 10",
    null,
  ])
  expect([problem("mail", "me"), problem("mail", ""), problem("day", "2026-02-30")]).toEqual([
    "enter an email address",
    null,
    "enter a date as YYYY-MM-DD",
  ])
  const entries = Object.fromEntries(fields.map((field) => [field.key, startEntry(field)]))
  expect(formValues(fields, { ...entries, port: { text: "7", picked: [] } })).toEqual({
    port: 7,
    name: "demo",
    live: false,
  })
  expect(schemaFields({ properties: { token: { type: "string", format: "password" } } })).toBeNull()
})

const refused = (key: string, field: object) => schemaFields({ properties: { [key]: field } }) === null

test("a text field named as a secret is secret without a mark", () => {
  expect([
    refused("v", { type: "string", title: "Password" }),
    refused("v", { type: "string", title: "API key" }),
    refused("githubToken", { type: "string" }),
    refused("max_tokens", { type: "integer" }),
    refused("token_url", { type: "string", format: "uri" }),
    refused("tokenizer", { type: "string" }),
  ]).toEqual([true, true, true, false, false, false])
})
