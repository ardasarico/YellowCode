import { expect, test } from "bun:test"
import type { SessionKind } from "../agent/registry.ts"
import type { SessionEntry, SessionRef } from "../agent/sessions.ts"
import { memoryKind } from "../session/memory-kind.ts"
import { createSaved } from "./saved.ts"

const entry = (agent: string, id: string): SessionEntry => ({
  ref: { agent, id },
  title: id,
  firstPrompt: "",
  cwd: "/",
  branch: null,
  model: null,
  modified: 0,
})

function saved({ open = [], held = [] }: { open?: SessionRef[]; held?: string[] }) {
  const done: string[] = []
  const kind = (agent: string): SessionKind => ({
    ...memoryKind(agent, agent).kind,
    heldElsewhere: ({ id }) => Promise.resolve(held.includes(id)),
    remove: {
      loses: "all of it",
      run({ id }) {
        done.push(`${agent} removed ${id}`)
        return Promise.resolve(id === "stuck" ? { ok: false, problem: "no" } : { ok: true, note: null })
      },
      shared: () => Promise.resolve(new Set(["p1"])),
    },
  })
  const kinds = new Map(["One", "Two"].map((agent) => [agent, kind(agent)]))
  const sessions = createSaved({
    kindOf: (ref) => kinds.get(ref.agent),
    open: () => open,
    left: () => Promise.resolve(),
    prompts: () => Promise.resolve(new Set(["p1", "p2"])),
    forget(ref, shared) {
      done.push(`backups of ${ref.id} but ${[...shared].join()}`)
      return Promise.resolve()
    },
    unpin: (ref) => void done.push(`unpinned ${ref.id}`),
  })
  return { done, ...sessions }
}

test("a delete goes to the session's own agent, and its backups and pin go along", async () => {
  // Sessions of different agents may share an id.
  const { done, remove } = saved({ open: [{ agent: "One", id: "same" }] })
  expect(await remove(entry("Two", "same"))).toBeNull()
  expect(done).toEqual(["Two removed same", "unpinned same", "backups of same but p1"])
})

test("a session open in a window or another program is not deleted, and a refused delete loses nothing", async () => {
  const { done, remove, removal } = saved({ open: [{ agent: "One", id: "open" }], held: ["held"] })
  expect(await removal(entry("One", "open"))).toMatchObject({ ok: false })
  expect(await remove(entry("One", "open"))).toContain("open in another window")
  expect(await remove(entry("One", "held"))).toContain("open in another One")
  expect(done).toEqual([])
  expect(await remove(entry("One", "stuck"))).toBe("no")
  expect(done).toEqual(["One removed stuck"])
})
