import { afterAll, expect, test } from "bun:test"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { SessionHit } from "../../agent/sessions.ts"
import { saidIn } from "../claude/session-list.ts"
import { searchFiles } from "./find-text.ts"

const temp = mkdtempSync(join(tmpdir(), "yc-find-"))
afterAll(() => rmSync(temp, { recursive: true, force: true }))

const user = (text: string) => JSON.stringify({ type: "user", message: { role: "user", content: text } })
const tool = (text: string) =>
  JSON.stringify({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t", content: text }] } })

async function search(query: string, lines: string[]) {
  const path = join(temp, "s.jsonl")
  writeFileSync(path, `${lines.join("\n")}\n`)
  const hits: SessionHit[] = []
  const ref = { agent: "claude", id: "s" }
  const found = { hit: (hit: SessionHit) => hits.push(hit), done: () => {} }
  await searchFiles(query, [{ ref, path }], saidIn, new AbortController().signal, found)
  return hits.map((hit) => hit.line)
}

test("a search finds what was said, in any case and as it is written in the file, not what a tool printed", async () => {
  const lines = [tool('the "Şişe" file'), user('First line\nOpen the "ŞIŞE" \\ file now\nlast line')]
  expect(await search('"şişe" \\', lines)).toEqual([{ before: "Open the ", match: '"ŞIŞE" \\', after: " file now" }])
  expect(await search('the "şişe"', [tool('the "Şişe" file')])).toEqual([])
})

test("a line over the edge of two pieces of a big file is found whole", async () => {
  const filler = user("x".repeat(1024 * 1024 - 100))
  expect(await search("needle", [filler, filler, user(`${"y ".repeat(60_000)}needle here`), filler])).toEqual([
    { before: "y ".repeat(100), match: "needle", after: " here" },
  ])
})
