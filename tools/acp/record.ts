// Records scenarios against Copilot, Grok or fx into fixtures/acp/<agent>/<scenario>.jsonl. Copilot runs on the user's
// own login and every prompt counts against its quota; Grok and fx run signed out on a mock model. None runs in the
// tests or CI.
// Usage: bun tools/acp/record.ts <copilot|grok|fx> <scenario...> [--raw <folder>]
//        bun tools/acp/record.ts <copilot|grok|fx> <scenario...> --raw <folder> --scrub-only
// --raw keeps the unscrubbed recording, which names the user's own skills: only in a folder git ignores.
// --scrub-only writes the fixtures again from such a folder and starts no agent.
/* oxlint-disable no-await-in-loop */
import { spawnSync } from "node:child_process"
import { mkdir, readFile, rm, writeFile } from "node:fs/promises"
import { homedir, userInfo } from "node:os"
import { join } from "node:path"
import { secretsIn } from "../../src/agents/codex/fixture.ts"
import { parseJson } from "../../src/json.ts"
import { pick } from "../opencode/driver.ts"
import { startMock } from "../pi/mock.ts"
import { connect, type Line } from "./client.ts"
import { builtIn } from "./commands.ts"
import { accountNames, agentEnv, COMMANDS, isAgent, makeRoot, type AgentName } from "./env.ts"
import { fxScript } from "./fx-script.ts"
import { grokScript } from "./grok-script.ts"
import { scenarios, type Scenario } from "./scenarios.ts"
import { createScrubber } from "./scrub.ts"

const OUT = join(import.meta.dir, "..", "..", "fixtures", "acp")

function version(agent: AgentName): string {
  const [binary = ""] = COMMANDS[agent]
  const printed = spawnSync(binary, ["--version"], { encoding: "utf8" }).stdout
  return /\d+\.\d+\.\d+(?:-[0-9a-f]+)?/.exec(printed)?.[0] ?? "unknown"
}

async function record(agent: AgentName, scenario: Scenario): Promise<unknown[]> {
  const root = await makeRoot(scenario.name)
  const lines: Line[] = []
  const started = Date.now()
  let index = 0
  const signedOut = scenario.signedOut ?? false
  const script = agent === "copilot" || signedOut ? null : agent === "fx" ? fxScript : grokScript
  const mock = script && startMock(script, join(root.root, "bodies.jsonl"))
  const env = await agentEnv(agent, root, { signedOut, model: mock?.baseURL ?? null })
  const meta = { kind: "meta", scenario: scenario.name, [agent]: version(agent), root: root.root }
  try {
    await scenario.steps({
      agent,
      project: root.project,
      async open() {
        const d = connect({ command: COMMANDS[agent], cwd: root.project, env, index: index++, started, lines })
        await d.request("initialize", {
          protocolVersion: 1,
          clientCapabilities: {
            fs: { readTextFile: true, writeTextFile: true },
            terminal: true,
            elicitation: { form: {} },
          },
          clientInfo: { name: "yellowcode", version: "0" },
        })
        return d
      },
      running: (text) => spawnSync("pgrep", ["-f", text]).status === 0,
      stateFilesWith: (text) =>
        spawnSync("grep", ["-rl", "--exclude-dir=logs", text, "."], { cwd: root.state, encoding: "utf8" })
          .stdout.split("\n")
          .filter((path) => path !== ""),
      fileText: (path) => readFile(join(root.project, path), "utf8").catch(() => undefined),
    })
  } catch (error) {
    console.log(`${scenario.name}: stopped early: ${error instanceof Error ? error.message : String(error)}`)
  }
  await mock?.stop()
  await rm(root.root, { recursive: true, force: true })
  return [meta, ...lines]
}

async function scrubbed(agent: AgentName, rows: unknown[]): Promise<string> {
  const names = await accountNames()
  const root = String(pick(rows[0], "root"))
  const scrub = createScrubber({ agent, root, names, commands: builtIn[agent] })
  const text = `${rows.map(scrub).join("\n")}\n`
  const leaks = secretsIn(text, [homedir(), userInfo().username, ...names])
  if (leaks.length > 0) throw new Error(`not written, it holds ${[...new Set(leaks)].join(", ")}`)
  return text
}

async function readRows(path: string): Promise<unknown[]> {
  const rows = (await readFile(path, "utf8")).trim().split("\n").map(parseJson)
  return rows.map((row) => {
    if (!row.ok) throw new Error(`${path}: ${row.error}`)
    return row.value
  })
}

const args = process.argv.slice(2)
const rawAt = args.indexOf("--raw")
const raw = rawAt < 0 ? undefined : args[rawAt + 1]
const names = args.filter((arg, at) => !arg.startsWith("--") && (rawAt < 0 || at !== rawAt + 1))
const agent = names.shift()
const chosen = scenarios.filter(({ name, agent: only }) => names.includes(name) && (!only || only === agent))
if (!isAgent(agent) || chosen.length === 0 || chosen.length !== names.length)
  throw new Error(`usage: record.ts <copilot|grok|fx> <${scenarios.map((scenario) => scenario.name).join("|")}...>`)
const only = args.includes("--scrub-only")
if (only && !raw) throw new Error("--scrub-only needs --raw <folder>")

await mkdir(join(OUT, agent), { recursive: true })
if (raw) await mkdir(join(raw, agent), { recursive: true })
for (const scenario of chosen) {
  const file = `${agent}/${scenario.name}.jsonl`
  const kept = raw ? join(raw, file) : undefined
  const rows = only && kept ? await readRows(kept) : await record(agent, scenario)
  if (!only && kept) await writeFile(kept, `${rows.map((row) => JSON.stringify(row)).join("\n")}\n`)
  await writeFile(join(OUT, file), await scrubbed(agent, rows))
  console.log(`${agent} ${scenario.name}: ${rows.length - 1} messages`)
}
process.exit(0)
