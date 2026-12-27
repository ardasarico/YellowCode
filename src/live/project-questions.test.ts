import { expect, test } from "bun:test"
import { mkdtempSync, realpathSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { McpLaunch } from "../agent/agent.ts"
import { createSharedMcp, handover } from "../mcp/handover.ts"
import { loadShared, recordTrust } from "../mcp/trust.ts"
import { readMcpFile } from "../mcp/servers.ts"
import { createSession } from "../session/session.ts"
import { createAppAsks } from "./app-asks.ts"
import type { Live } from "./live.ts"
import { createProjectQuestions } from "./project-questions.ts"

test("after a /clear a changed .mcp.json is asked about, and its old servers are taken away meanwhile", () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "yc-clear-mcp-")))
  const file = join(dir, ".mcp.json")
  const answers = join(dir, "trust.json")
  const shared = () => loadShared(dir, answers, join(dir, "global.json"), true)
  writeFileSync(file, JSON.stringify({ mcpServers: { one: { command: "one" } } }))
  recordTrust(readMcpFile(file), true, answers)

  const given: McpLaunch[][] = []
  const store = createSession()
  const agent = {
    setMcpServers: (servers: McpLaunch[]) => {
      given.push(servers)
      return Promise.resolve({ ok: true, note: null })
    },
  }
  const mcp = createSharedMcp(handover(shared(), true))
  /* oxlint-disable typescript/no-unsafe-type-assertion */
  // SAFETY: the questions read no more of a Live than this.
  const live = { runner: { kind: { id: "claude", caps: { mcpServers: "live" } } }, agent, store, mcp } as Live
  /* oxlint-enable typescript/no-unsafe-type-assertion */
  const questions = createProjectQuestions({
    cwd: dir,
    live: () => live,
    asks: createAppAsks(),
    memory: { folder: dir, on: () => false },
    sharedFor: () => handover(shared(), true),
    startAgain: () => Promise.resolve(false),
  })

  questions.cleared(shared())
  expect(store.state.items).toHaveLength(0)

  writeFileSync(file, JSON.stringify({ mcpServers: { two: { command: "two" } } }))
  questions.cleared(shared())
  expect(store.state.items.map((id) => store.state.byId[id]?.kind)).toEqual(["ask"])
  expect(given).toEqual([[]])
})
