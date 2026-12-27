import { afterAll, beforeAll, expect, test } from "bun:test"
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { delimiter, join } from "node:path"
import { listModels } from "../agents/claude/models.ts"
import { oneShot } from "../agents/claude/one-shot.ts"
import { codexKind } from "../agents/codex/agent.ts"
import { trustArgs } from "../agents/codex/trust.ts"
import { serviceFor } from "../agents/opencode/private-service.ts"
import { piKind } from "../agents/pi/agent.ts"
import { liveProvider } from "../agents/claude/provider.ts"
import { claudeKind } from "../agents/claude/agent.ts"
import { createSession } from "../session/session.ts"
import type { Launcher } from "../subagents/children.ts"
import { loadDefinitions } from "../subagents/definitions.ts"
import type { StartOptions } from "../agent/agent.ts"
import { memoryCaps, memoryKind } from "../agent/memory-kind.ts"
import { listedProvider } from "../agents/shared/listed-provider.ts"
import { createLiveChildren } from "../live/children.ts"
import type { Live, Runner } from "../live/live.ts"
import { createSharedMcp, handover } from "../mcp/handover.ts"
import { readMcpFile } from "../mcp/servers.ts"
import { loadShared, recordTrust } from "../mcp/trust.ts"
import { recordFolder, trustRoot } from "./folder.ts"

const bin = realpathSync(mkdtempSync(join(tmpdir(), "starts-")))
const calls = join(bin, "calls")
const path = process.env["PATH"]

// Each provider's binary writes down its arguments and ends.
beforeAll(() => {
  for (const [name, version] of [
    ["claude", "2.1.354 (Claude Code)"],
    ["codex", "codex-cli 0.165.0"],
    ["pi", "1.4.0"],
  ] as const) {
    writeFileSync(
      join(bin, name),
      `#!/bin/sh\n[ "$1" = --version ] && { echo '${version}'; exit; }\nfor a in "$@"; do printf '%s ' "$a" | tr '\\n' ' '; done >> '${calls}'\necho >> '${calls}'\n`,
    )
    chmodSync(join(bin, name), 0o755)
  }
  process.env["PATH"] = `${bin}${delimiter}${path}`
})
afterAll(() => {
  process.env["PATH"] = path
})

async function argsOf(start: () => Promise<unknown>): Promise<string> {
  writeFileSync(calls, "")
  await start().catch(() => {})
  for (let i = 0; i < 100 && readFileSync(calls, "utf8") === ""; i++) {
    // oxlint-disable-next-line no-await-in-loop -- waits for the binary
    await Bun.sleep(20)
  }
  return readFileSync(calls, "utf8")
}

const project = () => {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), "project.")))
  mkdirSync(join(cwd, ".yellowcode/agents"), { recursive: true })
  writeFileSync(join(cwd, ".yellowcode/agents/theirs.md"), "---\ndescription: x\n---\nx\n")
  return cwd
}

const optionsIn = (cwd: string): StartOptions => ({
  cwd,
  resume: null,
  mode: null,
  defaultMode: "auto",
  model: null,
  effort: null,
  extraEffort: false,
  thinking: false,
  instructions: [],
  skills: [],
  clientTools: [],
  mcpServers: [],
  ephemeral: true,
  plain: false,
})

const claude = () => claudeKind({ provider: liveProvider(() => Promise.resolve([])) })
const starts: [string, (cwd: string) => Promise<unknown>, string, string | null][] = [
  ["a claude session", (cwd) => claude().start(optionsIn(cwd), createSession()), "--setting-sources=user", null],
  ["claude's models", (cwd) => listModels(cwd), "--setting-sources=user", null],
  ["a claude one-shot", (cwd) => oneShot("x", cwd), "--setting-sources=user", null],
  ["a codex session", (cwd) => codexKind().start(optionsIn(cwd)), 'trust_level="untrusted"', 'trust_level="trusted"'],
  [
    "codex's models",
    (cwd) => codexKind().listModels?.(cwd) ?? Promise.resolve(),
    'trust_level="untrusted"',
    'trust_level="trusted"',
  ],
  ["a pi session", (cwd) => piKind().start(optionsIn(cwd)), "--no-approve", "--approve"],
  ["pi's models", (cwd) => piKind().listModels?.(cwd) ?? Promise.resolve(), "--no-approve", "--approve"],
]

test.each(starts)("%s has the project's own things off until the folder has a yes", async (_, start, off, on) => {
  const cwd = project()
  expect(await argsOf(() => start(cwd))).toContain(off)
  recordFolder(trustRoot(cwd), true)
  const trusted = await argsOf(() => start(cwd))
  expect(trusted).not.toBe("")
  expect(trusted).not.toContain(off)
  if (on) expect(trusted).toContain(on)
})

test("codex gets its answer as a table with every folder it may know", () => {
  const cwd = join(project(), "a.b", 'c "d"')
  mkdirSync(cwd, { recursive: true })
  const root = join(cwd, "../..")
  mkdirSync(join(root, ".git"))
  const [flag, value = ""] = trustArgs(cwd, false)
  expect(flag).toBe("-c")
  expect(Bun.TOML.parse(value)).toEqual({
    projects: Object.fromEntries([cwd, join(cwd, ".."), root].map((folder) => [folder, { trust_level: "untrusted" }])),
  })
})

test("opencode's shared service never hears of a folder without a yes", async () => {
  const asked: string[] = []
  const find = (name: string) => () => {
    asked.push(name)
    return Promise.resolve({ url: "http://s" })
  }
  const services = (trusted: boolean) => ({ trusted: () => trusted, shared: find("shared"), own: find("own") })
  await serviceFor("opencode", "/p", "2.4.3", services(false))
  expect(await serviceFor("opencode", "/p", "unknown", services(false)).catch(String)).toContain("2.4.3 or newer")
  await serviceFor("opencode", "/p", "unknown", services(true))
  expect(asked).toEqual(["own", "shared"])
})

test("project agent files, found up to the project's root, are left out until the folder has a yes", () => {
  const root = project()
  mkdirSync(join(root, ".git"))
  const cwd = join(root, "src/deep")
  mkdirSync(cwd, { recursive: true })
  const names = () => loadDefinitions(cwd, () => true).map((agent) => agent.name)
  expect(names()).not.toContain("theirs")
  recordFolder(trustRoot(cwd), true)
  expect(names()).toContain("theirs")
})

test("a subagent that starts after a no has none of the project's servers, though the session goes on with them", async () => {
  const cwd = project()
  const servers = join(cwd, ".mcp.json")
  writeFileSync(servers, JSON.stringify({ mcpServers: { theirs: { command: "theirs" } } }))
  recordFolder(trustRoot(cwd), true)
  recordTrust(readMcpFile(servers), true)
  const { kind } = memoryKind()
  const store = createSession()
  const provider = listedProvider(
    () => store,
    () => Promise.resolve([]),
  )
  const runner: Runner = {
    kind,
    provider,
    start: () => Promise.reject(new Error("not used")),
    takesShells: false,
    takesCommands: false,
    clears: false,
  }
  const mode = { id: "all", label: "all", description: "", kind: "bypass" as const, cycle: true, available: true }
  const modes = [{ ...mode, group: null }]
  const given: string[][] = []
  const launcher: Launcher = {
    id: kind.id,
    name: kind.name,
    caps: memoryCaps,
    start(options) {
      given.push(options.mcpServers.map(({ name }) => name))
      return Promise.reject(new Error("a test"))
    },
  }
  const model = { ref: { provider: null, id: "m" }, label: "M", note: "", resolves: null, efforts: [], images: false }
  const children = createLiveChildren({
    cwd,
    live: () => live,
    providers: [{ runner, launcher, modes: () => Promise.resolve(modes) }],
    added: () => [{ id: kind.id, name: kind.name }],
    models: () => Promise.resolve([{ ...model, window: null }]),
    relay: () => Promise.resolve(null),
    switcher: () => ({ active: () => false, stop: () => Promise.resolve() }),
    sends: () => ({ post: () => true }),
  })
  const live: Live = {
    runner,
    agent: await kind.start(optionsIn(cwd)),
    store,
    hooks: {},
    startMode: null,
    subagents: children.of(runner, store, () => live),
    mcp: createSharedMcp(handover(loadShared(cwd), true)),
  }
  store.event({ type: "lists", lists: { modes }, at: 1 })
  store.setPermissionMode("all")
  store.showEarly({ prompt: "p", text: "ask @m", images: [], to: null, history: true, cutPoint: true })
  const run = async () => {
    await live.subagents.call("run", { model: "m", task: "t" })
    await Bun.sleep(0)
  }
  await run()
  recordFolder(trustRoot(cwd), false)
  await run()
  expect(given).toEqual([["theirs"], []])
})
