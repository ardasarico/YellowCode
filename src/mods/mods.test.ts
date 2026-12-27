import { expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { framesOf } from "./mods.ts"

test("a mod linked into the mods folder shows its own frames", () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "yellowcode-frames-")))
  const [code, mods] = [join(home, "code", "hello"), join(home, "mods")]
  mkdirSync(code, { recursive: true })
  mkdirSync(mods)
  symlinkSync(code, join(mods, "hello"))
  const stack = `TypeError: x is not a function\n    at run (${code}/index.tsx?v=2:9:3)\n    at call (/app/src/host.ts:1:1)`
  expect(framesOf({ stack }, join(mods, "hello"))).toEqual(["at run (index.tsx:9:3)"])
  rmSync(home, { recursive: true })
})
