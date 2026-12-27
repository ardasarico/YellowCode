import { expect, test } from "bun:test"
import { plainError, signInProblem } from "./error-text.ts"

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

test("pi's lines about a missing key become one that fits above the prompt", () => {
  const said = "No API key found for the selected model.\n\nUse /login to log into a provider. See:\n  /x/providers.md"
  expect(signInProblem(said)).toBe("Pi is not signed in. Run `pi`, then /login")
  expect(signInProblem('No API key found for "groq".\n\nUse /login')).toBe(
    "Pi has no key for groq. Run `pi`, then /login",
  )
  expect(signInProblem("Request timed out")).toBe("Request timed out")
})
