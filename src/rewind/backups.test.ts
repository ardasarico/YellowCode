import { afterAll, expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createBackups } from "./backups.ts"
import { openSnapshots } from "./snapshots.ts"

const temp = mkdtempSync(join(tmpdir(), "yellowcode-backups-"))
const root = join(temp, "store")
const saved = { HOME: process.env["HOME"], YELLOWCODE_SNAPSHOT_DIR: process.env["YELLOWCODE_SNAPSHOT_DIR"] }
mkdirSync(join(temp, "home"))
process.env["HOME"] = join(temp, "home")
process.env["YELLOWCODE_SNAPSHOT_DIR"] = root
afterAll(() => {
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  rmSync(temp, { recursive: true, force: true })
})

const DAY = 24 * 60 * 60 * 1000
const MB = 1024 * 1024
const longAgo = new Date(Date.now() - 2 * DAY)

// A closed project whose folder may be gone, with one prompt for each age in days and a new 1 MB file at each.
async function project(name: string, ages: number[]) {
  const dir = join(temp, name)
  mkdirSync(dir)
  const snapshots = await openSnapshots(dir)
  if (!snapshots) throw new Error("snapshots off")
  mkdirSync(join(snapshots.store, "prompts"), { recursive: true })
  for (const age of ages) {
    writeFileSync(join(dir, "data.bin"), crypto.getRandomValues(new Uint8Array(65536)).toBase64().repeat(1))
    for (let part = 0; part < 11; part++)
      writeFileSync(join(dir, `part-${part}.bin`), crypto.getRandomValues(new Uint8Array(65536)))
    const id = `${name}-${age}`
    // oxlint-disable-next-line no-await-in-loop -- one after another
    const taken = await snapshots.take(id)
    const sentAt = Date.now() - age * DAY
    const point = { id, tree: taken?.tree ?? "", unknown: [] }
    const segment = {
      kind: "turn",
      before: point,
      beforeAt: sentAt,
      after: null,
      changes: [],
      writes: [],
      base: null,
      outside: [],
      outsideKept: [],
    }
    const manifest = { uuid: id, sessionId: name, sentAt, segments: [segment], latest: {}, shells: [] }
    writeFileSync(join(snapshots.store, "prompts", `${id}.json`), JSON.stringify(manifest))
  }
  // As its window left it, a while ago.
  rmSync(join(snapshots.store, `index-${process.pid}`), { recursive: true })
  utimesSync(join(snapshots.store, "project"), longAgo, longAgo)
  const objects = join(snapshots.store, "git", "objects")
  for (const file of readdirSync(objects, { recursive: true, encoding: "utf8" }))
    utimesSync(join(objects, file), longAgo, longAgo)
  rmSync(dir, { recursive: true })
  const prompts = () => (existsSync(snapshots.store) ? readdirSync(join(snapshots.store, "prompts")).toSorted() : null)
  return { store: snapshots.store, prompts }
}

test("every project is pruned by age, and too much is asked about before the oldest goes", async () => {
  const [old, mixed, held] = [
    await project("old", [30, 20]),
    await project("mixed", [30, 5, 4, 3]),
    await project("held", [30, 6]),
  ]
  // What is no store of ours is left alone, whatever it is called.
  mkdirSync(join(root, "photos"))
  writeFileSync(join(root, "photos", "cat.jpg"), "")
  mkdirSync(join(root, ".gone-fishing"))
  const backups = createBackups({ root, days: () => 7, limit: 4 * MB, open: () => new Set(["held"]) })

  expect(await backups.check()).toBe(true)
  // The project with nothing left goes as a whole; an open session keeps its own whatever its age.
  expect(old.prompts()).toBeNull()
  expect(mixed.prompts()).toEqual(["mixed-3.json", "mixed-4.json", "mixed-5.json"])
  expect(held.prompts()).toEqual(["held-30.json", "held-6.json"])
  expect(await backups.check()).toBe(false)

  const asked = backups.tooBig()
  expect(asked?.largest.map(({ name }) => name.split("/").at(-1))).toEqual(["mixed", "held"])
  // Once kept, only a good deal more brings the question back.
  backups.keep()
  expect(backups.tooBig()).toBeNull()

  expect(await backups.deleteOldest()).toMatchObject({ fits: true, deleted: true })
  expect(mixed.prompts()).not.toContain("mixed-5.json")
  expect(mixed.prompts()).toContain("mixed-3.json")
  expect(held.prompts()).toEqual(["held-30.json", "held-6.json"])

  // The open session alone is over the limit: nothing goes for it.
  const tight = createBackups({ root, days: () => 7, limit: MB, open: () => new Set(["held"]) })
  const rest = mixed.prompts()
  expect(await tight.deleteOldest()).toMatchObject({ fits: false, deleted: false })
  expect(mixed.prompts()).toEqual(rest)
  expect(readdirSync(join(root, "photos"))).toEqual(["cat.jpg"])
  expect(readdirSync(root).filter((name) => name.startsWith("."))).toEqual([".gone-fishing"])
}, 30_000)
