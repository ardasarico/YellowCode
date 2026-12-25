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
import { loadDefinitions } from "../subagents/definitions.ts"
import type { StartOptions } from "../agent/agent.ts"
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
  await serviceFor("opencode", "/p", "2.5.0", services(false))
  expect(await serviceFor("opencode", "/p", "2.4.2", services(false)).catch(String)).toContain("2.4.3 or newer")
  await serviceFor("opencode", "/p", "2.0.0", services(true))
  expect(asked).toEqual(["own", "own", "shared"])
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
