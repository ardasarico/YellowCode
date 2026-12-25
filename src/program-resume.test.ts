import { expect, test } from "bun:test"
import { join } from "node:path"

test("the terminal's resume token reaches no command the app runs", () => {
  const script = `
    await import(${JSON.stringify(join(import.meta.dir, "program-resume.ts"))})
    const { runShell } = await import(${JSON.stringify(join(import.meta.dir, "source/shell-command.ts"))})
    console.log((await runShell('echo "token:$OSC7577_TOKEN."', ".", () => {}).done).output)`
  const run = Bun.spawnSync([process.execPath, "-e", script], {
    cwd: join(import.meta.dir, ".."),
    env: { ...process.env, OSC7577_TOKEN: "0123456789abcdef" },
  })
  expect(run.stdout.toString()).toContain("token:.")
})
