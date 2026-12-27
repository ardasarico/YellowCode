import { expect, setSystemTime, test } from "bun:test"
import { testRender } from "@opentui/solid"
import { createSignal } from "solid-js"
import type { Changes } from "../../changes/changes.ts"
import type { Turn, TurnFile } from "../../changes/turns.ts"
import { createSession } from "../../session/session.ts"
import { startTheme } from "../../theme/theme.ts"
import { ChangesWindow } from "./changes-window.tsx"
import type { Note } from "./notes.ts"

const file = (path: string, more: Partial<TurnFile> = {}): TurnFile => ({
  path,
  from: null,
  status: "changed",
  plus: 1,
  minus: 1,
  what: "text",
  by: null,
  putBack: false,
  trees: null,
  outside: null,
  ...more,
})
const turn = (prompt: string): Turn => ({ prompts: [prompt], at: 0, running: false, tracked: true, segments: [] })

async function open(over: Partial<Changes>, size = { width: 120, height: 40 }) {
  const session = createSession().state
  const sent: string[] = []
  const [notes, setNotes] = createSignal<Note[]>([])
  const changes: Changes = {
    offReason: () => null,
    turns: () => Promise.resolve({ root: "/work", turns: [turn("u1")] }),
    ofTurn: () => Promise.resolve({ files: [file("src/a.ts"), file("src/b.ts")], notHeld: [] }),
    ofSession: () => Promise.resolve({ files: [], notHeld: [], untracked: 0 }),
    summary: () => Promise.resolve({ files: 0, plus: 0, minus: 0 }),
    diff: ({ path }) =>
      Promise.resolve({
        hunks: [{ oldStart: 1, oldLines: 1, newStart: 1, newLines: 1, lines: [`-old ${path}`, `+new ${path}`] }],
        left: 0,
      }),
    uncommitted: () => Promise.resolve({ kind: "no repository" }),
    uncommittedDiff: () => Promise.resolve(null),
    putBack: () => Promise.resolve({ kind: "untracked" }),
    bringBack: () => Promise.resolve({ kind: "untracked" }),
    ...over,
  }
  const setup = await testRender(
    () => (
      <ChangesWindow
        changes={changes}
        session={session}
        cwd="/work"
        branch="main"
        agent="Codex"
        start={{ view: "turn" }}
        version={0}
        notes={notes()}
        onNotes={setNotes}
        asked={false}
        onMoved={() => {}}
        onSend={(text) => sent.push(text)}
        onClose={() => {}}
      />
    ),
    size,
  )
  startTheme(setup.renderer.nativeScene, "terminal")
  const settle = async () => {
    await new Promise((resolve) => setTimeout(resolve, 20))
    await setup.renderOnce()
    return setup.captureCharFrame()
  }
  await settle()
  return {
    sent,
    press: async (...keys: Parameters<typeof setup.mockInput.pressKey>[0][]) => {
      for (const key of keys) setup.mockInput.pressKey(key)
      return settle()
    },
    type: async (text: string) => {
      await setup.mockInput.typeText(text)
      return settle()
    },
    end: () => setup.renderer.destroy(),
  }
}

test.each([
  [120, 40],
  [80, 24],
])("a note on a line goes to the prompt with its place, at %dx%d", async (width, height) => {
  const { press, type, sent, end } = await open({}, { width, height })
  try {
    await press("ARROW_DOWN")
    expect(await press("ARROW_RIGHT")).toContain("new src/b.ts")
    await press("ARROW_DOWN", "n")
    // The window's own keys are letters of the note now.
    expect(await type("so x is null")).toContain("└ so x is null")
    expect(await press("RETURN")).toContain("s 1 note to prompt")
    await press("s")
    expect(sent).toEqual(["Notes on the changes:\n- src/b.ts:1 `new src/b.ts`: so x is null"])
  } finally {
    end()
  }
})

test("a file with other changes goes back only by a choice that says so", async () => {
  const asked: unknown[] = []
  const { press, end } = await open({
    putBack: (_session, prompts, paths, agreed) => {
      asked.push([prompts, paths, agreed])
      return Promise.resolve(
        agreed
          ? { kind: "done", paths: ["src/a.ts"], undoable: true }
          : { kind: "asks", edited: ["src/a.ts"], later: 0, unsure: [] },
      )
    },
  })
  try {
    const question = await press("x")
    expect(question).toContain("It also has changes Codex did not make.")
    expect(question).toContain("● Cancel")
    setSystemTime(new Date(Date.now() + 2000))
    expect(await press("RETURN")).not.toContain("Cancel")
    expect(asked).toEqual([[["u1"], ["src/a.ts"], undefined]])

    await press("x")
    await press("ARROW_DOWN")
    setSystemTime(new Date(Date.now() + 2000))
    expect(await press("RETURN")).toContain("Put back · x brings it back")
    expect(asked.at(-1)).toEqual([["u1"], ["src/a.ts"], { edited: ["src/a.ts"], unsure: [], later: 0 }])
  } finally {
    setSystemTime()
    end()
  }
})

test("a file a command may have shared with the user is marked, and x names the reason", async () => {
  const { press, end } = await open({
    ofTurn: () => Promise.resolve({ files: [file("a.ts", { by: "unsure" }), file("b.ts")], notHeld: [] }),
    putBack: () => Promise.resolve({ kind: "asks", edited: [], unsure: ["a.ts"], later: 0 }),
  })
  try {
    expect(await press("ARROW_UP")).toContain("? M a.ts")
    const question = await press("x")
    expect(question).toContain("It changed while Codex ran a command, a hook or an edit,")
    expect(question).toContain("● Cancel")
  } finally {
    end()
  }
})

test("a second x brings the file back even before the files are read again", async () => {
  const done: string[] = []
  let reads = 0
  const { press, end } = await open({
    // Every read after the first one never ends.
    ofTurn: () => (reads++ === 0 ? Promise.resolve({ files: [file("a.ts")], notHeld: [] }) : new Promise(() => {})),
    putBack: () => {
      done.push("put")
      return Promise.resolve({ kind: "done", paths: ["a.ts"], undoable: true })
    },
    bringBack: () => {
      done.push("bring")
      return Promise.resolve({ kind: "done", paths: ["a.ts"], undoable: true })
    },
  })
  try {
    expect(await press("x")).toContain("x bring back")
    await press("x")
    expect(done).toEqual(["put", "bring"])
  } finally {
    end()
  }
})
