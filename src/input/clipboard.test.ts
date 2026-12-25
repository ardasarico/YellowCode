import { afterEach, beforeEach, expect, test } from "bun:test"
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { writeClipboard } from "./clipboard.ts"

const KEYS = ["PATH", "WAYLAND_DISPLAY", "DISPLAY", "TMUX"]
const platform = process.platform
const saved = KEYS.map((key) => [key, process.env[key]] as const)
let bin = ""

const program = (name: string, script: string) => {
  writeFileSync(join(bin, name), `#!/bin/sh\n${script}\n`)
  chmodSync(join(bin, name), 0o755)
}
const terminal: string[] = []
const osc52 = (text: string) => terminal.push(text) > 0

beforeEach(() => {
  bin = mkdtempSync(join(tmpdir(), "yellowcode-clipboard-"))
  terminal.length = 0
  Object.defineProperty(process, "platform", { value: "linux" })
  process.env["PATH"] = `${bin}:/usr/bin:/bin`
  process.env["WAYLAND_DISPLAY"] = "wayland-0"
  process.env["DISPLAY"] = ":0"
  delete process.env["TMUX"]
})
afterEach(() => {
  Object.defineProperty(process, "platform", { value: platform })
  for (const [key, value] of saved) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  rmSync(bin, { recursive: true })
})

test("a copy on Linux goes to the program, which may stay behind to hold the text", async () => {
  program("wl-copy", `cat > ${bin}/copied\nsleep 5 &`)
  const start = performance.now()
  expect(await writeClipboard("héllo", osc52)).toBe(true)
  expect(performance.now() - start).toBeLessThan(2000)
  expect(readFileSync(join(bin, "copied"), "utf8")).toBe("héllo")
  expect(terminal).toEqual([])
})

test("one that fails leaves the copy to the next, then to the terminal", async () => {
  program("wl-copy", "exit 1")
  program("xsel", `cat > ${bin}/copied`)
  await writeClipboard("a", osc52)
  expect(readFileSync(join(bin, "copied"), "utf8")).toBe("a")
  program("xsel", "exit 1")
  expect(await writeClipboard("b", osc52)).toBe(true)
  expect(terminal).toEqual(["b"])
})
