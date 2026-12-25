// An opencode server of this YellowCode's own, with every project's config off: for a folder the user has not trusted.
// opencode turns project config off for a whole service, and the shared one may never see the folder, since it loads the
// folder's plugins and MCP servers on the first read. It starts as opencode's own --standalone does, keeps the user's
// config and sessions, and ends when its stdin closes, which it does with this process.
import { homedir } from "node:os"
import { z } from "zod"
import { parseJson } from "../../json.ts"
import { log } from "../../log/log.ts"
import { folderTrusted } from "../../trust/folder.ts"
import { UNKNOWN_VERSION } from "../shared/version.ts"
import { findService, runningService } from "./service.ts"
import { type Endpoint, httpTransport } from "./transport.ts"
import { answerOf, dataOf } from "./wire/envelope.ts"

// The oldest opencode seen to keep project config off with the variable below; an older one may load it all the same.
const OLDEST = [2, 4, 3]
const READY_MS = 15_000
const Ready = z.object({ url: z.string() })

function keepsProjectOff(version: string): boolean {
  const parts = version.split(".").map((part) => Number.parseInt(part, 10))
  for (const [index, least] of OLDEST.entries()) {
    const part = parts[index] ?? 0
    if (part !== least) return part > least
  }
  return true
}

const tooOld = (version: string) =>
  `${version === UNKNOWN_VERSION ? "YellowCode cannot read opencode's version" : `opencode ${version} is installed`}; ` +
  `${OLDEST.join(".")} or newer is needed in a folder you have not trusted. Run \`opencode upgrade\`.`

// The stream is left open: closing it could end a server that writes later.
async function firstLine(stream: ReadableStream<Uint8Array>): Promise<string> {
  const reader = stream.getReader()
  const decoder = new TextDecoder()
  let text = ""
  while (!text.includes("\n")) {
    // oxlint-disable-next-line no-await-in-loop -- reads in order
    const { value, done } = await reader.read()
    if (done) break
    text += decoder.decode(value, { stream: true })
  }
  return text.split("\n")[0] ?? ""
}

type Services = {
  trusted(cwd: string): boolean
  shared(binary: string): Promise<Endpoint>
  own(binary: string): Promise<Endpoint>
}

const real: Services = {
  trusted: (cwd) => folderTrusted(cwd),
  shared: (binary) => findService(binary),
  own: (binary) => privateService(binary),
}

// The service that may see `cwd`.
export async function serviceFor(binary: string, cwd: string, version: string, services = real): Promise<Endpoint> {
  if (services.trusted(cwd)) return services.shared(binary)
  if (!keepsProjectOff(version)) throw new Error(tooOld(version))
  return services.own(binary)
}

// The one that may see `cwd` and runs already; null without one.
export const runningFor = (cwd: string): Promise<Endpoint | null> =>
  folderTrusted(cwd) ? runningService() : Promise.resolve(null)

let running: Promise<Endpoint> | null = null

// One for the app's life; a server that ended is started again. The user's own MCP servers that start a program would
// run in the folder, so this one leaves them off by name, and a first one, which loads no folder of the user's and
// starts nothing, tells the names.
function privateService(binary: string): Promise<Endpoint> {
  running ??= (async () => {
    const first = await launch(binary, [], [denied("mcp.use", "*"), denied("plugin.use", "*")])
    const off = await programServers(first.endpoint).finally(first.close)
    const { endpoint, exited } = await launch(binary, off)
    void exited.then(() => (running = null))
    log.info("opencode: private server started", { mcpOff: off.length })
    return { ...endpoint, off }
  })().catch((error: unknown) => {
    running = null
    throw error
  })
  return running
}

const denied = (action: string, resource: string) => ({ action, resource, effect: "deny" })

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

// The config the user gives opencode in its variable, with the servers of `names` off. The policy goes last, where it
// wins. It is not enough alone: opencode 2.4.3 starts a denied server when another one is added while the folder loads.
// So a disabled one takes the place of each.
export function withServersOff(given: string | undefined, names: readonly string[], policies: unknown[] = []): string {
  const json = parseJson(given || "{}")
  if (!json.ok || !isObject(json.value)) log.warn("opencode: OPENCODE_CONFIG_CONTENT is no JSON object and is left out")
  const config = json.ok && isObject(json.value) ? json.value : {}
  const mcp = isObject(config["mcp"]) ? config["mcp"] : {}
  const servers = isObject(mcp["servers"]) ? mcp["servers"] : {}
  const theirs = z.array(z.unknown()).catch([]).parse(config["policies"])
  const standIns: Record<string, unknown> = Object.fromEntries(
    names.map((name) => [name, { type: "local", command: ["true"], disabled: true }]),
  )
  return JSON.stringify({
    ...config,
    mcp: { ...mcp, servers: { ...servers, ...standIns } },
    policies: [...theirs, ...policies, ...names.map((name) => denied("mcp.use", name))],
  })
}

const Documents = z.array(
  z.object({
    info: z
      .object({
        mcp: z.object({ servers: z.record(z.string(), z.object({ type: z.string().optional() })) }).optional(),
      })
      .optional(),
  }),
)

// The names of the user's own servers that are no remote ones. The reply holds their commands and environments, which go
// no further than this.
async function programServers(endpoint: Endpoint): Promise<string[]> {
  const reply = await httpTransport(endpoint, "/").request({ method: "GET", path: "/api/config" })
  const answer = answerOf(reply, z.union([Documents, dataOf(Documents)]), "config")
  if (answer.kind !== "ok") throw new Error("opencode did not say which MCP servers it has")
  const rows = Array.isArray(answer.value) ? answer.value : answer.value.data
  const all = rows.flatMap((row) => Object.entries(row.info?.mcp?.servers ?? {}))
  return [...new Set(all.flatMap(([name, server]) => (server.type === "remote" ? [] : [name])))]
}

async function launch(binary: string, off: readonly string[], policies?: unknown[]) {
  const password = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url")
  const server = Bun.spawn([binary, "serve", "--stdio", "--port", "0"], {
    // Not the project's folder, which it is told with each request.
    cwd: homedir(),
    env: {
      ...process.env,
      OPENCODE_PASSWORD: password,
      OPENCODE_CONFIG_PROJECT_DISABLE: "1",
      OPENCODE_CONFIG_CONTENT: withServersOff(process.env["OPENCODE_CONFIG_CONTENT"], off, policies),
    },
    stdin: "pipe",
    stdout: "pipe",
    stderr: "ignore",
  })
  const timer = setTimeout(() => server.kill(), READY_MS)
  const line = await firstLine(server.stdout).finally(() => clearTimeout(timer))
  const json = parseJson(line)
  const ready = json.ok ? Ready.safeParse(json.value) : null
  if (!ready?.success) {
    server.kill()
    // Its output is not passed on.
    log.warn("opencode: its private server did not start")
    throw new Error("opencode's server did not start")
  }
  const endpoint: Endpoint = { url: ready.data.url, auth: { type: "basic", username: "opencode", password } }
  return { endpoint, exited: server.exited, close: () => server.kill() }
}
