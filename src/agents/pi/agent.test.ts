import { SignInNeeded } from "../../agent/agent.ts"
import { expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { z } from "zod"
import { instructionsFor } from "../../agent/yellowcode-prompt.ts"
import type { Prompt, StartOptions } from "../../agent/agent.ts"
import type { AgentEvent } from "../../agent/events.ts"
import { memoryLaunch } from "../../memory/server.ts"
import { MEMORY_SERVER } from "../../memory/tools.ts"
import { type Transport } from "../shared/stdio.ts"
import { openArgs, piKind, pluginArgs } from "./agent.ts"
import { keptReply } from "../shared/kept-reply.ts"
import { PI } from "./caps.ts"
import { piMcp } from "./mcp.ts"
import { promptMap } from "./prompts.ts"
import { createQueue } from "../shared/queue.ts"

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
  const messages = createQueue<unknown>()
  const sent: Record<string, unknown>[] = []
  let session = "s1"
  const data = (message: Record<string, unknown>) => {
    if (message["type"] === "fork") session = "s2"
    if (message["type"] === "get_state") return { sessionId: session }
    if (message["type"] === "get_fork_messages") return { messages: [{ entryId: "e1", text: "ONE" }] }
    return message["type"] === "fork" ? { text: "ONE", cancelled: false } : {}
  }
  const transport: Transport = {
    messages: messages,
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
  })
  const agent = await kind.start({
    ...OPTIONS,
    plain: true,
    resume: { ref: { agent: PI, id: "s1" }, fork: false, at: null },
  })
  try {
    // Refused before the message shows, so it stays in the prompt and /redo stays.
    expect(await agent.goBack(["gone"])).toMatchObject({ ok: false })
    expect(pi.sent.map((message) => message["type"])).not.toContain("fork")
    expect(await agent.goBack(["e1"])).toEqual({ ok: true, note: null })
    await agent.send({ ...prompt("p1"), text: "again", kept: ["Build done."] })
    // What a kept run said while rewound goes out with it.
    expect(pi.sent.find((message) => message["type"] === "prompt")?.["message"]).toBe(
      `${keptReply("Build done.")}\n\nagain`,
    )
    expect(pi.sent.find((message) => message["type"] === "fork")).toMatchObject({ entryId: "e1" })
    expect(agent.session.id).toBe("s2")
    expect(prompts.read("s2").get("e0")).toBe("prompt-0")
  } finally {
    await agent.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test("a message sent right after a model switch goes out once the switch and its thinking level are set", async () => {
  const messages = createQueue<unknown>()
  const sent: string[] = []
  const replies: Record<string, unknown> = {
    get_state: { sessionId: "s1", thinkingLevel: "high" },
    get_available_thinking_levels: { levels: ["off", "high"] },
  }
  const transport: Transport = {
    messages: messages,
    send(message) {
      const { id, type } = z.object({ id: z.string(), type: z.string() }).parse(message)
      sent.push(type)
      // pi handles its commands side by side, so an answer comes later than the next command.
      setTimeout(() => messages.push({ type: "response", id, command: type, success: true, data: replies[type] }), 1)
    },
    exited: new Promise(() => undefined),
    close: () => Promise.resolve(messages.end()),
  }
  const dir = mkdtempSync(join(tmpdir(), "yc-pi-agent-"))
  const kind = piKind({
    detect: () => Promise.resolve({ installed: true, version: "1.4.0", blocked: null, signedIn: null }),
    spawn: () => transport,
    prompts: promptMap(join(dir, "prompts")),
    extensions: join(dir, "extensions"),
    env: { PI_CODING_AGENT_DIR: dir },
  })
  const agent = await kind.start({ ...OPTIONS, plain: true })
  try {
    const picked = agent.setModel({ provider: "lab", id: "m" })
    const prompted = agent.send({
      id: "p1",
      text: "hi",
      images: [],
      command: null,
      to: null,
      delivery: "steer",
      kept: [],
      context: null,
      shells: [],
    })
    await Promise.all([picked, prompted])
    expect(sent.slice(1)).toEqual(["set_model", "get_available_thinking_levels", "set_thinking_level", "prompt"])
  } finally {
    await agent.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

// A pi the test drives: it answers every command but compact, `say` sends its lines and `exit` ends its output.
function scripted() {
  const messages = createQueue<unknown>()
  const sent: string[] = []
  const lines: Record<string, unknown>[] = []
  const state = { closes: 0, gate: Promise.resolve() }
  const exited = Promise.withResolvers<{ code: number; signal: null; stderr: string[] }>()
  const exit = () => {
    messages.end()
    exited.resolve({ code: 1, signal: null, stderr: ["extension broke"] })
  }
  const transport: Transport = {
    messages: messages,
    send(message) {
      const line = z.looseObject({ id: z.string(), type: z.string() }).parse(message)
      const { id, type } = line
      sent.push(type)
      lines.push(line)
      if (type === "compact") return
      const data = type === "get_state" ? { sessionId: "s1" } : {}
      void state.gate.then(() => messages.push({ type: "response", id, command: type, success: true, data }))
    },
    exited: exited.promise,
    close: () => {
      state.closes += 1
      return Promise.resolve(messages.end())
    },
  }
  return { transport, sent, lines, state, say: (event: unknown) => messages.push(event), exit }
}

async function started(...pis: ReturnType<typeof scripted>[]) {
  const dir = mkdtempSync(join(tmpdir(), "yc-pi-agent-"))
  const kind = piKind({
    detect: () => Promise.resolve({ installed: true, version: "1.4.0", blocked: null, signedIn: null }),
    spawn: () => {
      const next = pis.shift()
      if (!next) throw new Error("no pi left")
      return next.transport
    },
    prompts: promptMap(join(dir, "prompts")),
    extensions: join(dir, "extensions"),
    env: { PI_CODING_AGENT_DIR: dir },
  })
  const agent = await kind.start({ ...OPTIONS, plain: true })
  const events: AgentEvent[] = []
  void (async () => {
    for await (const event of agent.events) events.push(event)
  })()
  return { agent, events, done: () => rmSync(dir, { recursive: true, force: true }) }
}

const prompt = (id: string): Prompt => ({
  id,
  text: id,
  images: [],
  command: null,
  to: null,
  delivery: "steer",
  kept: [],
  context: null,
  shells: [],
})

test("an Esc before agent_start stops that run once it starts, and no later one", async () => {
  const pi = scripted()
  const { agent, events, done } = await started(pi)
  await agent.send(prompt("p1"))
  await agent.interrupt()
  expect(pi.sent).not.toContain("abort")
  pi.say({ type: "agent_start" })
  await Bun.sleep(5)
  expect(pi.sent).toContain("abort")
  pi.say({ type: "agent_settled", aborted: true })
  await Bun.sleep(5)

  await agent.send(prompt("p2"))
  pi.say({ type: "agent_start" })
  pi.say({ type: "agent_settled" })
  await Bun.sleep(5)
  expect(pi.sent.filter((type) => type === "abort")).toHaveLength(1)
  // With nothing to stop, the chat hears that too.
  await agent.interrupt()
  await Bun.sleep(5)
  expect(events.findLast((event) => event.type === "interrupt")).toMatchObject({ state: "refused" })
  await agent.close()
  done()
})

test("a close during a restart leaves no pi running", async () => {
  const first = scripted()
  const second = scripted()
  const { agent, done } = await started(first, second)
  first.exit()
  await Bun.sleep(5)
  const gate = Promise.withResolvers<void>()
  second.state.gate = gate.promise
  const restarting = agent.restart({ mode: null, defaultMode: null, thinking: false })
  await Bun.sleep(5)
  await agent.close()
  gate.resolve()
  expect(await restarting).toMatchObject({ ok: false })
  expect(second.state.closes).toBe(1)
  done()
})

test("a pi that exits as its turn settles ends the turn and the session at once", async () => {
  const pi = scripted()
  const { agent, events, done } = await started(pi)
  await agent.send(prompt("p1"))
  pi.say({ type: "agent_start" })
  pi.say({ type: "agent_settled" })
  pi.exit()
  await Bun.sleep(20)
  expect(events.find((event) => event.type === "turn.end")).toMatchObject({ error: null })
  expect(events.find((event) => event.type === "ended")).toMatchObject({
    problem: { text: "Pi exited with code 1", detail: ["extension broke"] },
  })
  await agent.close()
  done()
})

test("/compact takes its instructions, and what is sent meanwhile goes out after it", async () => {
  const pi = scripted()
  const { agent, events, done } = await started(pi)
  await agent.send({
    ...prompt("c"),
    text: "/compact keep the API",
    command: { name: "compact", args: "keep the API" },
  })
  await agent.send(prompt("p1"))
  await Bun.sleep(5)
  expect(pi.lines.at(-1)).toMatchObject({ type: "compact", customInstructions: "keep the API" })

  pi.say({ type: "compaction_start" })
  pi.say({ type: "compaction_end", aborted: false, result: { tokensBefore: 900, estimatedTokensAfter: 100 } })
  pi.say({ type: "response", id: pi.lines.at(-1)?.["id"], command: "compact", success: true })
  await Bun.sleep(5)
  expect(pi.lines.at(-1)).toMatchObject({ type: "prompt", message: "p1" })
  const told = events.map((event) => event.type).filter((type) => /^(user|turn|compact)/.test(type))
  expect(told).toEqual(["user", "compaction", "compaction", "compacted", "turn.end"])
  await agent.close()
  done()
})

test("a pi with no model it can use does not start, and says how to sign in", async () => {
  const messages = createQueue<unknown>()
  let closed = false
  const transport: Transport = {
    messages,
    send(message) {
      const { id, type } = z.object({ id: z.string(), type: z.string() }).parse(message)
      const data = { sessionId: "s1", model: { provider: "unknown", id: "unknown" } }
      messages.push({ type: "response", id, command: type, success: true, data })
    },
    exited: new Promise(() => undefined),
    close: () => {
      closed = true
      return Promise.resolve(messages.end())
    },
  }
  const dir = mkdtempSync(join(tmpdir(), "yc-pi-agent-"))
  const kind = piKind({
    detect: () => Promise.resolve({ installed: true, version: "1.4.0", blocked: null, signedIn: null }),
    spawn: () => transport,
    prompts: promptMap(join(dir, "prompts")),
    extensions: join(dir, "extensions"),
    env: { PI_CODING_AGENT_DIR: dir },
  })
  const failed = await kind.start({ ...OPTIONS, plain: true }).catch((error: unknown) => error)
  expect(failed).toBeInstanceOf(SignInNeeded)
  expect(closed).toBe(true)
  rmSync(dir, { recursive: true, force: true })
})
