import { afterAll, expect, test } from "bun:test"
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { shellFolder } from "./ask-folder.ts"

const root = await mkdtemp(join(tmpdir(), "yc-ask-folder-"))
afterAll(() => rm(root, { recursive: true, force: true }))

// claude 2.1.354: `mkdir -p sub && cd sub`, then `rm -rf ./*` in the same turn.
const recorded = await readFile(join(import.meta.dir, "../../../fixtures/claude-ask-cwd.jsonl"), "utf8")

test("an asked call's folder is the one its transcript line says, also when the line comes late", async () => {
  const file = join(root, "session.jsonl")
  const lines = recorded.trim().split("\n")
  const asked = lines.findIndex((line) => line.includes('"id":"toolu_mock0001"'))
  await writeFile(file, `${lines.slice(0, asked).join("\n")}\n`)
  const found = shellFolder(file, "toolu_mock0001")
  await Bun.sleep(120)
  await writeFile(file, recorded)
  expect(await found).toBe("/work/project/sub")
  expect(await shellFolder(file, "toolu_mock0000")).toBe("/work/project")
  expect(await shellFolder(file, "toolu_none", 0)).toBeNull()
  expect(await shellFolder(join(root, "none.jsonl"), "toolu_mock0001", 0)).toBeNull()
})
