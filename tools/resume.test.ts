import { expect, test } from "bun:test"
import type { Release } from "../src/update/channels.ts"
import {
  asksFirst,
  assetPlan,
  betaTagProblem,
  gotNoMachine,
  macArtifact,
  pendingApproval,
  recordedProblem,
  stillMissing,
  SUMS,
  tagProblem,
  unfinishedBeta,
  uploadedFiles,
} from "./resume.ts"

const asset = (sha256: string) => ({ url: "https://example.com/file.tar.gz", sha256 })
const release = (version: string, hash: string): Release => ({
  version,
  commit: "a".repeat(40),
  bundle: "b".repeat(64),
  assets: {
    "darwin-arm64": asset(hash.repeat(64)),
    "darwin-x64": asset(hash.repeat(64)),
    "linux-x64": asset(hash.repeat(64)),
    "linux-arm64": asset(hash.repeat(64)),
  },
})

const ended = (conclusion: string, ...jobs: object[]) => gotNoMachine(JSON.stringify({ conclusion, jobs }))

const rules = (...protection_rules: object[]) => asksFirst(JSON.stringify({ name: "release", protection_rules }))

const waiting = (name: string, mine: boolean) =>
  pendingApproval(JSON.stringify([{ environment: { id: 7, name }, current_user_can_approve: mine }]))

const view = (isDraft: boolean, state: string, digest: string | null) =>
  uploadedFiles("v1.0.0", JSON.stringify({ isDraft, assets: [{ name: SUMS, state, digest }] }))

test("a tag on another commit stops the release", () => {
  expect(tagProblem("v1.0.0", null, "a".repeat(40))).toBeNull()
  expect(tagProblem("v1.0.0", "a".repeat(40), "a".repeat(40))).toBeNull()
  expect(tagProblem("v1.0.0", "c".repeat(40), "a".repeat(40))).toContain("never moved")
})

test("a beta rerun takes the tag's commit only when it is the release commit on main", () => {
  expect(betaTagProblem("v1.0.0-beta.1", "release: v1.0.0-beta.1", true)).toBeNull()
  expect(betaTagProblem("v1.0.0-beta.1", "fix: something", true)).toContain("not on its release commit")
  expect(betaTagProblem("v1.0.0-beta.1", "release: v1.0.0-beta.1", false)).toContain("not on origin/main")
})

test("an unfinished beta is one package.json is ahead of the channel with", () => {
  expect(unfinishedBeta("1.0.0-beta.2", release("1.0.0-beta.1", "1"))).toBe(true)
  expect(unfinishedBeta("1.0.0-beta.1", release("1.0.0-beta.1", "1"))).toBe(false)
  expect(unfinishedBeta("1.0.0-beta.1", null)).toBe(false)
})

test("uploaded files keep their hashes and only the missing ones are uploaded", () => {
  const built = release("1.0.0", "1").assets
  expect(assetPlan("v1.0.0", built, {})).toEqual({
    assets: built,
    upload: [
      "yellowcode-darwin-arm64.tar.gz",
      "yellowcode-darwin-x64.tar.gz",
      "yellowcode-linux-x64.tar.gz",
      "yellowcode-linux-arm64.tar.gz",
      SUMS,
    ],
  })
  const partly = assetPlan("v1.0.0", built, { "yellowcode-darwin-arm64.tar.gz": "2".repeat(64) })
  if ("problem" in partly) throw new Error(partly.problem)
  expect(partly.assets["darwin-arm64"].sha256).toBe("2".repeat(64))
  expect(partly.assets["linux-x64"].sha256).toBe("1".repeat(64))
  expect(partly.upload).toHaveLength(4)
  expect(partly.upload).not.toContain("yellowcode-darwin-arm64.tar.gz")

  const all = Object.fromEntries(
    [...partly.upload, "yellowcode-darwin-arm64.tar.gz"].map((name) => [name, "2".repeat(64)]),
  )
  expect(assetPlan("v1.0.0", built, all)).toEqual({ assets: release("1.0.0", "2").assets, upload: [] })
  expect(assetPlan("v1.0.0", built, { [SUMS]: "2".repeat(64) })).toHaveProperty("problem")
})

test("the state of a GitHub release is read from gh's JSON", () => {
  expect(view(false, "uploaded", `sha256:${"3".repeat(64)}`)).toEqual({ files: { [SUMS]: "3".repeat(64) } })
  expect(view(true, "uploaded", `sha256:${"3".repeat(64)}`)).toHaveProperty("problem")
  expect(view(false, "starter", null)).toHaveProperty("problem")
  expect(view(false, "uploaded", null)).toHaveProperty("problem")
  expect(uploadedFiles("v1.0.0", "not json")).toHaveProperty("problem")
})

test("a rerun never changes the release channels.json records", () => {
  const recorded = release("1.0.0", "1")
  expect(recordedProblem(recorded, release("1.0.0", "1"))).toBeNull()
  expect(recordedProblem(recorded, release("1.0.0", "2"))).toContain("other hashes")
  expect(recordedProblem(recorded, { ...recorded, bundle: "c".repeat(64) })).toContain("differs")
  expect(recordedProblem(recorded, { ...recorded, commit: "c".repeat(40) })).toContain("records")
})

test("a release goes on by itself only when GitHub had no machine for a job", () => {
  const passed = { conclusion: "success", steps: [{}] }
  const noMachine = { conclusion: "cancelled", steps: [] }
  expect(ended("failure", passed, noMachine, { conclusion: "skipped", steps: [] })).toBe(true)
  expect(ended("failure", { conclusion: "failure", steps: [{}] }, noMachine)).toBe(false)
  expect(ended("failure", passed, { conclusion: "cancelled", steps: [{}] })).toBe(false)
  expect(ended("cancelled", passed, noMachine)).toBe(false)
  expect(gotNoMachine("")).toBe(false)
})

test("a release needs an environment that asks a reviewer first", () => {
  const reviewer = { type: "User", reviewer: { login: "someone" } }
  expect(rules({ type: "branch_policy" }, { type: "required_reviewers", reviewers: [reviewer] })).toBe(true)
  expect(rules({ type: "required_reviewers", reviewers: [] })).toBe(false)
  expect(rules({ type: "wait_timer", wait_timer: 5 })).toBe(false)
  expect(rules()).toBe(false)
  expect(asksFirst("not json")).toBe(false)
})

test("only the publish job is approved, and only the newest macOS binaries count", () => {
  expect(waiting("release", true)).toEqual({ environment: 7, mine: true })
  expect(waiting("release", false)).toEqual({ environment: 7, mine: false })
  expect(waiting("other", true)).toBeNull()
  expect(pendingApproval("[]")).toBeNull()

  const artifacts = [
    { id: 3, name: "tarballs-mac" },
    { id: 9, name: "tarballs-linux" },
    { id: 5, name: "tarballs-mac" },
  ]
  expect(macArtifact(JSON.stringify({ artifacts }))).toBe(5)
  expect(macArtifact(JSON.stringify({ artifacts: [artifacts[1]] }))).toBeNull()
})

test("a release waits for packages npm shows late, and names the ones that never come", async () => {
  const shownAfter: Record<string, number> = { here: 0, late: 2, never: 9 }
  let waited = 0
  const missing = await stillMissing(
    Object.keys(shownAfter),
    (name) => waited >= (shownAfter[name] ?? 0),
    3,
    () => Promise.resolve(void waited++),
  )
  expect({ missing, waited }).toEqual({ missing: ["never"], waited: 3 })
})
