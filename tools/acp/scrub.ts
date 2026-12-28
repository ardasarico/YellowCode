// Makes an ACP recording fit for the public repo: paths, account names and ids become placeholders, credentials and
// everything the user added to the agent (commands, skills, other sessions) is dropped.
import { homedir, hostname, tmpdir, userInfo } from "node:os"
import { join } from "node:path"
import { pick } from "../opencode/driver.ts"
import type { AgentName } from "./env.ts"
import { isRecord } from "../../src/json.ts"

export type ScrubContext = {
  agent: AgentName
  root: string
  // Names of the user's account.
  names: readonly string[]
  // The agent's own commands; any other is the user's or a plugin's.
  commands: ReadonlySet<string>
}

const SECRET = /token$|secret|password|api_?key|authorization|cookie|credential/i
// Grok's handshake: the machine's own name or address, which sign-in it would take, and the model list a second time.
const DROPPED = new Set(["hostname", "defaultAuthMethodId", "x.ai/sessionConfig"])
// Clocks, which differ on every run.
const CLOCK = /(?:Ms|_ms)$/
const BINARY = /[^"\s]*\/node_modules\/@github\/[^"\s]*/g
// Which models an account has is its own business; a few show the shape.
const MODELS = new Set(["models", "availableModels"])
const UUID = /(?<![0-9a-f])[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?![0-9a-f])/gi
const TIME = /\b20\d\d-\d\d-\d\dT[\d:.]+(?:Z|\+00:00)/g
// Copilot saves a prompt's image under a random name.
const IMAGE = /(?:ac)?p-resource-[0-9a-f]{32}|sha256:[0-9a-f]{64}/g
// fx's name for each message, and for the file with a command's output.
const MESSAGE = /"messageId":"[0-9a-f]{32}"/g
const OUTPUT = /fx-command-replay-[\w-]+\.bin/g
// Tool call ids, in the forms the agents' models give them.
const CALL_ID = /(?:call|toolu)_[A-Za-z0-9]{16,}/g

const numbered = (seen: Map<string, string>, found: string, name: (n: number) => string): string => {
  const known = seen.get(found) ?? name(seen.size + 1)
  seen.set(found, known)
  return known
}

export function createScrubber(context: ScrubContext): (line: unknown) => string {
  const ids = new Map<string, string>()
  const calls = new Map<string, string>()
  const own = new Set<string>()
  const messages = new Map<string, string>()
  // Grok names a project's folder after its path.
  const slug = context.root.slice(1).replace(/[^A-Za-z0-9]+/g, "-")
  const swaps: [string, string][] = [
    [context.root, "<root>"],
    [context.root.replace(/^\/private/, ""), "<root>"],
    [slug, "<root-slug>"],
    [tmpdir().replace(/\/$/, ""), "<tmp>"],
    [join(import.meta.dir, "..", ".."), "<repo>"],
    [process.execPath, "<bun>"],
    [homedir(), "<home>"],
    ...[...context.names, hostname(), userInfo().username]
      .filter((name) => name.length >= 4)
      .map((name): [string, string] => [name, "<user>"]),
  ]

  function clean(value: unknown, key = ""): unknown {
    if (Array.isArray(value)) {
      if (key === "availableCommands") return value.filter((row) => context.commands.has(String(pick(row, "name"))))
      if (key === "sessions") return value.filter((row) => own.has(String(pick(row, "sessionId"))))
      return (MODELS.has(key) ? value.slice(0, 4) : value).map((item) => clean(item))
    }
    if (typeof value === "number" && CLOCK.test(key)) return 0
    if (!isRecord(value)) return value
    return Object.fromEntries(
      Object.entries(value)
        .filter(([name]) => !DROPPED.has(name))
        .map(([name, inner]) => [
          name,
          SECRET.test(name) && typeof inner === "string"
            ? "<dropped>"
            : clean(inner, name === "options" && value["id"] === "model" ? "models" : name),
        ]),
    )
  }

  return (line) => {
    const id = pick(line, "msg", "result", "sessionId")
    if (typeof id === "string") own.add(id)
    let text = JSON.stringify(clean(line))
    for (const [from, to] of swaps) text = text.replaceAll(from, to)
    // fx's sessions have short names, which no pattern tells.
    if (context.agent === "fx") [...own].forEach((one, at) => (text = text.replaceAll(one, `session-${at + 1}`)))
    return text
      .replace(BINARY, "<copilot>")
      .replace(TIME, "2026-01-01T00:00:00.000Z")
      .replace(IMAGE, "<image>")
      .replace(MESSAGE, (found) => numbered(messages, found, (n) => `"messageId":"message-${n}"`))
      .replace(OUTPUT, "<output>")
      .replace(/127\.0\.0\.1:\d+/g, "127.0.0.1:<port>")
      .replace(UUID, (found) =>
        numbered(ids, found.toLowerCase(), (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`),
      )
      .replace(CALL_ID, (found) => numbered(calls, found, (n) => `call_${n}`))
  }
}
