// What a recording does. With Copilot each prompt is a real request on the user's own account: keep them few and short.
// Grok's and fx's answers come from grok-script.ts and fx-script.ts, which go by the prompt's words.
import { writeFile } from "node:fs/promises"
import { join } from "node:path"
import { pick, text } from "../opencode/driver.ts"
import { solidPng } from "../record/png.ts"
import type { Connection, Message } from "./client.ts"
import type { AgentName } from "./env.ts"

export type Run = {
  agent: AgentName
  project: string
  // Starts the agent and shakes hands; a second call is a second process on the same state folder.
  open(): Promise<Connection>
  // Whether a process whose command line holds `text` is running.
  running(text: string): boolean
  // Files of the agent's state folder that hold `text`.
  stateFilesWith(text: string): string[]
  fileText(path: string): Promise<string | undefined>
}

export type Scenario = {
  name: string
  // For the agent that has it; left out, all.
  agent?: AgentName
  signedOut?: boolean
  steps(run: Run): Promise<void>
}

const PROMPT_MS = 180_000

export async function newSession(d: Connection, run: Run, mcpServers: unknown[] = []): Promise<string> {
  const reply = await d.request("session/new", { cwd: run.project, mcpServers })
  return text(reply, "result", "sessionId")
}

const say = (d: Connection, sessionId: string, message: string, ...more: unknown[]): Promise<Message> =>
  d.request("session/prompt", { sessionId, prompt: [{ type: "text", text: message }, ...more] }, PROMPT_MS)

// The first value a field of a question form takes.
const firstValue = (field: unknown): unknown =>
  pick(field, "enum", 0) ?? pick(field, "oneOf", 0, "const") ?? (pick(field, "type") === "boolean" ? true : "Tea")

const RED = { type: "image", mimeType: "image/png", data: solidPng(32, 32, [220, 30, 30]).toString("base64") }

export const scenarios: Scenario[] = [
  {
    name: "turns",
    async steps(run) {
      const d = await run.open()
      const id = await newSession(d, run)
      await say(d, id, "Read hello.txt and answer with the magic word only.")
      await say(d, id, "In hello.txt replace marmalade with quince, with your edit tool. Then answer: done")
      await say(d, id, "Run `ls -a && cp hello.txt copy.txt` in the shell. Then answer: done")
      d.onAsk(() => "reject_once")
      await say(
        d,
        id,
        "Create notes.txt with the one line: hi. If you may not, do not try another way; answer: refused",
      )
      if ((await run.fileText("notes.txt")) !== undefined) console.log("  notes.txt was written in spite of the no")
      console.log(`  hello.txt after: ${(await run.fileText("hello.txt"))?.trim()}`)
      await d.close()
    },
  },
  {
    // One call over several files, asked about file by file: all allowed, then a no to one of them.
    name: "patch",
    agent: "copilot",
    async steps(run) {
      await writeFile(join(run.project, "other.txt"), "one\nmarmalade\n")
      const d = await run.open()
      const id = await newSession(d, run)
      const task = "With one single patch over all files, not one per file:"
      await say(
        d,
        id,
        `${task} replace marmalade with quince in hello.txt and in other.txt, and add new.txt with the one line: hi. Then answer: done`,
      )
      d.onAsk((_, params) =>
        text(params, "toolCall", "rawInput", "fileName").endsWith("other.txt") ? "reject_once" : "allow_once",
      )
      await say(
        d,
        id,
        `${task} replace quince with plum in hello.txt and in other.txt. If you may not, do not try another way; answer: refused`,
      )
      console.log(
        `  after: ${JSON.stringify(await Promise.all(["hello.txt", "other.txt"].map((file) => run.fileText(file))))}`,
      )
      await d.close()
    },
  },
  {
    // One call that moves a file and deletes another, then one that is stopped at the ask about its second file.
    name: "patch-moves",
    agent: "copilot",
    async steps(run) {
      await writeFile(join(run.project, "other.txt"), "one\nmarmalade\n")
      await writeFile(join(run.project, "old.txt"), "old\n")
      const d = await run.open()
      const id = await newSession(d, run)
      const task = "With one single patch over all files, not one per file:"
      await say(
        d,
        id,
        `${task} rename hello.txt to moved.txt with marmalade replaced by quince in it, and delete old.txt. Then answer: done`,
      )
      d.onAsk((_, params) => {
        if (!text(params, "toolCall", "rawInput", "fileName").endsWith("other.txt")) return "allow_once"
        d.notify("session/cancel", { sessionId: id })
        return { result: { outcome: { outcome: "cancelled" } } }
      })
      await say(
        d,
        id,
        `${task} replace quince with plum in moved.txt and marmalade with plum in other.txt. Then answer: done`,
      )
      await Bun.sleep(1500)
      const files = ["hello.txt", "moved.txt", "old.txt", "other.txt"]
      console.log(`  after: ${JSON.stringify(await Promise.all(files.map((file) => run.fileText(file))))}`)
      await d.close()
    },
  },
  {
    name: "cancel",
    async steps(run) {
      const d = await run.open()
      const id = await newSession(d, run)
      d.onAsk(() => "allow_always")
      const turn = say(d, id, "Run `sleep 47.25` in the shell, in the foreground. Then answer: done")
      // oxlint-disable-next-line no-await-in-loop -- polling a live agent
      for (let i = 0; i < 90 && !run.running("sleep 47.25"); i++) await Bun.sleep(1000)
      await Bun.sleep(2000)
      console.log(`  files that keep the always: ${run.stateFilesWith("sleep").join(", ") || "none"}`)
      console.log(`  sleep running before the cancel: ${run.running("sleep 47.25")}`)
      d.notify("session/cancel", { sessionId: id })
      await turn
      await Bun.sleep(1500)
      console.log(`  sleep running after the cancel: ${run.running("sleep 47.25")}`)
      await say(d, id, "Answer with one word: ok")
      await d.close()
    },
  },
  {
    // An image turn, then the same session from a new process: listed, opened with its history, and gone on with.
    name: "sessions",
    async steps(run) {
      const first = await run.open()
      const id = await newSession(first, run)
      await say(first, id, "Which colour is this image? Answer with one word.", RED)
      await first.request("session/list", { cwd: run.project })
      await first.close()
      const d = await run.open()
      await d.request("session/list", { cwd: run.project })
      await d.request("session/list", {})
      await d.request("session/list", { cwd: join(run.project, "elsewhere") })
      await d.request("session/load", { sessionId: id, cwd: run.project, mcpServers: [] })
      await Bun.sleep(1500)
      await say(d, id, "Which colour did you say? Answer with one word.")
      await d.request("session/resume", { sessionId: id, cwd: run.project, mcpServers: [] })
      await d.request("session/fork", { sessionId: id, cwd: run.project })
      await d.request("session/close", { sessionId: id })
      await d.request("session/load", { sessionId: crypto.randomUUID(), cwd: run.project, mcpServers: [] })
      await d.close()
    },
  },
  {
    name: "mcp",
    async steps(run) {
      const http = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: echoOverHttp })
      try {
        const d = await run.open()
        const id = await newSession(d, run, [
          {
            name: "ycstdio",
            command: process.execPath,
            args: [join(import.meta.dir, "../record/echo-mcp.ts")],
            env: [],
          },
          {
            type: "http",
            name: "ychttp",
            url: `http://127.0.0.1:${http.port}/mcp`,
            headers: [{ name: "X-Yellowcode", value: "probe" }],
          },
        ])
        await say(
          d,
          id,
          "Call the echo tool of the MCP server ycstdio with text one, then the echo tool of ychttp with text two. Answer: done",
        )
        await d.close()
      } finally {
        await http.stop(true)
      }
    },
  },
  {
    // Every mode, then one turn in plan mode, where the agent says how a plan is finished.
    name: "plan",
    async steps(run) {
      const d = await run.open()
      const reply = await d.request("session/new", { cwd: run.project, mcpServers: [] })
      const sessionId = text(reply, "result", "sessionId")
      const modes = pick(reply, "result", "modes", "availableModes")
      const ids = Array.isArray(modes) ? modes.map((mode) => text(mode, "id")) : []
      const plan = ids.find((id) => id.endsWith("plan"))
      for (const modeId of [...ids.filter((id) => id !== plan), plan])
        // oxlint-disable-next-line no-await-in-loop -- one after the other is the point
        await d.request("session/set_mode", { sessionId, modeId })
      d.onAsk((method) => {
        console.log(`  asked in plan mode: ${method}`)
        return method === "session/request_permission" ? "reject_once" : undefined
      })
      await say(
        d,
        sessionId,
        "Plan how to add a README.md that names the project demo. Two steps, no questions. Finish the plan; do not build it.",
      )
      await d.close()
    },
  },
  {
    name: "question",
    async steps(run) {
      const d = await run.open()
      const id = await newSession(d, run)
      d.onAsk((method, params) => {
        console.log(`  asked: ${method}`)
        if (method === "_x.ai/ask_user_question")
          return { result: { outcome: "accepted", answers: { [text(params, "questions", 0, "question")]: "Tea" } } }
        if (method !== "elicitation/create") return "allow_once"
        const fields = Object.entries(pick(params, "requestedSchema", "properties") ?? {})
        return {
          result: {
            action: "accept",
            content: Object.fromEntries(fields.map(([name, field]) => [name, firstValue(field)])),
          },
        }
      })
      await say(d, id, "Use your question tool to ask me: tea or coffee? Then answer with my choice only.")
      await d.close()
    },
  },
  {
    // A message into the running turn, and one when nothing runs.
    name: "steer",
    async steps(run) {
      const d = await run.open()
      const id = await newSession(d, run)
      const turn = say(d, id, "Run `sleep 4` in the shell, in the foreground. Then answer: done")
      // oxlint-disable-next-line no-await-in-loop -- polling a live agent
      for (let i = 0; i < 120 && !run.running("sleep 4"); i++) await Bun.sleep(500)
      const message = "Also say the word plum in your answer."
      const steer = () =>
        run.agent === "copilot"
          ? d.request("_session/steering", { sessionId: id, prompt: [{ type: "text", text: message }] })
          : run.agent === "fx"
            ? d.request("session/prompt", {
                sessionId: id,
                prompt: [{ type: "text", text: message }],
                _meta: { fx: { steer: true } },
              })
            : d.request("_x.ai/interject", { sessionId: id, text: message })
      await steer()
      await turn
      if (run.agent === "copilot") await steer()
      await d.close()
    },
  },
  {
    // Its own updates come under a session id of its own.
    name: "subagent",
    agent: "grok",
    async steps(run) {
      const d = await run.open()
      const id = await newSession(d, run)
      await say(d, id, "Start a subagent that reads hello.txt, and wait for it. Then answer: done")
      await d.close()
    },
  },
  {
    // The conversation cut back before the second prompt, and a copy of what is left.
    name: "rewind",
    agent: "grok",
    async steps(run) {
      const d = await run.open()
      const id = await newSession(d, run)
      await say(d, id, "Read hello.txt and answer with the magic word only.")
      await say(d, id, "In hello.txt replace marmalade with quince, with your edit tool. Then answer: done")
      await d.request("_x.ai/rewind/points", { sessionId: id })
      await d.request("_x.ai/rewind/execute", { sessionId: id, targetPromptIndex: 1 })
      await d.request("_x.ai/rewind/execute", { sessionId: id, targetPromptIndex: 1, force: true })
      console.log(`  hello.txt after the rewind: ${(await run.fileText("hello.txt"))?.trim()}`)
      await say(d, id, "Answer with one word: ok")
      const fork = { sourceSessionId: id, sourceCwd: run.project, newCwd: run.project, targetPromptIndex: 1 }
      const copy = text(await d.request("_x.ai/session/fork", fork), "result", "newSessionId")
      await d.request("session/load", { sessionId: copy, cwd: run.project, mcpServers: [] })
      await d.close()
    },
  },
  {
    // No prompt: what a session offers, and what wrong values get.
    name: "options",
    async steps(run) {
      const d = await run.open()
      const sessionId = await newSession(d, run)
      await d.request("session/set_config_option", { sessionId, configId: "model", value: "no-such-model" })
      await d.request("session/set_mode", { sessionId, modeId: "no-such-mode" })
      await d.request("session/set_config_option", { sessionId, configId: "reasoning_effort", value: "low" })
      await d.request("session/list", { cwd: run.project })
      await d.close()
    },
  },
  {
    name: "signed-out",
    signedOut: true,
    async steps(run) {
      const d = await run.open()
      const reply = await d.request("session/new", { cwd: run.project, mcpServers: [] })
      const id = pick(reply, "result", "sessionId")
      if (typeof id === "string") await say(d, id, "Answer with one word: ok")
      await d.request("session/list", { cwd: run.project })
      await d.close()
    },
  },
]

async function echoOverHttp(request: Request): Promise<Response> {
  if (request.method !== "POST") return new Response(null, { status: 405 })
  const message: unknown = await request.json()
  const id = pick(message, "id")
  if (id === undefined) return new Response(null, { status: 202 })
  const method = pick(message, "method")
  const input = { type: "object", properties: { text: { type: "string" } }, required: ["text"] }
  const result =
    method === "initialize"
      ? {
          protocolVersion: pick(message, "params", "protocolVersion"),
          capabilities: { tools: {} },
          serverInfo: { name: "echo", version: "1.0.0" },
        }
      : method === "tools/list"
        ? { tools: [{ name: "echo", description: "Returns the given text.", inputSchema: input }] }
        : method === "tools/call"
          ? { content: [{ type: "text", text: String(pick(message, "params", "arguments", "text")) }] }
          : {}
  return Response.json({ jsonrpc: "2.0", id, result })
}
