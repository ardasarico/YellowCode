import { afterAll, expect, test } from "bun:test"
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const repo = join(import.meta.dir, "../..")
const home = mkdtempSync(join(tmpdir(), "yellowcode-theme-cli-"))
const listed = (id: string, file: string) => ({ id, name: id, author: "someone", file })
const files: Record<string, string> = {
  "themes.json": JSON.stringify({
    themes: [listed("opencode", "good.json"), listed("broken", "broken.json"), listed("dusk", "good.json")],
  }),
  "good.json": readFileSync(join(repo, "official/themes/opencode.json"), "utf8"),
  "broken.json": JSON.stringify({ name: "Broken", dark: {} }),
}
const server = Bun.serve({
  port: 0,
  fetch: (request) =>
    new Response(files[new URL(request.url).pathname.replace("/ardasarico/YellowCode/main/", "")] ?? null, {
      status: 200,
    }),
})
afterAll(() => void server.stop())

async function run(args: string, answers = "") {
  const child = Bun.spawn([process.execPath, "src/index.tsx", "theme", ...args.split(" ")], {
    cwd: repo,
    stdin: new Blob([answers]),
    stdout: "pipe",
    stderr: "pipe",
    env: { ...process.env, YELLOWCODE_HOME: home, YELLOWCODE_RAW: server.url.href.replace(/\/$/, "") },
  })
  const [code, stdout, stderr] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ])
  return { code, output: stdout + stderr }
}

test("theme add writes a listed theme and refuses one that is broken or built in", async () => {
  expect(await run("add opencode")).toMatchObject({ code: 0 })
  expect(readFileSync(join(home, "themes/opencode.json"), "utf8")).toBe(files["good.json"]!)
  const own = join(home, "themes/opencode.json")
  writeFileSync(own, "mine")
  expect(await run("add opencode", "n\n")).toMatchObject({ code: 1 })
  expect(readFileSync(own, "utf8")).toBe("mine")
  expect(await run("add opencode", "y\n")).toMatchObject({ code: 0 })
  expect(readFileSync(own, "utf8")).toBe(files["good.json"]!)
  expect((await run("add broken")).output).toContain("✗ broken: dark.background missing")
  expect((await run("add dusk")).output).toContain("✗ dusk is a built-in theme")
  expect((await run("add nope")).output).toContain("✗ nope is not on the theme list")
  expect(existsSync(join(home, "themes/broken.json"))).toBe(false)
  expect((await run("list")).output).toContain("opencode by someone · added")
  // Seven starts of the app, which take longer than the default limit on a CI machine.
}, 120_000)
