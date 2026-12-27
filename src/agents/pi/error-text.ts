// A provider's error in plain words. Pi gives it as the status and the reply's whole body, which is mostly JSON.
import { isRecord, parseJson } from "../../json.ts"
import { maskSecrets } from "../../memory/store.ts"

// A key a provider shortened itself, and a long one of a kind maskSecrets does not know.
const SHORTENED = /[\w-]*\*{3,}[\w*-]*/g
const OPAQUE = /\b(?=\w*\d)(?=\w*[A-Za-z])\w{32,}\b/g
// In a body that Pi cut.
const MESSAGE = /"message"\s*:\s*"((?:[^"\\]|\\.)+)"/

const masked = (text: string) => maskSecrets(text).replace(SHORTENED, "…").replace(OPAQUE, "…")

// What a body says went wrong: its innermost message, else the name of the error.
function saidIn(body: unknown): string | null {
  if (typeof body === "string") {
    const json = body.trimStart().startsWith("{") ? parseJson(body) : null
    return (json?.ok ? saidIn(json.value) : null) ?? (body.trim() || null)
  }
  if (!isRecord(body)) return null
  for (const key of ["error", "message", "detail"]) {
    const said = saidIn(body[key])
    if (said !== null) return said
  }
  const name = [body["code"], body["type"]].find((one) => typeof one === "string" && one !== "error")
  return typeof name === "string" ? name.replaceAll("_", " ") : null
}

function split(text: string): { lead: string; said: string; rest: string } | null {
  const from = text.indexOf("{")
  const to = text.lastIndexOf("}") + 1
  if (from < 0) return null
  const lead = text.slice(0, from).replace(/[\s:]+$/, "")
  const body = to > from ? parseJson(text.slice(from, to)) : null
  if (body?.ok) {
    const said = saidIn(body.value)
    return said === null ? null : { lead, said, rest: text.slice(to).trim() }
  }
  const cut = parseJson(`"${MESSAGE.exec(text)?.[1] ?? ""}"`)
  return cut.ok && typeof cut.value === "string" && cut.value !== "" ? { lead, said: cut.value, rest: "" } : null
}

export function plainError(text: string): string {
  const found = split(text)
  if (!found) return masked(text)
  const { lead, said, rest } = found
  const start = /^\d+$/.test(lead) ? `Error ${lead}` : lead
  return masked([start === "" ? said : `${start}: ${said}`, rest].filter(Boolean).join("\n"))
}

// Pi's several lines about a missing key, which end in paths to its docs, as one line that fits above the prompt.
export function signInProblem(text: string): string {
  if (!/^No (API key found|model selected)/.test(text)) return text
  const provider = /^No API key found for "?([\w.-]+)"?\./.exec(text)?.[1]
  return provider && provider !== "unknown"
    ? `Pi has no key for ${provider}. Run \`pi\`, then /login`
    : "Pi is not signed in. Run `pi`, then /login"
}
