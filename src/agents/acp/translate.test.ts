import { expect, test } from "bun:test"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { played } from "./fixture.ts"
import type { Profile } from "./profile.ts"
import { COPILOT } from "./profiles/copilot.ts"
import { GROK } from "./profiles/grok.ts"

// Grok's record of a session is looked for there.
process.env["GROK_HOME"] = join(tmpdir(), "acp-no-home")

const BOTH: [string, Profile][] = [
  ["copilot", COPILOT],
  ["grok", GROK],
]
const FILE = "<root>/project/hello.txt"
const kinds = ({ items }: ReturnType<typeof played>) => items.map((item) => item.kind)
const texts = ({ items }: ReturnType<typeof played>) =>
  items.flatMap((item) => (item.kind === "text" ? [item.markdown] : []))
const ends = ({ items }: ReturnType<typeof played>) => items.flatMap((item) => (item.kind === "turn-end" ? [item] : []))

const lasting = (profile: Profile) =>
  played(profile, "turns").asked.map(({ options }) => {
    const always = options.find(({ id }) => id === "always")
    return [always?.lasts, always?.subject]
  })

test.each(BOTH)("%s reads, edits, runs a command and takes a no", (_, profile) => {
  const run = played(profile, "turns")
  expect(run.tools.map(({ toolKind, status, summary }) => [toolKind, status, summary])).toEqual([
    ["read", "done", "hello.txt"],
    ["edit", "done", "hello.txt"],
    ["shell", "done", "ls -a && cp hello.txt copy.txt"],
    ["write", "error", "notes.txt"],
  ])
  const [read, edit, shell, write] = run.tools
  expect(read?.count).toEqual({ n: 1, noun: "line" })
  expect(edit?.patch?.[0]?.lines.slice(0, 2)).toEqual(["-the magic word is marmalade", "+the magic word is quince"])
  expect(edit?.files?.map(({ path, change }) => [path, change])).toEqual([[FILE, "update"]])
  expect(shell?.result.trimEnd()).toBe(".\n..\n.git\nhello.txt")
  expect(write?.outcome).toMatchObject({ status: "denied" })
  expect(texts(run)).toEqual(["marmalade", "done", "done"])
  expect(run.asked.map(({ target, writes, preview }) => [target, writes, preview?.type ?? null])).toEqual([
    [FILE, [FILE], "diff"],
    ["ls -a && cp hello.txt copy.txt", [], null],
    ["<root>/project/notes.txt", ["<root>/project/notes.txt"], "diff"],
  ])
  expect(ends(run)).toHaveLength(4)
  expect(ends(run).some(({ error, interrupted }) => error !== null || interrupted)).toBe(false)
  expect(run.store.state.status).toBe("idle")
})

const short = (path: string | null) => (path ?? "").replace("<root>/project/", "")

// How each call that wrote files ended, and what it says it wrote.
const written = ({ events }: ReturnType<typeof played>) =>
  events.flatMap((event) => {
    if (event.type !== "tool.end" || event.files.length === 0) return []
    const files = event.files.map(({ path, change, movedTo, patch }) => {
      const lines = (patch ?? []).flatMap((hunk) => hunk.lines.filter((line) => /^[-+]/.test(line)))
      return [change, short(path), short(movedTo), lines.join()]
    })
    return [[event.status, files]]
  })

// Rewind takes a file no call names for the user's own change.
test("a patch over several files names every file it wrote, also when it was refused or stopped halfway", () => {
  const run = played(COPILOT, "patch")
  expect(written(run)).toEqual([
    [
      "done",
      [
        ["update", "hello.txt", "", "-the magic word is marmalade,+the magic word is quince"],
        ["update", "other.txt", "", "-marmalade,+quince"],
        ["create", "new.txt", "", "+hi"],
      ],
    ],
    // The no came for other.txt.
    ["error", [["update", "hello.txt", "", "-the magic word is quince,+the magic word is plum"]]],
  ])
  expect(run.tools.flatMap(({ toolKind, summary }) => (toolKind === "edit" ? [summary] : []))).toEqual([
    "hello.txt, other.txt, new.txt",
    "hello.txt, other.txt",
  ])
  // Each ask is about its own file.
  expect(run.asked.map(({ writes }) => writes.map(short))).toEqual([
    ["hello.txt"],
    ["other.txt"],
    ["new.txt"],
    ["hello.txt"],
    ["other.txt"],
  ])
  expect(written(played(COPILOT, "patch-moves"))).toEqual([
    [
      "done",
      [
        ["move", "hello.txt", "moved.txt", "-the magic word is marmalade,+the magic word is quince"],
        ["delete", "old.txt", "", "-old"],
      ],
    ],
    // Esc at the ask about other.txt.
    ["stopped", [["update", "moved.txt", "", "-the magic word is quince,+the magic word is plum"]]],
  ])
})

test("a lasting yes says what each agent really does with it", () => {
  expect(lasting(COPILOT)).toEqual([
    ["session", "file changes"],
    ["session", "cp"],
    ["session", "file changes"],
  ])
  expect(lasting(GROK)).toEqual([
    ["session", "file changes here"],
    // Nothing tells the folder of the recording's command.
    [undefined, undefined],
    ["session", "file changes here"],
  ])
})

test.each(BOTH)("%s: Esc stops the open call with the turn, and the next prompt runs", (_, profile) => {
  const run = played(profile, "cancel")
  expect(run.tools.map(({ status }) => status)).toEqual(["stopped"])
  expect(ends(run).map(({ interrupted }) => interrupted)).toEqual([true, false])
  expect(texts(run)).toEqual(["ok"])
})

test.each(BOTH)("%s: a server's tool shows its own name, server and arguments", (_, profile) => {
  const run = played(profile, "mcp")
  const calls = run.tools.filter(({ toolKind }) => toolKind === "mcp")
  expect(calls.map(({ title, server, result }) => [title, server, result])).toEqual([
    ["echo", "ycstdio", "one"],
    ["echo", "ychttp", "two"],
  ])
  expect(run.asked.map(({ tool, input }) => [tool.mcp, input])).toEqual([
    [{ server: "ycstdio", tool: "echo" }, { text: "one" }],
    [{ server: "ychttp", tool: "echo" }, { text: "two" }],
  ])
})

test("a subagent's text and calls go under the call that started it", () => {
  const run = played(GROK, "subagent")
  expect(kinds(run)).toEqual(["user", "tool", "ask", "text", "turn-end"])
  const [call] = run.tools
  expect(call).toMatchObject({ toolKind: "agent", summary: "Read hello.txt", status: "done" })
  expect(call?.result).toBe("The word is marmalade.")
  expect(call?.agent).toMatchObject({ state: "completed", type: "explore", toolUses: 1 })
  const inside = (call?.children ?? []).flatMap((id) => run.store.state.byId[id] ?? [])
  expect(inside.map((item) => item.kind)).toEqual(["tool", "text"])
  expect(texts(run)).toEqual(["done"])
})

test.each(BOTH)("%s: a question opens as one, and the answer is what the agent gets", (_, profile) => {
  const run = played(profile, "question")
  expect(run.asked.map(({ kind, target }) => [kind, target])).toEqual([["question", "Tea or coffee?"]])
  expect(run.items.flatMap((item) => (item.kind === "ask" ? [item.status, Object.values(item.answers)] : []))).toEqual([
    "answered",
    ["Tea"],
  ])
  expect(texts(run)).toEqual(["Tea"])
})

test("Grok's finished plan is an ask, without the plan's own data", () => {
  const [ask] = played(GROK, "plan").asked
  expect(ask).toMatchObject({ kind: "plan" })
  expect(ask?.plan?.text).toStartWith("# Add README")
})

test.each(BOTH)("%s: a message into the running turn shows in it", (_, profile) => {
  const run = played(profile, "steer")
  expect(run.items.flatMap((item) => (item.kind === "user" ? [[item.text.slice(0, 8), item.queue]] : []))).toEqual([
    ["Run `sle", null],
    ["Also say", null],
  ])
  expect(ends(run)).toHaveLength(1)
})

test("Copilot's plan becomes the todo list, and the tokens of a turn are its own", () => {
  expect(played(COPILOT, "plan").store.state.todos?.map(({ text, state }) => [text, state])).toEqual([
    ["Create Demo README", "pending"],
    ["Add Demo introduction", "pending"],
  ])
  expect(ends(played(COPILOT, "turns")).map(({ outputTokens }) => outputTokens)).toEqual([42, 77, 41, 60])
})

test("a real Grok turn: ids with a line break, and a no that ends the turn", () => {
  const run = played(GROK, "live")
  expect(run.tools.map(({ toolKind, status }) => [toolKind, status])).toEqual([
    ["read", "done"],
    ["search", "done"],
    ["edit", "done"],
    ["shell", "error"],
  ])
  expect(run.tools.every(({ id }) => !/\s/.test(id))).toBe(true)
  expect(ends(run).map(({ interrupted }) => interrupted)).toEqual([false])
})
