import { afterEach, expect, setSystemTime, test } from "bun:test"
import { testRender } from "@opentui/solid"
import type { RewindPoint } from "../../session/rewind.ts"
import { RewindDialog } from "./rewind-dialog.tsx"

afterEach(() => void setSystemTime())

const point: RewindPoint = {
  userId: "a",
  text: "tidy the docs",
  from: null,
  files: [],
  hidden: false,
  untracked: false,
  untrackedWhy: null,
  imported: false,
  tasks: [],
  shells: [],
  restores: { paths: ["docs/notes.md"], deletes: ["docs/notes.md"], edited: ["notes.md"], unsure: [], stays: [] },
  outside: [],
}

const later = () => setSystemTime(new Date(Date.now() + 2000))

test("a rewind that loses the user's files goes ahead only by a choice that says so", async () => {
  const rewound: string[][] = []
  const setup = await testRender(
    () => (
      <RewindDialog
        agent="Codex"
        moved
        points={[point]}
        onRewind={(_, seen) => {
          rewound.push(seen)
          return Promise.resolve(null)
        }}
        onFocus={() => {}}
        onGo={() => {}}
        onCopy={() => {}}
        onClose={() => {}}
      />
    ),
    { width: 80, height: 24 },
  )
  const press = async (...keys: Parameters<typeof setup.mockInput.pressKey>[0][]) => {
    for (const key of keys) setup.mockInput.pressKey(key)
    await new Promise((resolve) => setTimeout(resolve, 20))
    await setup.renderOnce()
    return setup.captureCharFrame()
  }
  try {
    await setup.renderOnce()
    expect(setup.captureCharFrame()).toContain("⚠ Loses your changes in 1 file: notes.md")
    expect(setup.captureCharFrame()).toContain("The chat before this moved here and can't be rewound")
    // A second r and a quick Enter do nothing, and Enter then lands on Cancel.
    const question = await press("r")
    expect(question).toContain("These hold changes Codex did not make:")
    expect(question).toContain("● Cancel")
    expect(await press("r", "RETURN")).toContain("● Cancel")
    later()
    expect(await press("RETURN")).toContain("Timeline")
    expect(rewound).toEqual([])

    await press("r")
    await press("ARROW_DOWN", "ARROW_DOWN")
    later()
    await press("RETURN")
    expect(rewound).toEqual([["notes.md"]])
  } finally {
    setup.renderer.destroy()
  }
})

test("a subagent's result is told apart from the user's prompts, and files that may hold other work stand out", async () => {
  const restores = { paths: ["a.ts"], deletes: [], edited: [], unsure: ["a.ts"], stays: [] }
  const setup = await testRender(
    () => (
      <RewindDialog
        agent="Codex"
        points={[point, { ...point, userId: "b", text: "Files edited: a.ts", from: "explore", restores }]}
        onRewind={() => Promise.resolve(null)}
        onFocus={() => {}}
        onGo={() => {}}
        onCopy={() => {}}
        onClose={() => {}}
      />
    ),
    { width: 80, height: 24 },
  )
  try {
    await setup.renderOnce()
    const frame = setup.captureCharFrame()
    expect(frame).toContain("← explore: Files edited: a.ts")
    expect(frame).toContain("? 1 file may hold your changes too: a.ts")
  } finally {
    setup.renderer.destroy()
  }
})
