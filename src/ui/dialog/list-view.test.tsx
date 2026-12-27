import { expect, test } from "bun:test"
import { testRender } from "@opentui/solid"
import { ListView } from "./list-view.tsx"

test("a long value leaves the row's name in view", async () => {
  const row = { id: "a", label: "my-server", value: "changed · waiting for your answer" }
  const setup = await testRender(
    () => (
      <ListView
        sections={[{ title: "", rows: [row] }]}
        lines={[{ kind: "row", row }]}
        selected={undefined}
        view="list"
        rows={3}
        width={34}
      />
    ),
    { width: 50, height: 3 },
  )
  try {
    await setup.renderOnce()
    expect(setup.captureCharFrame()).toContain("my-server changed · waiting")
  } finally {
    setup.renderer.destroy()
  }
})
