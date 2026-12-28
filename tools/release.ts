// Makes a release: bun run release beta|stable [--version <version>] [--from <branch>] [--dry-run]
// Releases run on GitHub (.github/workflows/release.yml) but for what needs a Mac, which this command does itself: it
// runs the tests, starts the workflow, starts the macOS binaries that come out of it, and only then approves that they
// are published (follow.ts). --run <id> goes on with a workflow that is started. --dry-run builds and lists everything
// without publishing.
// beta: commits the new version on top of main, builds it, pushes it with its tag, publishes a GitHub prerelease and
// points the beta channel at it. stable: rebuilds the last beta's commit under the stable version,
// checks that it holds the same code, and publishes it with its "## <version>" section of CHANGELOG.md as the notes.
// --from <branch> releases a stable hotfix from that branch.
// The workflow runs this twice: --build-only builds and packs into dist/ and publishes nothing, then each binary is
// started on its own platform, and --built publishes those same files.
// The order is tag, GitHub release, npm, Homebrew, and channels.json last: the updaters read it, so it names a version
// only once everything they download is there.
// A release that stopped after its tag was pushed is finished by running the same command with the same --version:
// each step that is already done is skipped, and the tag is never moved.
import { createHash } from "node:crypto"
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { join, relative, resolve } from "node:path"
import { parseArgs } from "node:util"
import { z } from "zod"
import packageJson from "../package.json"
import { parseJson } from "../src/json.ts"
import { CHANNELS_FORMAT, type Channels, parseChannels, type Platform, type Release } from "../src/update/channels.ts"
import { build, bundleHash, DIST, PLATFORMS } from "./build.ts"
import { follow, GITHUB, macProblem, stayAwake, testHere } from "./follow.ts"
import { thirdPartyLicenses } from "./licenses.ts"
import { formula, writeNpmPackages } from "./packages.ts"
import {
  asksFirst,
  assetPlan,
  betaTagProblem,
  ENVIRONMENT,
  isPublished,
  recordedProblem,
  stillMissing,
  SUMS,
  tagProblem,
  tarball,
  unfinishedBeta,
  uploadedFiles,
} from "./resume.ts"

const REPO = resolve(import.meta.dir, "..")
const TAP = "ardasarico/homebrew-tap"
const CHANNELS_FILE = "release/channels.json"
const LICENSES = "THIRD_PARTY_LICENSES.txt"
// What --build-only hands to --built, beside the tarballs and npm packages.
const BUILT = join(DIST, "built")

function git(...args: string[]): string {
  return run(["git", ...args], REPO)
}

function run(command: string[], cwd: string): string {
  const result = Bun.spawnSync(command, {
    cwd,
    stdout: "pipe",
    stderr: "pipe",
    env: { ...process.env, COPYFILE_DISABLE: "1" },
  })
  if (result.exitCode !== 0) throw new Error(`${command.join(" ")} failed:\n${result.stderr.toString()}`)
  return result.stdout.toString().trim()
}

function fail(message: string): never {
  console.error(`release: ${message}`)
  process.exit(1)
}

// A command whose failure is an answer, like asking for a release that may not exist.
function attempt(command: string[]): { ok: boolean; out: string; error: string } {
  const result = Bun.spawnSync(command, { cwd: REPO, stdout: "pipe", stderr: "pipe" })
  return { ok: result.exitCode === 0, out: result.stdout.toString().trim(), error: result.stderr.toString() }
}

// The commit origin's tag is on, or null when origin has no such tag.
function taggedCommit(tag: string): string | null {
  const lines = git("ls-remote", "origin", `refs/tags/${tag}`, `refs/tags/${tag}^{}`).split("\n").filter(Boolean)
  const line = lines.find((entry) => entry.endsWith("^{}")) ?? lines[0]
  return line?.split("\t")[0] ?? null
}

// The sha256 of each file the GitHub release has, or null when there is no such release.
function releasedFiles(tag: string): Record<string, string> | null {
  const view = attempt(["gh", "release", "view", tag, "--repo", GITHUB, "--json", "isDraft,assets"])
  if (!view.ok) return view.error.includes("release not found") ? null : fail(`gh release view failed:\n${view.error}`)
  const result = uploadedFiles(tag, view.out)
  return "problem" in result ? fail(result.problem) : result.files
}

function onNpm(name: string, version: string): boolean {
  const view = attempt(["npm", "view", `${name}@${version}`, "version"])
  if (!view.ok && !view.error.includes("E404")) fail(`npm view ${name}@${version} failed:\n${view.error}`)
  return view.ok && isPublished(view.out, version)
}

const NPM_WAIT_MS = 10_000
const NPM_WAITS = 120

// npm says a package is published minutes before anyone can install it. A look that fails counts as not there yet.
async function waitForNpm(names: string[], version: string): Promise<void> {
  console.log(`Waiting until npm shows ${names.join(", ")}`)
  const shown = (name: string) => {
    const view = attempt(["npm", "view", `${name}@${version}`, "version"])
    return view.ok && isPublished(view.out, version)
  }
  const missing = await stillMissing(names, shown, NPM_WAITS, () => Bun.sleep(NPM_WAIT_MS))
  if (missing.length > 0)
    fail(
      `npm still does not show ${missing.join(", ")}; once it does, run the release again with --version ${version} to finish it`,
    )
}

// The formula the tap has now, or null when it has none.
function tapFormula(): string | null {
  const file = attempt([
    "gh",
    "api",
    `repos/${TAP}/contents/Formula/yellowcode.rb`,
    "-H",
    "Accept: application/vnd.github.raw",
  ])
  if (!file.ok && !file.error.includes("404")) fail(`reading the formula of ${TAP} failed:\n${file.error}`)
  return file.ok ? file.out : null
}

const base = (version: string) => version.replace(/-beta\.\d+$/, "")
const betaNumber = (version: string) => Number(/-beta\.(\d+)$/.exec(version)?.[1] ?? 0)
const newer = (a: string, b: string) => Bun.semver.order(a, b) === 1

function bump(version: string, part: "minor" | "patch"): string {
  const [major = 0, minor = 0, patch = 0] = base(version).split(".").map(Number)
  return part === "minor" ? `${major}.${minor + 1}.0` : `${major}.${minor}.${patch + 1}`
}

// A feature since the last stable makes the next version a minor one, only fixes a patch.
function nextBeta(current: string, stable: Release | null): string {
  if (!stable)
    return current.includes("-beta.") ? `${base(current)}-beta.${betaNumber(current) + 1}` : `${current}-beta.1`
  const subjects = git("log", "--format=%s", `${stable.commit}..HEAD`).split("\n")
  const target = bump(stable.version, subjects.some((subject) => /^feat[(!:]/.test(subject)) ? "minor" : "patch")
  if (current.includes("-beta.") && !newer(target, base(current)))
    return `${base(current)}-beta.${betaNumber(current) + 1}`
  return `${target}-beta.1`
}

// The section of CHANGELOG.md under "## <version>", up to the next version.
function changelogSection(version: string): string {
  const file = join(REPO, "CHANGELOG.md")
  if (!existsSync(file)) return ""
  const lines = readFileSync(file, "utf8").split("\n")
  const start = lines.indexOf(`## ${version}`)
  if (start === -1) return ""
  const end = lines.findIndex((line, index) => index > start && line.startsWith("## "))
  return lines
    .slice(start + 1, end === -1 ? undefined : end)
    .join("\n")
    .trim()
}

function ask(question: string, fallback: string): string {
  return prompt(`${question} [${fallback}]`)?.trim() || fallback
}

function readChannels(): Channels {
  const result = parseChannels(readFileSync(join(REPO, CHANNELS_FILE), "utf8"))
  if (!result.ok) fail(result.problem)
  // The app reads around a broken entry; writing the file back would lose it.
  if (result.problems[0]) fail(result.problems[0])
  return result.channels
}

// A dry run builds committed code too, so it allows local changes.
function checkRepo(branch: string, dryRun: boolean): void {
  if (git("branch", "--show-current") !== "main") fail("run it on main")
  if (!dryRun && git("status", "--porcelain")) fail("the working tree has changes; commit or stash them first")
  git("fetch", "origin", "--tags")
  if (git("rev-list", "--count", "HEAD..origin/main") !== "0") fail("main is behind origin/main; pull first")
  if (branch !== "main" && !git("branch", "-r", "--list", `origin/${branch}`)) fail(`origin has no branch ${branch}`)
}

// A detached checkout of a commit inside dist/, so main's files stay as they are until the release is confirmed.
function checkout(commit: string): string {
  const folder = join(DIST, ".release")
  rmSync(folder, { recursive: true, force: true })
  run(["git", "worktree", "prune"], REPO)
  git("worktree", "add", "--detach", folder, commit)
  return folder
}

const releaseFolder = (version: string) => join(DIST, "release", `v${version}`)

// No owner names or macOS attributes in the archive: it is public, and Linux tar warns about the attributes.
const TAR_PLAIN =
  process.platform === "darwin"
    ? ["--no-xattrs", "--no-mac-metadata", "--uid", "0", "--gid", "0", "--uname", "", "--gname", ""]
    : ["--owner=0", "--group=0", "--numeric-owner"]

async function pack(version: string, channel: string, source: string): Promise<Release["assets"]> {
  const folder = releaseFolder(version)
  rmSync(folder, { recursive: true, force: true })
  mkdirSync(folder, { recursive: true })
  await Promise.all(PLATFORMS.map((platform) => build(platform, { version, channel, source })))
  const asset = (platform: Platform) => {
    const inner = join(folder, platform)
    mkdirSync(inner)
    cpSync(join(DIST, `yellowcode-${platform}`), join(inner, "yellowcode"))
    cpSync(join(REPO, "LICENSE"), join(inner, "LICENSE"))
    writeFileSync(join(inner, LICENSES), thirdPartyLicenses(join(DIST, ".stage", platform)))
    const name = tarball(platform)
    run(["tar", ...TAR_PLAIN, "-czf", join(folder, name), "-C", inner, "yellowcode", "LICENSE", LICENSES], REPO)
    rmSync(inner, { recursive: true })
    const sha256 = createHash("sha256")
      .update(readFileSync(join(folder, name)))
      .digest("hex")
    return { url: `https://github.com/${GITHUB}/releases/download/v${version}/${name}`, sha256 }
  }
  const assets: Release["assets"] = {
    "darwin-arm64": asset("darwin-arm64"),
    "darwin-x64": asset("darwin-x64"),
    "linux-x64": asset("linux-x64"),
    "linux-arm64": asset("linux-arm64"),
  }
  return assets
}

const Asset = z.object({ url: z.string(), sha256: z.string() })
const Built = z.object({
  channel: z.string(),
  version: z.string(),
  commit: z.string(),
  bundle: z.string(),
  assets: z.object({ "darwin-arm64": Asset, "darwin-x64": Asset, "linux-x64": Asset, "linux-arm64": Asset }),
  npm: z.array(z.object({ name: z.string(), folder: z.string() })),
})

function readBuilt(): z.output<typeof Built> {
  const file = join(BUILT, "release.json")
  if (!existsSync(file)) fail("--built needs the dist/ that --build-only wrote")
  const json = parseJson(readFileSync(file, "utf8"))
  return Built.parse(json.ok ? json.value : null)
}

// The version a release gets when none is given, so the workflow's run shows it in its name.
function suggested(channels: Channels): string {
  const current = packageJson.version
  if (channel === "beta")
    return unfinishedBeta(current, channels.beta) && taggedCommit(`v${current}`)
      ? current
      : nextBeta(current, channels.stable)
  if (values.from) return channels.stable ? bump(channels.stable.version, "patch") : ""
  return channels.beta ? base(channels.beta.version) : ""
}

// A plain stable release always takes the beta's version; only a hotfix (--from) chooses one. The version stable is
// at already is a rerun of that release.
function checkStableVersion(channels: Channels): void {
  if (channel !== "stable" || values.from || !values.version || !channels.beta) return
  if (values.version === channels.stable?.version) return
  const expected = base(channels.beta.version)
  if (values.version !== expected)
    fail(`a stable release takes the beta's version, ${expected}; --version ${values.version} needs --from <branch>`)
}

// The approval is what keeps a release back until its macOS binaries started on a Mac.
function checkApproval(): void {
  const environment = attempt(["gh", "api", `repos/${GITHUB}/environments/${ENVIRONMENT}`])
  if (!environment.ok || !asksFirst(environment.out))
    fail(
      `the ${ENVIRONMENT} environment on GitHub has no required reviewer, so nothing would wait for the macOS binaries; add one in the repo's settings`,
    )
}

// The release itself runs on GitHub from origin's code, so local commits must be pushed first.
async function startWorkflow(): Promise<never> {
  if (git("branch", "--show-current") !== "main") fail("run it on main")
  git("fetch", "origin")
  if (git("rev-list", "--count", "origin/main..main") !== "0") fail("main has commits origin does not; push them first")
  const channels = readChannels()
  checkStableVersion(channels)
  checkApproval()
  const commit = values.from
    ? `origin/${values.from}`
    : ((channel === "stable" ? channels.beta?.commit : null) ?? "origin/main")
  // GitHub lets a workflow tag only commits whose workflow files are those of main.
  const changed = git("diff", "--name-only", commit, "origin/main", "--", ".github/workflows")
  if (changed && !taggedCommit(`v${values.version ?? suggested(channels)}`))
    fail(
      `GitHub would refuse the tag, as main has other workflow files than this release:\n${changed}\n${values.from ? `Bring them to ${values.from}` : "Release a new beta"} first`,
    )
  if (!(await testHere(git("rev-parse", commit)))) process.exit(1)
  const inputs = [`channel=${channel}`, `version=${values.version ?? suggested(channels)}`, `from=${values.from ?? ""}`]
  const since = Date.now() - 60_000
  run(
    ["gh", "workflow", "run", "release.yml", "--repo", GITHUB, "--ref", "main", ...inputs.flatMap((i) => ["-f", i])],
    REPO,
  )
  let id = ""
  for (let tries = 0; !id && tries < 30; tries++) {
    // oxlint-disable-next-line no-await-in-loop
    await Bun.sleep(3000)
    const runs = run(
      [
        "gh",
        "run",
        "list",
        "--repo",
        GITHUB,
        "--workflow",
        "release.yml",
        "--event",
        "workflow_dispatch",
        "--json",
        "databaseId,createdAt",
      ],
      REPO,
    )
    const started = parseRuns(runs).find((entry) => Date.parse(entry.createdAt) >= since)
    id = started ? String(started.databaseId) : ""
  }
  if (!id) fail(`the release workflow did not start; see https://github.com/${GITHUB}/actions`)
  console.log(`Release ${channel}: https://github.com/${GITHUB}/actions/runs/${id}`)
  process.exit(await follow(id))
}

function parseRuns(text: string): { databaseId: number; createdAt: string }[] {
  const parsed: unknown = JSON.parse(text)
  if (!Array.isArray(parsed)) return []
  return parsed.flatMap((entry: unknown) =>
    typeof entry === "object" &&
    entry !== null &&
    "databaseId" in entry &&
    typeof entry.databaseId === "number" &&
    "createdAt" in entry &&
    typeof entry.createdAt === "string"
      ? [{ databaseId: entry.databaseId, createdAt: entry.createdAt }]
      : [],
  )
}

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    "dry-run": { type: "boolean", default: false },
    "build-only": { type: "boolean", default: false },
    built: { type: "boolean", default: false },
    from: { type: "string" },
    run: { type: "string" },
    version: { type: "string" },
  },
})
const onGitHub = process.env["GITHUB_ACTIONS"] === "true"
if (!onGitHub && !values["dry-run"] && !values["build-only"]) {
  const problem = macProblem()
  if (problem !== null) fail(problem)
  stayAwake()
}
if (values.run) process.exit(await follow(values.run))
const channel = positionals[0]
if (channel !== "beta" && channel !== "stable")
  fail("usage: bun run release beta|stable [--version <version>] [--from <branch>] [--dry-run]")
if (values.from && channel !== "stable") fail("--from is for a stable hotfix")
const dryRun = values["dry-run"]
const buildOnly = values["build-only"]
const branch = values.from ?? "main"
const chosen = (question: string, fallback: string) => values.version || (onGitHub ? fallback : ask(question, fallback))

if (!dryRun && !buildOnly && !onGitHub) await startWorkflow()
if (onGitHub && values.built) checkApproval()

checkRepo(branch, dryRun)
const channels = readChannels()
checkStableVersion(channels)
const saved = values.built ? readBuilt() : null
const steps: string[] = []
let version: string
if (channel === "beta") {
  version = saved?.version ?? chosen("Beta version", suggested(channels))
  if (!/^\d+\.\d+\.\d+-beta\.\d+$/.test(version)) fail(`${version} is not like 1.2.3-beta.4`)
} else if (values.from) {
  if (!channels.stable) fail("there is no stable release to fix")
  version = saved?.version ?? chosen("Hotfix version", suggested(channels))
} else if (values.version && values.version === channels.stable?.version) {
  version = values.version
} else {
  if (!channels.beta) fail("there is no beta to make stable")
  version = base(channels.beta.version)
}
// Versions up to 0.8 drop the whole of channels.json over a name in another form.
if (channel === "stable" && !/^\d+\.\d+\.\d+$/.test(version)) fail(`${version} is not like 1.2.3`)
if (saved && (saved.channel !== channel || saved.version !== version || (values.version || version) !== version))
  fail(`dist/ holds a ${saved.channel} build of ${saved.version}, not ${channel} ${values.version ?? version}`)
const tag = `v${version}`

// A rerun of a release that stopped halfway: origin has its tag already, and the channel may point at it too.
const pointed = channels[channel]
const recorded = pointed?.version === version ? pointed : null
const tagged = taggedCommit(tag)
if (pointed && !recorded && !newer(version, pointed.version)) fail(`${version} is not newer than ${pointed.version}`)
if (recorded && !tagged) fail(`${CHANNELS_FILE} points ${channel} at ${tag}, but origin has no such tag`)

if (channel === "beta" && !tagged && taggedCommit(`v${base(version)}`))
  fail(`v${base(version)} is tagged already; finish that stable release first, or pick a higher version`)

// A rerun takes the commit its tag is on: channels.json names it only once everything else is published. Only a new
// beta has no commit yet: the release makes it, or the build before it did.
if (saved) git("fetch", "-q", join(BUILT, "commit.bundle"), "HEAD")
const known =
  recorded?.commit ??
  tagged ??
  (channel === "beta"
    ? (saved?.commit ?? null)
    : values.from
      ? git("rev-parse", `origin/${branch}`)
      : (channels.beta?.commit ?? fail("there is no beta to make stable")))
if (saved && known !== saved.commit)
  fail(`dist/ was built from ${saved.commit.slice(0, 7)}, not from this release's commit; run the release again`)
if (saved && channel === "beta" && !tagged && git("rev-parse", `${saved.commit}^`) !== git("rev-parse", "HEAD"))
  fail("main moved since the build; run the release again")
let commit: string
let source: string
if (known) {
  const isOn = (ref: string) => attempt(["git", "merge-base", "--is-ancestor", known, ref]).ok
  let problem = tagProblem(tag, tagged, known)
  if (!problem && tagged && !recorded)
    problem =
      channel === "beta"
        ? betaTagProblem(tag, git("log", "-1", "--format=%s", known), isOn("origin/main"))
        : isOn(`origin/${branch}`)
          ? null
          : `${tag} is on a commit that is not on origin/${branch}; release a new version`
  if (problem) fail(problem)
  commit = known
  source = checkout(commit)
} else {
  source = checkout("HEAD")
  const manifest = join(source, "package.json")
  const bumped = readFileSync(manifest, "utf8").replace(
    `"version": "${packageJson.version}"`,
    `"version": "${version}"`,
  )
  writeFileSync(manifest, bumped)
  run(["git", "commit", "-q", "-m", `release: v${version}`, "package.json"], source)
  commit = run(["git", "rev-parse", "HEAD"], source)
}
if (channel === "beta" && !tagged) steps.push(`fast-forward main to ${commit.slice(0, 7)} (release: v${version})`)

const previous = [channels.beta, channels.stable]
  .filter((release) => release !== null)
  .filter((release) => release.version !== version)
  .toSorted((a, b) => Bun.semver.order(b.version, a.version))[0]
const notes =
  channel === "stable"
    ? changelogSection(version)
    : previous
      ? `Pre-release. Changes since v${previous.version}: https://github.com/${GITHUB}/compare/v${previous.version}...v${version}`
      : "Pre-release."
if (!notes) fail(`CHANGELOG.md has no "## ${version}" section; write the notes first`)

const uploaded = releasedFiles(tag)
const bundle = saved?.bundle ?? (await bundleHash(source))
// A GitHub release of the tag means an earlier run passed this check, even if a newer beta is out by now.
if (!recorded && !uploaded && channel === "stable" && !values.from && bundle !== channels.beta?.bundle)
  fail(`the rebuild of ${commit.slice(0, 7)} differs from the beta's code; nothing was published`)
const folder = releaseFolder(version)
const built = saved?.assets ?? (await pack(version, channel, source))
const npmPackages =
  saved?.npm.map(({ name, folder: path }) => ({ name, folder: join(REPO, path) })) ?? writeNpmPackages(version, source)
if (buildOnly) {
  rmSync(BUILT, { recursive: true, force: true })
  mkdirSync(BUILT, { recursive: true })
  // The commit of a new beta is nowhere else yet.
  run(["git", "bundle", "create", join(BUILT, "commit.bundle"), "HEAD~1..HEAD"], source)
  const npm = npmPackages.map((entry) => ({ name: entry.name, folder: relative(REPO, entry.folder) }))
  const state = { channel, version, commit, bundle, assets: built, npm }
  writeFileSync(join(BUILT, "release.json"), `${JSON.stringify(state, null, 2)}\n`)
}
git("worktree", "remove", "--force", source)
if (buildOnly) {
  console.log(`Built ${tag} from ${commit.slice(0, 7)}; nothing was pushed or published.`)
  process.exit(0)
}
const plan = assetPlan(tag, built, uploaded ?? {})
if ("problem" in plan) fail(plan.problem)
const release: Release = { version, commit, bundle, assets: plan.assets }
const mismatch = recorded ? recordedProblem(recorded, release) : null
if (mismatch) fail(mismatch)
const sums = PLATFORMS.map((platform) => `${release.assets[platform].sha256}  ${tarball(platform)}`)
writeFileSync(join(folder, SUMS), `${sums.join("\n")}\n`)
const files = [...PLATFORMS.map(tarball), SUMS].map((name) => join(folder, name))
const missing = plan.upload.map((name) => join(folder, name))
const formulaFile = join(DIST, "brew", "yellowcode.rb")
mkdirSync(join(DIST, "brew"), { recursive: true })
writeFileSync(formulaFile, formula(release))
// npm and the tap are public, so they wait for the repo to be public too; a private release only reaches people with
// access to the repo.
const isPublic = run(["gh", "repo", "view", GITHUB, "--json", "visibility", "-q", ".visibility"], REPO) === "PUBLIC"
// Homebrew waits until the tap repo exists; until then stable releases leave it out.
const hasTap = Bun.spawnSync(["gh", "repo", "view", TAP], { stdout: "ignore", stderr: "ignore" }).exitCode === 0
const npmTag = channel === "beta" ? "beta" : "latest"
const unpublished = isPublic ? npmPackages.filter(({ name }) => !onNpm(name, version)) : []
const toTap = channel === "stable" && hasTap && isPublic && tapFormula() !== formula(release).trim()

const done = (step: string, isDone: boolean) => (isDone ? `${step}: already done` : step)
const githubStep = `publish the GitHub ${channel === "beta" ? "prerelease" : "release"} ${tag} with ${files.length} files`
const npmStep = `publish ${npmPackages.length} npm packages under the ${npmTag} tag and wait until npm shows them`
steps.push(
  done(`tag ${tag} on ${commit.slice(0, 7)}`, tagged !== null),
  done(channel === "beta" ? "push main and the tag to origin" : "push the tag to origin", tagged !== null),
  uploaded && missing.length > 0
    ? `${githubStep}: only ${plan.upload.join(", ")} are missing`
    : done(githubStep, uploaded !== null),
  !isPublic
    ? `skip npm: the repo is private (packages are in dist/npm)`
    : unpublished.length > 0 && unpublished.length < npmPackages.length
      ? `${npmStep}: only ${unpublished.map(({ name }) => name).join(", ")} are missing`
      : done(npmStep, unpublished.length === 0),
  ...(channel === "stable"
    ? [
        !hasTap
          ? `skip Homebrew: ${TAP} does not exist`
          : isPublic
            ? done(`update Formula/yellowcode.rb in ${TAP} and push it`, !toTap)
            : "skip Homebrew: the repo is private",
      ]
    : []),
  done(`point ${channel} at ${tag} in ${CHANNELS_FILE}, commit and push it`, recorded !== null),
)
const unpushed = git("log", "--oneline", `origin/main..${channel === "beta" ? commit : "HEAD"}`)
console.log(`\n${channel} ${tag} from ${commit.slice(0, 7)}${tagged ? ", a rerun: finished steps are skipped" : ""}`)
for (const file of files) console.log(`  ${file.slice(REPO.length + 1)}`)
for (const platform of PLATFORMS) console.log(`  ${release.assets[platform].sha256}  ${platform}`)
if (unpushed) console.log(`\nThese commits on main reach origin too:\n${unpushed}`)
console.log(`\nSteps:\n${steps.map((step, index) => `  ${index + 1}. ${step}`).join("\n")}\n`)

if (dryRun) {
  console.log("Dry run: nothing was pushed or published.")
  process.exit(0)
}

if (!tagged) {
  if (channel === "beta") git("merge", "--ff-only", "-q", commit)
  git("tag", tag, commit)
  git("push", "--atomic", "origin", ...(channel === "beta" ? ["main"] : []), tag)
}
if (!uploaded) {
  const kind = channel === "beta" ? "--prerelease" : "--latest"
  run(["gh", "release", "create", tag, ...files, "--repo", GITHUB, "--title", tag, "--notes", notes, kind], REPO)
} else if (missing.length > 0) {
  run(["gh", "release", "upload", tag, ...missing, "--repo", GITHUB], REPO)
}
// The platform packages go first and the main package waits for them, so it never points at a version that is not there
// yet.
// npm signs in through the workflow's identity (trusted publishing) and adds provenance.
const npmNames = npmPackages.map(({ name }) => name)
for (const { name, folder: cwd } of unpublished) {
  // oxlint-disable-next-line no-await-in-loop
  if (name === "yellowcode") await waitForNpm(npmNames.slice(0, npmNames.indexOf(name)), version)
  const publish = Bun.spawnSync(["npm", "publish", "--access", "public", "--tag", npmTag], {
    cwd,
    stdio: ["inherit", "inherit", "inherit"],
  })
  // The registry can take a moment to show what an earlier run published, so a refusal is checked again.
  if (publish.exitCode !== 0 && !onNpm(name, version))
    fail(`npm publish of ${name} failed; run the release again with --version ${version} to publish the rest`)
}
if (unpublished.length > 0) await waitForNpm(npmNames, version)
if (toTap) {
  const tap = join(DIST, ".tap")
  rmSync(tap, { recursive: true, force: true })
  run(["gh", "repo", "clone", TAP, tap, "--", "--depth", "1", "-q"], REPO)
  mkdirSync(join(tap, "Formula"), { recursive: true })
  cpSync(formulaFile, join(tap, "Formula", "yellowcode.rb"))
  run(["git", "add", "Formula/yellowcode.rb"], tap)
  run(["git", "commit", "-q", "-m", `yellowcode ${version}`], tap)
  run(["git", "push", "-q", "origin", "HEAD"], tap)
}
if (!recorded) {
  // main may have moved while the packages were uploading.
  git("pull", "--ff-only", "-q", "origin", "main")
  const next = { format: CHANNELS_FORMAT, ...readChannels(), [channel]: release }
  writeFileSync(join(REPO, CHANNELS_FILE), `${JSON.stringify(next, null, 2)}\n`)
  git("commit", "-q", "-m", `release: point ${channel} at ${tag}`, CHANNELS_FILE)
  git("push", "origin", "main")
}
console.log(`Published ${tag}.`)
