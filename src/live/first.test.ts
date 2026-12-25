import { expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, realpathSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createSignal } from "solid-js"
import { createSession, type SessionStore } from "../session/session.ts"
import { folderTrusted } from "../trust/folder.ts"
import { createFolderQuestion } from "../trust/question.ts"
import type { Submission } from "../ui/completion.ts"
import { questionOpen, startFirst } from "./first.ts"

const tick = () => new Promise((resolve) => setTimeout(resolve, 0))
const message: Submission = { text: "fix this", images: [], draft: { text: "fix this", chips: [] } }

// A first start in a new folder, wired as index.tsx wires it: a yes starts the session anew.
function start() {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), "first-")))
  mkdirSync(join(cwd, ".git"))
  const files = { folders: join(cwd, "trust.json"), mcp: join(cwd, "mcp-trust.json") }
  const opening = createSession()
  const [store, setStore] = createSignal(opening)
  const [allAsked, setAllAsked] = createSignal(false)
  const sent: { text: string; to: SessionStore }[] = []
  let switching = false
  let later: (() => void)[] = []
  const question = createFolderQuestion({
    cwd,
    files,
    store: () => store(),
    begun: () => false,
    startAgain: async () => {
      switching = true
      const next = createSession()
      if (!question.offer(next, folderTrusted(cwd, files.folders))) setAllAsked(true)
      await tick()
      setStore(next)
      switching = false
      for (const run of later.splice(0)) run()
      return true
    },
    later: () => {},
    next: () => setAllAsked(true),
  })
  if (!question.offer(opening, false)) setAllAsked(true)
  startFirst(
    { open: null, list: false, send: message },
    {
      ready: () => allAsked() && !questionOpen(store().state),
      store: () => store(),
      switcher: {
        after: (run) => void (switching ? later.push(run) : run()),
        typed: (submission) => void sent.push({ text: submission.text, to: store() }),
        giveBack: () => {},
        open: () => Promise.resolve(),
      },
    },
  )
  const answer = (option: string | null) => {
    const ask = store()
      .state.items.map((id) => store().state.byId[id])
      .find((item) => item?.kind === "ask" && item.status === "pending")
    if (ask?.kind !== "ask") throw new Error("no ask is open")
    return question.answer(
      ask.requestId,
      option ? { type: "option", option, note: null } : { type: "declined", chat: false },
    )
  }
  return { sent, opening, question, answer }
}

test.each([
  ["yes", "yes"],
  ["no", "no"],
  ["Esc", null],
])("the command line's message goes out once, after the folder question is answered with %s", async (_, option) => {
  const app = start()
  await tick()
  expect(app.sent).toEqual([])
  await app.answer(option)
  await tick()
  expect(app.sent.map(({ text }) => text)).toEqual(["fix this"])
  // A yes starts the session anew, and the message goes to that one.
  expect(app.sent[0]?.to === app.opening).toBe(option !== "yes")
  app.question.ask()
  await app.answer(null)
  await tick()
  expect(app.sent).toHaveLength(1)
})
