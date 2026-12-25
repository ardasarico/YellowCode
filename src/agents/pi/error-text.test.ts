import { expect, test } from "bun:test"
import { plainError } from "./error-text.ts"

const KEY = `gk_${"a1B2".repeat(12)}`

test("a provider's error reads as its message, with no key in it", () => {
  const body = { error: { message: `Your API key ${KEY} has expired`, code: "api_key_expired" } }
  expect(plainError(`401: ${JSON.stringify(body)}`)).toBe("Error 401: Your API key … has expired")
  expect(plainError(`401 {"type":"error","error":{"type":"authentication_error","message":"invalid x-api-key"}}`)).toBe(
    "Error 401: invalid x-api-key",
  )
  // Google's message is the body once more.
  expect(plainError(`400: ${JSON.stringify({ error: { message: JSON.stringify(body) } })}`)).not.toContain("{")
  expect(plainError(`401: {"error":{"message":"Wrong key","param":"${"x".repeat(50)}... [truncated 9 chars]`)).toBe(
    "Error 401: Wrong key",
  )
  expect(plainError('OpenAI API error (401): {"code":"api_key_expired"}\nCheck your usage: https://a.b')).toBe(
    "OpenAI API error (401): api key expired\nCheck your usage: https://a.b",
  )
  expect(plainError("Incorrect API key provided: sk-pr****wxyz.")).toBe("Incorrect API key provided: ….")
  expect(plainError("fetch failed")).toBe("fetch failed")
})
