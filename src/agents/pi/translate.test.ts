import { afterAll, beforeAll, expect, spyOn, test } from "bun:test"
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import type { Prompt } from "../../agent/agent.ts"
import { createSession } from "../../session/session.ts"
import { z } from "zod"
import { readFixture } from "./fixture.ts"
import { absolute } from "./tools.ts"
import { createTranslator, type Via } from "./translate.ts"
import { clearedQueue, event, forked, forkMessages, response, stateOf } from "./wire.ts"

const ROOT = join(import.meta.dir, "..", "..", "..")
const COMMANDS: Record<string, Via> = { prompt: "start", steer: "steer", follow_up: "queue" }
const command = z.looseObject({ type: z.string(), message: z.string().optional() })

const promptOf = (id: string, text: string): Prompt => ({
  id,
  text,
  images: [],
  command: null,
  to: null,
  delivery: "queue",
  kept: [],
  context: null,
  shells: [],
})

// Plays a recording into a store the way the app does: each prompt shows at once, then pi's lines come through the
// translator. A prompt an Esc took back from pi's queue goes out again as the same prompt.
function played(name: string, exists: (path: string) => boolean = () => false) {
  const fixture = readFixture(readFileSync(join(ROOT, "fixtures", "pi", `${name}.jsonl`), "utf8"))
  const store = createSession()
  const translator = createTranslator("<root>/project", exists)
  let held: Prompt[] = []
  let n = 0
  for (const line of fixture.lines) {
    if (line.kind === "out") {
      const sent = command.safeParse(line.msg)
      const via = sent.success ? COMMANDS[sent.data.type] : undefined
      if (sent.success && via && sent.data.message !== undefined) {
        const again = held.find((prompt) => prompt.text === sent.data.message)
        if (again) {
          held = held.filter((prompt) => prompt !== again)
          translator.sent(again, again.text, via, true)
          continue
        }
        const prompt = promptOf(`prompt-${++n}`, sent.data.message)
        translator.sent(prompt, prompt.text, via)
        store.showEarly({ prompt: prompt.id, text: prompt.text, images: [], to: null, history: false, cutPoint: false })
      }
      continue
    }
    if (line.kind !== "in") continue
    const reply = response.safeParse(line.msg)
    if (reply.success) {
      const cleared = clearedQueue.safeParse(reply.data.data)
      if (reply.data.command === "clear_queue" && cleared.success)
        held = translator.held([...cleared.data.steering, ...cleared.data.followUp])
      continue
    }
    const parsed = event.safeParse(line.msg)
    if (parsed.success) for (const one of translator.event(parsed.data, line.t)) store.event(one)
  }
  const items = store.state.items.map((id) => store.state.byId[id])
  return { store, items, translator }
}

let clock: { mockRestore(): void } | null = null
beforeAll(() => {
  clock = spyOn(Date, "now").mockReturnValue(1_800_000_000_000)
})
afterAll(() => clock?.mockRestore())

// The chat each recording makes, kept as a file, so a change in how pi is read shows. UPDATE_PI_GOLDENS=1 writes
// them again.
const recordings = readdirSync(join(ROOT, "fixtures", "pi")).flatMap((file) =>
  file.endsWith(".jsonl") ? [file.slice(0, -".jsonl".length)] : [],
)
test.each(recordings)("pi golden: %s", (name) => {
  const got = `${JSON.stringify(played(name).store.state, null, 2)}\n`
  const golden = join(ROOT, "fixtures", "goldens", "pi", `${name}.json`)
  if (process.env["UPDATE_PI_GOLDENS"] === "1") {
    mkdirSync(join(golden, ".."), { recursive: true })
    writeFileSync(golden, got)
  }
  expect(got).toBe(readFileSync(golden, "utf8"))
})

const kinds = (items: ReturnType<typeof played>["items"]) => items.map((item) => item?.kind)

test("a plain answer ends the turn and leaves the session idle", () => {
  const { items, store, translator } = played("hello")
  expect(kinds(items)).toEqual(["user", "text", "turn-end"])
  expect(items[1]).toMatchObject({ markdown: "Hello there.", streaming: false })
  expect(items[2]).toMatchObject({ error: null, interrupted: false, inputTokens: 1200, outputTokens: 180 })
  expect(store.state.status).toBe("idle")
  expect(translator.running()).toBe(false)
})

test("thinking streams before the answer", () => {
  const { items } = played("reasoning")
  expect(kinds(items)).toEqual(["user", "thinking", "text", "turn-end"])
  expect(items[1]).toMatchObject({ text: "The user wants a short greeting. One sentence is enough." })
})

test("a provider error ends the turn with pi's words", () => {
  const { items } = played("error")
  expect(items.at(-1)).toMatchObject({ kind: "turn-end", interrupted: false })
  expect(items.at(-1)).toHaveProperty("error", expect.stringContaining("The mock refused this request."))
})

test("bash, read, edit and write become finished tool rows", () => {
  const bash = played("bash").items.find((item) => item?.kind === "tool")
  expect(bash).toMatchObject({ toolKind: "shell", status: "done", summary: "touch made.txt && ls" })
  const tools = played("edits").items.filter((item) => item?.kind === "tool")
  expect(tools.map((tool) => [tool?.kind === "tool" && tool.toolKind, tool?.kind === "tool" && tool.status])).toEqual([
    ["read", "done"],
    ["edit", "done"],
    ["write", "done"],
  ])
  const edit = tools[1]
  expect(edit?.kind === "tool" && edit.patch?.[0]?.lines).toEqual([
    '-export const greeting = "hello"',
    '+export const greeting = "hello, world"',
  ])
})

test("a steer and a follow-up are taken into the running turn", () => {
  for (const name of ["steer", "follow-up"]) {
    const { items, store } = played(name)
    const users = items.filter((item) => item?.kind === "user")
    expect(users.map((user) => user?.kind === "user" && user.queue)).toEqual([null, null])
    expect(kinds(items).filter((kind) => kind === "turn-end")).toHaveLength(1)
    expect(store.state.status).toBe("idle")
  }
})

test("Esc stops the turn, and what was queued runs next", () => {
  const { items, store } = played("abort")
  const users = items.filter((item) => item?.kind === "user")
  expect(users.map((user) => user?.kind === "user" && [user.text, user.queue])).toEqual([
    ["HANG", null],
    ["QUEUED", null],
  ])
  const ends = items.filter((item) => item?.kind === "turn-end")
  expect(ends.map((end) => end?.kind === "turn-end" && end.interrupted)).toEqual([true, false])
  expect(store.state.status).toBe("idle")
})

const writes = (exists: (path: string) => boolean) =>
  played("edits", exists).items.flatMap((item) =>
    item?.kind === "tool" && item.toolKind === "write" ? item.files.map((file) => [file.path, file.change]) : [],
  )

test("a write is a create only when its file was not there before the call", () => {
  expect(writes(() => false)).toEqual([["<root>/project/notes.md", "create"]])
  expect(writes((path) => path.endsWith("notes.md"))).toEqual([["<root>/project/notes.md", "update"]])
})

test("a write that comes whole with its message is still a file the call made", () => {
  const translator = createTranslator("/project", () => false)
  const call = { type: "toolCall", id: "call-1", name: "write", arguments: { path: "a.txt", content: "hi" } }
  const lines = [
    { type: "agent_start" },
    { type: "message_start", message: { role: "assistant" } },
    { type: "message_end", message: { role: "assistant", content: [call] } },
    { type: "tool_execution_start", toolCallId: "call-1", toolName: "write", args: call.arguments },
    { type: "tool_execution_end", toolCallId: "call-1", toolName: "write", result: { content: [] } },
  ]
  const ends = lines
    .flatMap((line) => translator.event(event.parse(line), 0))
    .flatMap((one) => (one.type === "tool.end" ? [one] : []))
  expect(ends.map((end) => end.files.map((file) => [file.path, file.change]))).toEqual([[["/project/a.txt", "create"]]])
})

test("a path is resolved the way pi's tools resolve it", () => {
  expect(absolute("~/notes.md", "/project")).toBe(join(homedir(), "notes.md"))
  expect(absolute("@src/a.ts", "/project")).toBe("/project/src/a.ts")
})

test("two prompts are two turns", () => {
  const { items } = played("two-turns")
  expect(kinds(items).filter((kind) => kind === "user")).toHaveLength(2)
  expect(kinds(items).filter((kind) => kind === "turn-end")).toHaveLength(2)
})

test("the replies a rewind's fork reads still parse, and the fork is a new session", () => {
  const fixture = readFixture(readFileSync(join(ROOT, "fixtures", "pi", "fork.jsonl"), "utf8"))
  const replies = fixture.lines.flatMap((line) => {
    const reply = line.kind === "in" ? response.safeParse(line.msg) : null
    return reply?.success ? [reply.data] : []
  })
  const of = (name: string) => replies.filter((reply) => reply.command === name).map((reply) => reply.data)
  expect(forkMessages.parse(of("get_fork_messages")[0]).messages.map((one) => one.text)).toEqual(["ONE", "TWO"])
  expect(forked.parse(of("fork")[0]).cancelled).toBe(false)
  const sessions = of("get_state").map((data) => stateOf(data)?.sessionId)
  expect(sessions).toEqual(["00000000-0000-7000-8000-000000000001", "00000000-0000-7000-8000-000000000002"])
})
