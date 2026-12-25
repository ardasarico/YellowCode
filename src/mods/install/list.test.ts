import { afterAll, expect, test } from "bun:test"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fetchList, type ListedMod, parseList, readCachedList, writeCachedList } from "./list.ts"

const entry: ListedMod = {
  id: "ci-status",
  name: "CI status",
  description: "Shows CI",
  repo: "someone/ci-status",
  version: "0.3.1",
  sha: "a".repeat(40),
  treeHash: `sha256-${"A".repeat(43)}=`,
  api: "^0.2",
  agents: "any",
}
const list = { mods: [entry], revoked: [{ id: "old", versions: "all", reason: "broken" }] }

const saved = {
  YELLOWCODE_MOD_LIST: process.env["YELLOWCODE_MOD_LIST"],
  YELLOWCODE_HOME: process.env["YELLOWCODE_HOME"],
}
afterAll(() => {
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
})

test("an entry that cannot be read is named and leaves the others", () => {
  const broken = { ...entry, id: "broken", sha: "abc1234" }
  const later = { format: 2, mods: [{ ...entry, extra: true }, broken, entry], revoked: list.revoked }
  expect(parseList(later)).toEqual({
    ok: true,
    list: { mods: [entry], revoked: [{ id: "old", versions: "all", reason: "broken" }] },
    problems: [
      "mods.json: mods.1.sha: must be a full 40-character commit SHA",
      "mods.json: mods.2.id: is listed twice",
    ],
  })
  expect(parseList({ mods: [] })).toMatchObject({ ok: false })
})

test("a revoke that cannot be read takes every version of its mod off", () => {
  const parsed = parseList({ mods: [], revoked: [{ id: "old", versions: "<2", reason: "broken" }, { reason: "?" }] })
  expect(parsed).toMatchObject({ ok: true, list: { revoked: [{ id: "old", versions: "all", reason: "broken" }] } })
})

test("a fetched list goes through the cache", async () => {
  using server = Bun.serve({ port: 0, fetch: () => Response.json(list) })
  process.env["YELLOWCODE_MOD_LIST"] = `${server.url.href}mods.json`
  process.env["YELLOWCODE_HOME"] = mkdtempSync(join(tmpdir(), "yellowcode-home-"))

  expect(readCachedList()).toBeNull()
  const fetched = await fetchList()
  if (!fetched.ok) throw new Error(fetched.problem)
  writeCachedList(fetched.list, 1000)
  expect(readCachedList()).toEqual({ list: fetched.list, fetchedAt: 1000 })
})
