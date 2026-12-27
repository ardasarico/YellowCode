import { expect, test } from "bun:test"
import type { AgentEvent } from "../agent/events.ts"
import { memoryCaps } from "../agent/memory-kind.ts"
import type { ModeKind, ModelRow } from "../agent/lists.ts"
import type { Definition } from "./definitions.ts"
import { createSubagents, type SubagentDeps } from "./tool.ts"

const row = (provider: string, id: string, label: string): ModelRow => ({
  ref: { provider, id },
  label,
  note: "",
  resolves: null,
  efforts: [],
  images: false,
  window: null,
})

const ROWS: Record<string, ModelRow[]> = {
  opencode: [row("anthropic", "claude-sonnet-4", "Claude Sonnet 4"), row("openai", "gpt-5", "GPT-5")],
  pi: [row("anthropic", "claude-sonnet-4", "Claude Sonnet 4")],
}

function setup(mentioned: string[] = [], more: Partial<SubagentDeps> = {}) {
  const events: AgentEvent[] = []
  const subagents = createSubagents({
    cwd: "/work",
    parent: { event: (event) => events.push(event) },
    provider: "codex",
    providers: () => [
      { id: "opencode", name: "opencode" },
      { id: "pi", name: "Pi" },
    ],
    launcher: () => null,
    modes: () => Promise.resolve([]),
    parentMode: () => "default",
    models: (provider) => Promise.resolve(ROWS[provider] ?? []),
    listed: () => true,
    definitions: () => [],
    mentioned: () => mentioned,
    limit: () => 6,
    tell: () => {},
    close: () => Promise.resolve(),
    ...more,
  })
  return { events, subagents }
}

test("a model name that several providers list asks which one runs; one nobody lists is an error", async () => {
  const { events, subagents } = setup()
  const asked = await subagents.call("run", { model: "Anthropic/Claude-Sonnet-4", task: "review" })
  expect(asked.error).toBe(false)
  const open = events[0]
  expect(open?.type === "ask.open" && open.ask.options.map((option) => option.label)).toEqual([
    "Claude Sonnet 4 · opencode",
    "Claude Sonnet 4 · Pi",
    "Don't run",
  ])

  const none = await subagents.call("run", { model: "gpt-9", task: "review" })
  expect(none).toEqual({ text: "No added provider lists a model named gpt-9.", error: true })
  expect(events).toHaveLength(1)
})

test("a model the user mentioned alone runs without asking; a short name on several rows still asks", async () => {
  const mentioned = setup(["pi/anthropic/claude-sonnet-4"])
  const ran = await mentioned.subagents.call("run", { model: "anthropic/claude-sonnet-4", task: "review" })
  // No launcher in the test, so it fails at the start, after the ask was skipped.
  expect(ran).toEqual({ text: "Did not run: Pi can't run a subagent.", error: true })
  expect(mentioned.events).toHaveLength(0)

  const short = setup(["claude-sonnet-4"])
  await short.subagents.call("run", { model: "claude-sonnet-4", task: "review" })
  expect(short.events[0]?.type).toBe("ask.open")
})

test("a model the session's own provider has runs there, unless the user or the name says another one", async () => {
  const alias = (id: string) => ({ ...row("", id, id), ref: { provider: null, id }, resolves: "claude-opus-5-6" })
  const rows: Record<string, ModelRow[]> = {
    claude: [alias("default"), alias("opus")],
    grok: [{ ...row("", "claude-opus-5-6", "Claude Opus 5.6"), ref: { provider: null, id: "claude-opus-5-6" } }],
  }
  const asked = async (provider: string, model: string, mentioned: string[] = []) => {
    const { events, subagents } = setup(mentioned, {
      provider,
      providers: () => Object.keys(rows).map((id) => ({ id, name: id })),
      models: (id) => Promise.resolve(rows[id] ?? []),
    })
    const { text } = await subagents.call("run", { model, task: "review" })
    const open = events[0]
    return open?.type === "ask.open" ? open.ask.options.map((option) => option.label).slice(0, -1) : text
  }
  for (const name of ["claude-opus-5-6", "opus", "Claude Opus 5.6", "claude/claude-opus-5-6"])
    // oxlint-disable-next-line no-await-in-loop -- one after the other
    expect(await asked("claude", name)).toEqual(["opus · claude"])
  expect(await asked("claude", "grok/claude-opus-5-6")).toEqual(["Claude Opus 5.6 · grok"])
  expect(await asked("grok", "opus")).toEqual(["Claude Opus 5.6 · grok"])
  expect(await asked("codex", "claude-opus-5-6")).toEqual(["opus · claude", "Claude Opus 5.6 · grok"])
  // Starts without asking, on the provider the user named.
  expect(await asked("claude", "claude-opus-5-6", ["grok/claude-opus-5-6"])).toContain("grok can't run")
  expect(await asked("grok", "opus", ["opus"])).toContain("claude can't run")
})

const mode = (kind: ModeKind) => ({
  id: kind,
  label: kind,
  description: "",
  kind,
  cycle: true,
  available: true,
  group: null,
})

test("a run says beforehand whether its question comes, and one held to a question starts nothing without it", async () => {
  const definition: Definition = {
    name: "helper",
    description: "",
    provider: "opencode",
    model: "openai/gpt-5",
    permissions: "inherit",
    plugins: false,
    instructions: "",
    source: "project",
    path: null,
    active: true,
    problem: null,
  }
  const started: string[] = []
  const parent: { mode: ModeKind } = { mode: "default" }
  const mentioned: string[] = []
  const { events, subagents } = setup(mentioned, {
    parentMode: () => parent.mode,
    definitions: () => [
      definition,
      { ...definition, name: "free", provider: "pi", model: "anthropic/claude-sonnet-4" },
    ],
    // Pi has only a mode that asks for nothing.
    modes: (provider) => Promise.resolve(provider === "pi" ? [mode("bypass")] : [mode("plan"), mode("default")]),
    launcher: (id) => ({
      id,
      name: id,
      caps: memoryCaps,
      start: () => {
        started.push(id)
        return Promise.reject(new Error("a test"))
      },
    }),
  })
  const task = "review"
  const asks = (input: object) => subagents.asksFirst({ task, ...input })
  expect(await asks({ model: "gpt-5" })).toBe(true)
  // Nothing starts for these at all.
  expect([await asks({ model: "gpt-9" }), await asks({ agent: "nobody" }), await asks({})]).toEqual([true, true, true])
  expect(await asks({ agent: "helper" })).toBe(false)
  expect(await asks({ agent: "free" })).toBe(true)
  parent.mode = "plan"
  expect([await asks({ model: "gpt-5" }), await asks({ agent: "helper" })]).toEqual([true, false])
  parent.mode = "bypass"
  expect(await asks({ agent: "free" })).toBe(false)
  parent.mode = "default"
  mentioned.push("gpt-5", "pi/anthropic/claude-sonnet-4")
  expect([await asks({ model: "gpt-5" }), await asks({ model: "pi/anthropic/claude-sonnet-4" })]).toEqual([false, true])

  // Asked nothing beforehand, and what it was let through for is no longer so.
  expect(events).toEqual([])
  for (const input of [{ agent: "helper" }, { model: "gpt-5" }]) {
    // oxlint-disable-next-line no-await-in-loop -- one after the other
    expect((await subagents.call("run", { task, ...input }, true)).error).toBe(true)
  }
  expect(started).toEqual([])
  await subagents.call("run", { task, agent: "free" }, true)
  mentioned.length = 0
  await subagents.call("run", { task, model: "gpt-5" }, true)
  expect(events.map((event) => event.type)).toEqual(["ask.open", "ask.open"])
  expect(started).toEqual([])
  await subagents.call("run", { task, agent: "helper" })
  await new Promise((resolve) => setTimeout(resolve, 0))
  expect(started).toEqual(["opencode"])
})

test("an agent that can't run says what is wrong with its file", async () => {
  const definition: Definition = {
    name: "helper",
    description: "",
    provider: "foo",
    model: "m",
    permissions: "inherit",
    plugins: false,
    instructions: "",
    source: "project",
    path: null,
    active: false,
    problem: null,
  }
  const { subagents } = setup([], {
    definitions: () => [
      definition,
      { ...definition, name: "away", provider: "codex" },
      { ...definition, name: "broken", provider: null, model: null, problem: "no frontmatter" },
    ],
    launcher: (id) =>
      id === "codex" ? { id, name: "Codex", caps: memoryCaps, start: () => Promise.reject(new Error("a test")) } : null,
  })
  const run = async (agent: string) => (await subagents.call("run", { agent, task: "review" })).text
  expect(await run("helper")).toBe("helper's file names the provider foo, which YellowCode does not know.")
  expect(await run("away")).toBe("away runs on Codex, which the user has not added; /providers adds it.")
  expect(await run("broken")).toContain("can't be used: no frontmatter")
  expect((await subagents.call("agents", {})).text).toContain("- broken: no frontmatter")
})
