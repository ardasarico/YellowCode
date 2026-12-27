import { afterAll, expect, test } from "bun:test"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { ModelGroup } from "../agent/lists.ts"
import { readCatalog, saveListed } from "./catalog.ts"
import { ensureCatalog } from "./refresh.ts"

const dir = mkdtempSync(join(tmpdir(), "yc-refresh-"))
afterAll(() => rmSync(dir, { recursive: true, force: true }))

const list = (window: number | null): ModelGroup[] => [
  {
    provider: null,
    applies: "now",
    models: [
      {
        ref: { provider: null, id: "sonnet" },
        label: "sonnet",
        note: "",
        resolves: null,
        efforts: [],
        images: true,
        window,
      },
    ],
  },
]

test("a list a session told without context windows is asked for again, once", async () => {
  const file = join(dir, "models.json")
  let asked = 0
  let window: number | null = null
  const kind = {
    id: "claude",
    detect: () => Promise.resolve({ installed: true, version: "1", blocked: null, signedIn: null } as const),
    listModels: () => {
      asked++
      return Promise.resolve(list(window))
    },
  }
  const windowNow = () => readCatalog(file).providers["claude"]?.groups[0]?.models[0]?.window
  saveListed("claude", "1", list(null), file)
  window = 200_000
  expect(await ensureCatalog(kind, dir, file)).toBe(true)
  await Bun.sleep(10)
  expect(windowNow()).toBe(200_000)
  // One the provider itself does not tell is not asked for over and over.
  window = null
  const other = { ...kind, id: "copilot" }
  saveListed("copilot", "1", list(null), file)
  await ensureCatalog(other, dir, file)
  await Bun.sleep(10)
  saveListed("copilot", "1", list(null), file)
  await ensureCatalog(other, dir, file)
  await Bun.sleep(10)
  expect(asked).toBe(2)
})

test("a list is used before its context windows are known, and they are not asked for twice", async () => {
  const file = join(dir, "early.json")
  const windows = Promise.withResolvers<ModelGroup[]>()
  let asked = 0
  const kind = {
    id: "claude",
    detect: () => Promise.resolve({ installed: true, version: "2", blocked: null, signedIn: null } as const),
    listModels: (_: string, early?: (groups: ModelGroup[]) => void) => {
      asked++
      early?.(list(null))
      return windows.promise
    },
  }
  const windowNow = () => readCatalog(file).providers["claude"]?.groups[0]?.models[0]?.window
  expect(await ensureCatalog(kind, dir, file)).toBe(true)
  expect(windowNow()).toBeNull()
  expect(await ensureCatalog(kind, dir, file)).toBe(true)
  windows.resolve(list(200_000))
  await Bun.sleep(10)
  expect(windowNow()).toBe(200_000)
  expect(asked).toBe(1)
})
