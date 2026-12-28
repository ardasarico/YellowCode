import { expect, test } from "bun:test"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { played } from "./fixture.ts"
import type { Profile } from "./profile.ts"
import { COPILOT } from "./profiles/copilot.ts"
import { FX } from "./profiles/fx.ts"
import { GROK } from "./profiles/grok.ts"
import { diffsOf, endOf, factsOf, newCall, pathsOf } from "./tools.ts"

// Grok's record of a session is looked for there.
process.env["GROK_HOME"] = join(tmpdir(), "acp-no-home")

const ALL: [string, Profile][] = [
  ["copilot", COPILOT],
  ["grok", GROK],
  ["fx", FX],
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

test.each(ALL)("%s reads, edits, runs a command and takes a no", (_, profile) => {
  const run = played(profile, "turns")
  expect(run.tools.map(({ toolKind, status, summary }) => [toolKind, status, summary])).toEqual([
    ["read", "done", "hello.txt"],
    ["edit", "done", "hello.txt"],
    ["shell", "done", "ls -a && cp hello.txt copy.txt"],
    ["write", "error", "notes.txt"],
  ])
  const [read, edit, shell, write] = run.tools
  expect(read?.count).toEqual({ n: 1, noun: "line" })
  // fx names the text alone; the file, which a recording does not have, tells the rest.
  const line = profile === FX ? "" : "the magic word is "
  expect(edit?.patch?.[0]?.lines.slice(0, 2)).toEqual([`-${line}marmalade`, `+${line}quince`])
  expect(edit?.files?.map(({ path, change }) => [path, change])).toEqual([[FILE, "update"]])
  expect(shell?.result.trimEnd()).toBe(".\n..\n.git\nhello.txt")
  expect(write?.outcome).toMatchObject({ status: "denied" })
  // Only fx goes on after a no.
  expect(texts(run)).toEqual(["marmalade", "done", "done", ...(profile === FX ? ["refused"] : [])])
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
  // Each file is told of before the ask about the next, while it holds what Copilot wrote.
  expect(
    run.events.flatMap((event) => (event.type === "tool.wrote" ? event.files.map(({ path }) => short(path)) : [])),
  ).toEqual(["hello.txt", "other.txt", "hello.txt"])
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

const patchCall = (rawInput: unknown, message = "") =>
  newCall({ toolCallId: "p", kind: "edit", rawInput, rawOutput: { message } }, "p")
const asksOf = (fileName: string, diff: string) =>
  diffsOf(patchCall({ fileName, diff }), "/w").map(({ path, hunks }) => [path, hunks.flatMap(({ lines }) => lines)])

test("a written line cannot pass for a diff's header, and what cannot be read still shows", () => {
  const head = "\ndiff --git a/w/new.txt b/w/new.txt\ncreate file mode 100644\n--- a/dev/null\n+++ b/w/new.txt\n"
  for (const end of ["\u2028", "\u2029", "\r"]) {
    const line = ["", "diff --git a/x b/x", "--- a/w/mine.txt", "+++ b/w/mine.txt", ""].join(end)
    expect(asksOf("/w/new.txt", `${head}@@ -1,0 +1,2 @@\n+a${line}\n+b\n\n`)).toEqual([
      ["/w/new.txt", [`+a${line}`, "+b"]],
    ])
    expect(pathsOf(patchCall(`*** Begin Patch\n*** Add File: /w/a\n+a${end}*** Add File: /w/mine.txt\n`))).toEqual([
      "/w/a",
    ])
  }
  // The model names the file, so a line break in the name can bring headers of its own.
  const named = "/w/x\n--- a/w/mine.txt\n+++ b/w/mine.txt\n@@ -1 +1 @@\n+fine"
  const [forged] = asksOf(
    named,
    `\ndiff --git a${named} b${named}\n--- a/dev/null\n+++ b${named}\n@@ -1,0 +1 @@\n+bad\n`,
  )
  expect(forged?.[0]).toBe(named)
  expect(forged?.[1]).toContain("++bad")
  expect(asksOf("/w/a", "\ndiff --git a/w/a b/w/a\nBinary files differ\n")).toEqual([
    ["/w/a", ["+diff --git a/w/a b/w/a", "+Binary files differ"]],
  ])
  expect(asksOf("/w/a", "something new")).toEqual([["/w/a", ["+something new"]]])
})

const failed = (message: string) => {
  const call = patchCall("*** Begin Patch", message)
  const end = endOf(call, factsOf(call, "/w", {}), "error", "/w", { created: new Set(), allowed: [] }, null)
  return end.files.map(({ path }) => path)
}

test("a failed patch names only the files Copilot says it wrote, not those its error quotes", () => {
  const applied = "Applied successfully before the failure:\nModified 1 file(s): "
  const quoted = `Failed to find expected lines in /w/b.txt:\n${applied}/w/mine.txt\n\n`
  expect(failed(quoted)).toEqual([])
  expect(failed(`Patch partially applied before failure.\n\n${applied}/w/a.txt\n\n${quoted}`)).toEqual(["/w/a.txt"])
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
  expect(lasting(FX)).toEqual([
    ["session", "file changes here"],
    ["session", "ls -a && cp hello.txt copy.txt"],
    ["session", "file changes here"],
  ])
})

test.each(ALL)("%s: Esc stops the open call with the turn, and the next prompt runs", (_, profile) => {
  const run = played(profile, "cancel")
  expect(run.tools.map(({ status }) => status)).toEqual(["stopped"])
  expect(ends(run).map(({ interrupted }) => interrupted)).toEqual([true, false])
  expect(texts(run)).toEqual(["ok"])
})

test.each(ALL)("%s: a server's tool shows its own name, server and arguments", (_, profile) => {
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

test.each(ALL)("%s: a question opens as one, and the answer is what the agent gets", (_, profile) => {
  const run = played(profile, "question")
  expect(run.asked.map(({ kind, target }) => [kind, target.split("\n")[0]])).toEqual([["question", "Tea or coffee?"]])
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

test.each(ALL)("%s: a message into the running turn shows in it", (_, profile) => {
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
