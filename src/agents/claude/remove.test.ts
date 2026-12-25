import { afterAll, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { removeTranscript, sharedPrompts } from "./remove.ts"

const temp = mkdtempSync(join(tmpdir(), "yc-remove-"))
afterAll(() => rmSync(temp, { recursive: true, force: true }))

const id = (digit: string) => `${digit.repeat(8)}-1111-4111-8111-111111111111`
const prompt = (uuid: string) => JSON.stringify({ type: "user", uuid, message: { role: "user", content: "hi" } })

const refused = (path: string, name: string) =>
  removeTranscript(path, name).then(
    () => false,
    () => true,
  )

test("a delete takes the session's transcript and folder only, and knows the prompts a fork has too", async () => {
  const [one, copy, other] = [id("a"), id("b"), id("c")]
  const file = (session: string) => join(temp, `${session}.jsonl`)
  writeFileSync(file(one), [prompt(id("1")), prompt(id("2"))].join("\n"))
  writeFileSync(file(copy), [prompt(id("1")), prompt(id("3"))].join("\n"))
  writeFileSync(file(other), prompt(id("4")))
  for (const session of [one, other]) mkdirSync(join(temp, session, "subagents"), { recursive: true })

  expect([...(await sharedPrompts(file(one), new Set([id("1"), id("2")])))]).toEqual([id("1")])
  await removeTranscript(file(one), one)
  expect(readdirSync(temp).toSorted()).toEqual([`${copy}.jsonl`, other, `${other}.jsonl`])

  // A name that is no session id could name another folder.
  expect(await refused(join(temp, "...jsonl"), "..")).toBe(true)
  expect(await refused(file(copy), other)).toBe(true)
  expect(readdirSync(temp)).toHaveLength(3)
})
