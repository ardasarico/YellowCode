import { expect, test } from "bun:test"
import type { Agent } from "../agent/agent.ts"
import type { FilesOutcome } from "../rewind/rewind-files.ts"
import { createSession } from "../session/session.ts"
import { controlProblem } from "../session/problem.ts"
import type { Live } from "./live.ts"
import { createRewinds } from "./rewinds.ts"

// A session with one prompt that is taken back, whose files give `outcome`.
async function rewound(outcome: FilesOutcome, refused: string | null = null, keptFiles = false) {
  const store = createSession()
  store.event({ type: "user", prompt: "p1", text: "one", images: [], to: null, history: true, cutPoint: true, at: 0 })
  const userId = store.state.items.find((id) => store.state.byId[id]?.kind === "user") ?? ""
  const calls: string[] = []
  const done = (name: string) => () => {
    calls.push(name)
    return Promise.resolve({ ok: true as const, note: null })
  }
  const agent: Pick<Agent, "cut" | "undoCut"> = { cut: done("cut"), undoCut: done("undo") }
  const subagents: Pick<Live["subagents"], "rewound"> = {
    rewound: (undone) => Promise.resolve(keptFiles && undone.has(userId) ? ["reader"] : []),
  }
  /* oxlint-disable typescript/no-unsafe-type-assertion */
  // SAFETY: a rewind reads no more of a Live than this.
  const live = { store, agent, subagents } as Live
  /* oxlint-enable typescript/no-unsafe-type-assertion */
  const rewinds = createRewinds({
    files: {
      refused: () => refused,
      rewind: () => Promise.resolve(outcome),
      redo: () => Promise.resolve(outcome),
      adopt: () => Promise.resolve(null),
    },
    sends: { queueRewind: (work) => work(), redone: () => {} },
    loadEarlier: () => Promise.resolve(),
  })
  const answer = await rewinds.rewind(live, { userId, prompts: 1, files: [], keptFiles }, [])
  return { answer, calls, hidden: store.state.rewound !== null, said: controlProblem()?.text ?? null }
}

test("a rewind whose files stay takes its cut back, and the conversation stays too", async () => {
  expect(await rewound({ kind: "done", paths: [], kept: [] }, "not now")).toEqual({
    answer: false,
    calls: [],
    hidden: false,
    said: "Couldn't rewind the files: not now",
  })
  expect(await rewound({ kind: "failed", reason: "disk full" })).toEqual({
    answer: false,
    calls: ["cut", "undo"],
    hidden: false,
    said: "Couldn't rewind the files: disk full",
  })
  const changed = { kind: "changed" as const, paths: ["a.txt"], deletes: [], edited: ["a.txt"], unsure: [], stays: [] }
  expect(await rewound(changed)).toMatchObject({ answer: changed, calls: ["cut", "undo"], hidden: false })
  expect(await rewound({ kind: "done", paths: ["a.txt"], kept: ["b.txt"] })).toEqual({
    answer: true,
    calls: ["cut"],
    hidden: true,
    said: "1 file kept as it is: b.txt",
  })
})

test("a rewind of the chat alone stops the subagents of its turns too, as the agent forgets them", async () => {
  expect(await rewound({ kind: "failed", reason: "not used" }, null, true)).toEqual({
    answer: true,
    calls: ["cut"],
    hidden: true,
    said: "Stopped reader, which /redo does not start again",
  })
})
