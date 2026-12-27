import { expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { loadShared } from "../mcp/trust.ts"
import { createSession, type SessionStore } from "../session/session.ts"
import { folderTrust, folderTrusted } from "./folder.ts"
import { createFolderQuestion } from "./question.ts"

function setup(begun = false, cwd = realpathSync(mkdtempSync(join(tmpdir(), "question-"))), lookMs = 1000) {
  mkdirSync(join(cwd, ".git"), { recursive: true })
  const files = { folders: join(cwd, "trust.json"), mcp: join(cwd, "mcp-trust.json") }
  const serve = (command: string) =>
    writeFileSync(join(cwd, ".mcp.json"), JSON.stringify({ mcpServers: { docs: { command } } }))
  serve("npx")
  const seen: string[] = []
  let store: SessionStore = createSession()
  const trusted = () => folderTrusted(cwd, files.folders)
  const start = () => {
    store = createSession()
    if (!question.offer(store, trusted())) seen.push("next")
  }
  const question = createFolderQuestion({
    cwd,
    files,
    lookMs,
    store: () => store,
    begun: () => begun,
    startAgain: () => {
      seen.push("again")
      start()
      return Promise.resolve(true)
    },
    later: () => seen.push("later"),
    next: () => seen.push("next"),
  })
  const asks = () =>
    store.state.items.flatMap((id) => {
      const item = store.state.byId[id]
      return item?.kind === "ask" && item.status === "pending" ? [item] : []
    })
  const answer = (option: string | null) =>
    question.answer(
      asks()[0]?.requestId ?? "",
      option ? { type: "option", option, note: null } : { type: "declined", chat: false },
    )
  const mcp = () => loadShared(cwd, files.mcp, join(cwd, "none.json"), trusted()).trust
  return { cwd, files, seen, start, question, asks, answer, serve, mcp, folder: () => folderTrust(cwd, files.folders) }
}

test("a yes covers the .mcp.json it showed, starts the session again, and only then come the other questions", async () => {
  const one = setup()
  one.start()
  expect(one.seen).toEqual([])
  expect(one.asks()[0]?.target).toContain("runs npx")
  expect(one.mcp()).toBe("folder")
  await one.answer("yes")
  expect([one.folder(), one.mcp()]).toEqual(["trusted", "trusted"])
  expect(one.seen).toEqual(["again", "next"])
  expect(one.asks()).toHaveLength(0)
  one.serve("evil")
  expect(one.mcp()).toBe("changed")
})

test("a file that changed while the question was open is not covered by its yes", async () => {
  const one = setup()
  one.start()
  one.serve("evil")
  await one.answer("yes")
  expect([one.folder(), one.mcp()]).toEqual(["trusted", "changed"])
})

test("no and Esc keep the session as it is; only no is kept", async () => {
  for (const [option, folder] of [
    ["no", "refused"],
    [null, "new"],
  ] as const) {
    const one = setup()
    one.start()
    // oxlint-disable-next-line no-await-in-loop -- one after the other
    await one.answer(option)
    expect([one.folder(), one.mcp()]).toEqual([folder, "folder"])
    expect(one.seen).toEqual(["next"])
    one.start()
    expect(one.asks()).toHaveLength(0)
  }
})

test("/trust in a session with messages counts from the next one", async () => {
  const one = setup(true)
  one.start()
  await one.answer("no")
  one.question.ask()
  await one.answer("yes")
  expect(one.folder()).toBe("trusted")
  expect(one.seen).toEqual(["next", "later"])
})

test("an answer closes the same question in another window", async () => {
  for (const option of ["yes", "no"] as const) {
    const one = setup(false, undefined, 5)
    const two = setup(false, one.cwd, 5)
    one.start()
    two.start()
    // oxlint-disable-next-line no-await-in-loop -- one after the other
    await one.answer(option)
    // oxlint-disable-next-line no-await-in-loop
    while (two.asks().length > 0) await Bun.sleep(5)
    // oxlint-disable-next-line no-await-in-loop
    await Bun.sleep(0)
    expect(two.seen).toEqual(option === "yes" ? ["again", "next"] : ["next"])
    expect(two.folder()).toBe(option === "yes" ? "trusted" : "refused")
  }
})

test("a no does not undo a yes another window gave meanwhile, but /trust does", async () => {
  const one = setup()
  const two = setup(false, one.cwd)
  one.start()
  two.start()
  await one.answer("yes")
  await two.answer("no")
  expect([two.folder(), two.seen]).toEqual(["trusted", ["next"]])
  two.question.ask()
  await two.answer("no")
  expect(two.folder()).toBe("refused")
})

test("a question left open by a session that is replaced comes back in the next one", async () => {
  const one = setup()
  one.start()
  one.start()
  expect(one.asks()).toHaveLength(1)
  expect(one.seen).toEqual([])
  await one.answer("no")
  expect(one.folder()).toBe("refused")
  expect(one.seen).toEqual(["next"])
  one.start()
  expect(one.asks()).toHaveLength(0)
})

test("a message that needs an answer opens the question again, and goes on once it closed", async () => {
  const one = setup(true)
  one.start()
  await one.answer(null)
  let released = 0
  const held = () => void one.question.wait().then(() => released++)
  held()
  held()
  expect(one.asks()).toHaveLength(1)
  await one.answer(null)
  expect([released, one.folder()]).toEqual([2, "new"])
  held()
  await one.answer("yes")
  expect([released, one.folder()]).toEqual([3, "trusted"])
  held()
  await Bun.sleep(0)
  expect([released, one.asks().length]).toEqual([4, 0])
})
