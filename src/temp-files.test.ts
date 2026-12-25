import { expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { sweepLeftovers } from "./temp-files.ts"

test("the sweep takes what a dead YellowCode left, and nothing a running one holds", () => {
  const temp = mkdtempSync(join(tmpdir(), "yc-sweep-"))
  try {
    const dead = Bun.spawnSync(["sh", "-c", "echo $$"]).stdout.toString().trim()
    const kept = [`yellowcode-prompt-${process.pid}-abc123`, "yellowcode-prompt-abc123", "yellowcode-viewed-abc123"]
    for (const name of [...kept, `yellowcode-prompt-${dead}-abc123`]) mkdirSync(join(temp, name))
    sweepLeftovers(join(temp, "none"), temp)
    expect(readdirSync(temp).toSorted()).toEqual(kept.toSorted())
  } finally {
    rmSync(temp, { recursive: true, force: true })
  }
})
