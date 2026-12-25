import { expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { parseChannels } from "./channels.ts"

const asset = { url: "https://example.com/yellowcode.tar.gz", sha256: "a".repeat(64) }
const release = {
  version: "0.3.0-beta.1",
  commit: "b".repeat(40),
  bundle: "c".repeat(64),
  assets: { "darwin-arm64": asset, "darwin-x64": asset, "linux-x64": asset, "linux-arm64": asset },
}
const problem = (beta: unknown) => {
  const result = parseChannels(JSON.stringify({ stable: null, beta }))
  return result.ok ? null : result.problem
}

test("a channel file is read, or says what is wrong with it", () => {
  expect(problem(release)).toBeNull()
  expect(problem(null)).toBeNull()
  expect(problem({ ...release, version: "1.0.0-rc.1" })).toBeNull()
  expect(problem({ ...release, version: "1.0" })).toBe(
    "channels.json: beta.version: must be a version like 1.2.3 or 1.2.3-beta.4",
  )
  const { "linux-arm64": _missing, ...three } = release.assets
  expect(problem({ ...release, assets: three })).toStartWith("channels.json: beta.assets.linux-arm64:")
  const short = { ...asset, sha256: "abc" }
  expect(problem({ ...release, assets: { ...release.assets, "darwin-x64": short } })).toBe(
    "channels.json: beta.assets.darwin-x64.sha256: must be 64 hex characters",
  )
})

test("a broken channel leaves the other one, and unknown fields are ignored", () => {
  const stable = { ...release, version: "0.3.0", later: true }
  const result = parseChannels(JSON.stringify({ format: 2, stable, beta: { version: "x" }, nightly: 1 }))
  if (!result.ok) throw new Error(result.problem)
  expect(result.channels.stable?.version).toBe("0.3.0")
  expect(result.channels.beta).toBeNull()
  expect(result.problems).toHaveLength(1)
})

// Versions up to 0.8 need both channels whole and drop the file over any other version name.
test("the committed channel file is one that installed versions can read", () => {
  const result = parseChannels(readFileSync(join(import.meta.dir, "../../release/channels.json"), "utf8"))
  if (!result.ok) throw new Error(result.problem)
  expect(result.problems).toEqual([])
  for (const entry of Object.values(result.channels)) {
    if (entry) expect(entry.version).toMatch(/^\d+\.\d+\.\d+(?:-beta\.\d+)?$/)
  }
})
