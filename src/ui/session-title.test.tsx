import { expect, test } from "bun:test"
import { createRoot } from "solid-js"
import { memoryCaps } from "../agent/memory-kind.ts"
import { createSession } from "../session/session.ts"
import type { SessionTitle } from "../session/titler.ts"
import { useShownTitle } from "./session-title.ts"

function shown(title?: SessionTitle, taken: string[] = []) {
  const store = createSession()
  const kept: string[] = []
  let answers = 0
  const used = createRoot(() =>
    useShownTitle(
      {
        session: store.state,
        caps: { ...memoryCaps, rename: true },
        title,
        oneShot: () => Promise.resolve(`TITLE: Work ${++answers}\nSUMMARY: step ${answers}`),
        onTitle: (name) => kept.push(name),
        freeTitle: (name) => (taken.includes(name) ? `${name} 2` : name),
      },
      () => false,
      () => {},
    ),
  )
  const say = async (text: string) => {
    store.event({ type: "user", prompt: text, text, images: [], to: null, history: false, cutPoint: true, at: 1 })
    await Bun.sleep(5)
    return used.title()
  }
  return { store, kept, say }
}

test("the first title stays and only its summary follows the work; a /clear starts over", async () => {
  const one = shown()
  expect(await one.say("first")).toEqual({ title: "Work 1", summary: "step 1" })
  expect(await one.say("second")).toEqual({ title: "Work 1", summary: "step 2" })
  expect(one.kept).toEqual(["Work 1"])
  one.store.event({ type: "reset", at: 2 })
  expect(await one.say("third")).toEqual({ title: "Work 3", summary: "step 3" })
})

test("a resumed session keeps its title, unless it only went by its first message", async () => {
  const titled = shown({ title: "Coffee cup", summary: "What is in this picture?" })
  expect(await titled.say("next")).toEqual({ title: "Coffee cup", summary: "step 1" })
  const untitled = shown({ title: "What is in this…", summary: "What is in this picture?" })
  expect((await untitled.say("next"))?.title).toBe("Work 1")
})

test("a title another open session has gets a number", async () => {
  expect((await shown(undefined, ["Work 1"]).say("first"))?.title).toBe("Work 1 2")
})
