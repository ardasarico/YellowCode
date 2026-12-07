import { expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { instructionsFor } from "../../agent/yellowcode-prompt.ts"
import type { StartOptions } from "../../agent/agent.ts"
import { memoryLaunch } from "../../memory/server.ts"
import { MEMORY_SERVER } from "../../memory/tools.ts"
import { queue, type Transport } from "../codex/transport.ts"
import { openArgs, piKind, pluginArgs } from "./agent.ts"
import { PI } from "./caps.ts"
import { piMcp } from "./mcp.ts"
import { promptMap } from "./prompts.ts"

const OPTIONS: StartOptions = {
  cwd: "/project",
  resume: null,
  mode: null,
  defaultMode: null,
  model: null,
  effort: null,
  extraEffort: false,
  thinking: false,
  instructions: [],
  skills: [],
  clientTools: [],
  mcpServers: [],
  ephemeral: false,
  plain: false,
}

test("a session pi does not keep, and a plain one, start with their flags", () => {
  const ours = ["--append-system-prompt", instructionsFor([])]
  expect(openArgs(OPTIONS)).toEqual(ours)
  expect(openArgs({ ...OPTIONS, ephemeral: true })).toEqual(["--no-session", ...ours])
  expect(openArgs({ ...OPTIONS, plain: true })).toEqual(["--no-extensions", "--no-mcp", ...ours])
})

test("plugins off keeps pi's built-in extensions, and its MCP only where the start leaves it on", () => {
  const off = { ...OPTIONS, ownPlugins: false }
  expect(pluginArgs(OPTIONS, "1.4.0", [])).toEqual([])
  const builtIn = ["-e", "builtin:llama.cpp", "-e", "builtin:codemode", "-e", "builtin:tool-search"]
  expect(pluginArgs(off, "1.4.0", [])).toEqual(["--no-extensions", ...builtIn, "-e", "builtin:mcp"])
  expect(pluginArgs(off, "1.4.0", ["--no-mcp"])).toEqual(["--no-extensions", ...builtIn])
  expect(pluginArgs(off, "1.3.0", [])).toEqual([])
})

test("the memory server reaches pi with plugins off, whether pi's own MCP is on or off", () => {
  for (const ownMcp of [undefined, { on: false, project: [] }]) {
    const options = { ...OPTIONS, ownPlugins: false, ownMcp, mcpServers: [memoryLaunch("/memory")] }
    const mcp = piMcp(options, "1.4.0")
    const args = pluginArgs(options, "1.4.0", mcp.flags)
    expect(mcp.extension?.servers).toHaveProperty(MEMORY_SERVER)
    expect(args).toContain("builtin:codemode")
    expect(mcp.extension?.replace || args.includes("builtin:mcp")).toBe(true)
  }
})

// A pi that answers the commands a rewind sends; its fork moves it to a second session.
function fakePi() {
  const messages = queue<unknown>()
  const sent: Record<string, unknown>[] = []
  let session = "s1"
  const data = (message: Record<string, unknown>) => {
    if (message["type"] === "fork") session = "s2"
    if (message["type"] === "get_state") return { sessionId: session }
    if (message["type"] === "get_fork_messages") return { messages: [{ entryId: "e1", text: "ONE" }] }
    return message["type"] === "fork" ? { text: "ONE", cancelled: false } : {}
  }
  const transport: Transport = {
    messages: messages.items,
    send(message) {
      if (typeof message !== "object" || message === null) return
      const one: Record<string, unknown> = { ...message }
      sent.push(one)
      messages.push({ type: "response", id: one["id"], command: one["type"], success: true, data: data(one) })
    },
    exited: new Promise(() => undefined),
    close: () => Promise.resolve(messages.end()),
  }
  return { transport, sent }
}

test("a rewind to a prompt known only by pi's entry id forks there, and the prompt ids follow", async () => {
  const dir = mkdtempSync(join(tmpdir(), "yc-pi-agent-"))
  const prompts = promptMap(join(dir, "prompts"))
  prompts.add("s1", [["e0", "prompt-0"]])
  const pi = fakePi()
  const kind = piKind({
    detect: () => Promise.resolve({ installed: true, version: "1.4.0", blocked: null, signedIn: null }),
    spawn: () => pi.transport,
    prompts,
    extensions: join(dir, "extensions"),
    env: { PI_CODING_AGENT_DIR: dir },
    firstUntrusted: () => false,
  })
  const agent = await kind.start({
    ...OPTIONS,
    plain: true,
    resume: { ref: { agent: PI, id: "s1" }, fork: false, at: null },
  })
  try {
    expect(await agent.cut("gone")).toMatchObject({ ok: false })
    expect(await agent.cut("e1")).toEqual({ ok: true, note: null })
    await agent.send({
      id: "p1",
      text: "again",
      images: [],
      command: null,
      to: null,
      delivery: "queue",
      kept: [],
      context: null,
      shells: [],
    })
    expect(pi.sent.find((message) => message["type"] === "fork")).toMatchObject({ entryId: "e1" })
    expect(agent.session.id).toBe("s2")
    expect(prompts.read("s2").get("e0")).toBe("prompt-0")
  } finally {
    await agent.close()
    rmSync(dir, { recursive: true, force: true })
  }
})
