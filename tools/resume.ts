// What a rerun of tools/release.ts decides: which steps of a release that stopped halfway are already done.
import { z } from "zod"
import { parseJson } from "../src/json.ts"
import type { Platform, Release } from "../src/update/channels.ts"

export const SUMS = "SHA256SUMS"
export const tarball = (platform: Platform) => `yellowcode-${platform}.tar.gz`

type Problem = { problem: string }

// package.json is ahead of the beta channel only when a beta pushed its commit and then stopped.
export function unfinishedBeta(current: string, beta: Release | null): boolean {
  return /-beta\.\d+$/.test(current) && beta !== null && Bun.semver.order(current, beta.version) === 1
}

// A tag is never moved: a rerun goes on only when origin's tag is on the commit being released.
export function tagProblem(tag: string, tagged: string | null, commit: string): string | null {
  if (!tagged || tagged === commit) return null
  return `${tag} is on ${tagged.slice(0, 7)} at origin, but this release is ${commit.slice(0, 7)}; a tag is never moved, so release a new version`
}

// A beta's commit is made by the release itself, so a rerun cannot compute it again. It takes the tag's commit, and
// only when that is the release's own commit on main.
export function betaTagProblem(tag: string, subject: string, onMain: boolean): string | null {
  if (subject !== `release: ${tag}`)
    return `${tag} is on a commit named "${subject}", not on its release commit; release a new version`
  if (!onMain) return `${tag} is on a commit that is not on origin/main; release a new version`
  return null
}

const View = z.object({
  isDraft: z.boolean(),
  assets: z.array(z.object({ name: z.string(), state: z.string(), digest: z.string().nullish() })),
})

// The sha256 of each file of a GitHub release by name, from `gh release view <tag> --json isDraft,assets`.
export function uploadedFiles(tag: string, text: string): { files: Record<string, string> } | Problem {
  const json = parseJson(text)
  const view = json.ok ? View.safeParse(json.value) : null
  if (!view?.success) return { problem: `gh gave no readable state of the GitHub release ${tag}` }
  if (view.data.isDraft)
    return { problem: `the GitHub release ${tag} is a draft; delete it (gh release delete ${tag}) and run this again` }
  const files: Record<string, string> = {}
  for (const asset of view.data.assets) {
    const sha256 = /^sha256:([0-9a-f]{64})$/.exec(asset.digest ?? "")?.[1]
    if (asset.state !== "uploaded")
      return {
        problem: `${asset.name} of the GitHub release ${tag} is half uploaded; delete it (gh release delete-asset ${tag} ${asset.name}) and run this again`,
      }
    if (!sha256)
      return {
        problem: `GitHub gives no sha256 for ${asset.name} of ${tag}, so a rerun cannot tell what was uploaded; release a new version`,
      }
    files[asset.name] = sha256
  }
  return { files }
}

// What a GitHub release still lacks, and the hashes its tarballs have. A rebuilt tarball differs byte for byte from
// the one uploaded before, so an uploaded file keeps its hash: channels.json and the formula describe what people get.
export function assetPlan(
  tag: string,
  built: Release["assets"],
  uploaded: Record<string, string>,
): { assets: Release["assets"]; upload: string[] } | Problem {
  const hasSums = uploaded[SUMS] !== undefined
  const upload: string[] = []
  const asset = (platform: Platform) => {
    const sha256 = uploaded[tarball(platform)]
    if (!sha256) upload.push(tarball(platform))
    return { url: built[platform].url, sha256: sha256 ?? built[platform].sha256 }
  }
  const assets: Release["assets"] = {
    "darwin-arm64": asset("darwin-arm64"),
    "darwin-x64": asset("darwin-x64"),
    "linux-x64": asset("linux-x64"),
    "linux-arm64": asset("linux-arm64"),
  }
  if (hasSums && upload.length > 0)
    return {
      problem: `the GitHub release ${tag} has its ${SUMS} but lacks ${upload.join(", ")}; delete the sums (gh release delete-asset ${tag} ${SUMS}) and run this again`,
    }
  return { assets, upload: hasSums ? [] : [...upload, SUMS] }
}

// channels.json is public once pushed, so a rerun never rewrites the release it records: what the rerun has must
// match it.
export function recordedProblem(recorded: Release, release: Release): string | null {
  const tag = `v${recorded.version}`
  if (recorded.commit !== release.commit)
    return `channels.json records ${tag} on ${recorded.commit.slice(0, 7)}, not on ${release.commit.slice(0, 7)}`
  if (recorded.bundle !== release.bundle)
    return `the rebuild of ${tag} differs from the code channels.json records for it; a rerun builds with main's dependencies, so finish this release by hand or release a new version`
  const platforms: Platform[] = ["darwin-arm64", "darwin-x64", "linux-x64", "linux-arm64"]
  const differ = platforms.filter((platform) => recorded.assets[platform].sha256 !== release.assets[platform].sha256)
  if (differ.length > 0)
    return `channels.json records other hashes for ${differ.map(tarball).join(", ")} than the GitHub release ${tag} has; fix one of them by hand`
  return null
}

const Run = z.object({
  conclusion: z.string(),
  jobs: z.array(z.object({ conclusion: z.string(), steps: z.array(z.unknown()) })),
})

// Whether a run stopped only because GitHub found no machine for a job, from `gh run view <id> --json conclusion,jobs`.
// GitHub cancels such a job before its first step and calls the run failed; a run cancelled by hand is called cancelled.
export function gotNoMachine(text: string): boolean {
  const json = parseJson(text)
  const view = json.ok ? Run.safeParse(json.value) : null
  if (!view?.success || view.data.conclusion !== "failure") return false
  const { jobs } = view.data
  return (
    jobs.some((job) => job.conclusion === "cancelled" && job.steps.length === 0) &&
    jobs.every((job) => job.conclusion !== "failure")
  )
}

const State = z.object({
  attempt: z.number(),
  status: z.string(),
  conclusion: z.string(),
  jobs: z.array(z.object({ name: z.string(), status: z.string(), conclusion: z.string() })),
})

// How far a run is, from `gh run view <id> --json attempt,status,conclusion,jobs`; null when it does not say.
export function runState(
  text: string,
): { attempt: number; done: boolean; passed: boolean; jobs: { name: string; state: string }[] } | null {
  const json = parseJson(text)
  const view = json.ok ? State.safeParse(json.value) : null
  if (!view?.success) return null
  const { attempt, status, conclusion, jobs } = view.data
  return {
    attempt,
    done: status === "completed",
    passed: conclusion === "success",
    jobs: jobs.map((job) => ({ name: job.name, state: job.conclusion || job.status })),
  }
}

const Artifacts = z.object({ artifacts: z.array(z.object({ id: z.number(), name: z.string() })) })

// The newest artifact with the macOS binaries among a run's; null while there is none.
export function macArtifact(text: string): number | null {
  const json = parseJson(text)
  const list = json.ok ? Artifacts.safeParse(json.value) : null
  const ids = (list?.data?.artifacts ?? []).filter(({ name }) => name === "tarballs-mac").map(({ id }) => id)
  return ids.length > 0 ? Math.max(...ids) : null
}

export const ENVIRONMENT = "release"
const Pending = z.array(
  z.object({ environment: z.object({ id: z.number(), name: z.string() }), current_user_can_approve: z.boolean() }),
)

// The approval the publish job waits for, from a run's pending_deployments; null while it waits for none.
export function pendingApproval(text: string): { environment: number; mine: boolean } | null {
  const json = parseJson(text)
  const list = json.ok ? Pending.safeParse(json.value) : null
  const one = list?.data?.find(({ environment }) => environment.name === ENVIRONMENT)
  return one ? { environment: one.environment.id, mine: one.current_user_can_approve } : null
}

const Rules = z.object({
  protection_rules: z.array(z.looseObject({ type: z.string(), reviewers: z.array(z.unknown()).optional() })),
})

// Whether the environment the publish job runs in asks somebody first. Without that a release would go out with macOS
// binaries nobody started, so what cannot be read counts as a no.
export function asksFirst(text: string): boolean {
  const json = parseJson(text)
  const environment = json.ok ? Rules.safeParse(json.value) : null
  return (environment?.data?.protection_rules ?? []).some(
    ({ type, reviewers = [] }) => type === "required_reviewers" && reviewers.length > 0,
  )
}

// What `npm view <name>@<version> version` printed.
export const isPublished = (output: string, version: string) => output.trim() === version

// Looks again after each wait, at most `waits` times, and gives the names that are still not there.
export async function stillMissing(
  names: string[],
  isThere: (name: string) => boolean,
  waits: number,
  wait: () => Promise<void>,
): Promise<string[]> {
  let missing = names.filter((name) => !isThere(name))
  for (let left = waits; missing.length > 0 && left > 0; left--) {
    // oxlint-disable-next-line no-await-in-loop
    await wait()
    missing = missing.filter((name) => !isThere(name))
  }
  return missing
}
