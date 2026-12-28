// The part of a release that runs on the maintainer's Mac. GitHub often has no free Mac, so the tests on macOS and the
// first start of the macOS binaries happen here, on the very files that get published. The job that publishes waits for
// an approval, which this gives once they passed.
import { mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { DIST } from "./build.ts"
import { gotNoMachine, macArtifact, pendingApproval, runState, tarball } from "./resume.ts"

const REPO = resolve(import.meta.dir, "..")
export const GITHUB = "ardasarico/YellowCode"
const MAC = ["darwin-arm64", "darwin-x64"] as const
const LOOK_MS = 10_000
const MAX_TRIES = 10

type Ran = { ok: boolean; out: string }

async function ran(command: string[], cwd = REPO): Promise<Ran> {
  const child = Bun.spawn(command, { cwd, stdin: "ignore", stdout: "pipe", stderr: "pipe" })
  const [out, error, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ])
  return { ok: code === 0, out: code === 0 ? out : `${out}${error}` }
}
const gh = (...args: string[]) => ran(["gh", ...args])

// Why this computer cannot do its part; null when it can.
export function macProblem(): string | null {
  if (process.platform !== "darwin") return "the macOS binaries are started on this computer, so run it on a Mac"
  const intel = Bun.spawnSync(["arch", "-x86_64", "/usr/bin/true"], { stdout: "ignore", stderr: "ignore" })
  return intel.exitCode === 0
    ? null
    : "the Intel binary needs Rosetta to start here: softwareupdate --install-rosetta --agree-to-license"
}

// A Mac that falls asleep stops the tests in the middle, and the release with them.
export function stayAwake(): void {
  Bun.spawn(["caffeinate", "-i", "-w", String(process.pid)], { stdio: ["ignore", "ignore", "ignore"] }).unref()
}

// Runs the tests of the commit in a checkout of its own.
export async function testHere(commit: string): Promise<boolean> {
  const folder = join(DIST, ".tests")
  const log = join(DIST, "tests.log")
  console.log(`Running the tests of ${commit.slice(0, 7)} on this Mac`)
  mkdirSync(DIST, { recursive: true })
  rmSync(folder, { recursive: true, force: true })
  await ran(["git", "worktree", "prune"])
  const steps: [string[], string][] = [
    [["git", "worktree", "add", "--detach", folder, commit], REPO],
    [["bun", "install", "--frozen-lockfile"], folder],
    [["bun", "run", "test"], folder],
  ]
  let last: Ran = { ok: true, out: "" }
  for (const [command, cwd] of steps) {
    // oxlint-disable-next-line no-await-in-loop -- one after the other
    if (last.ok) last = await ran(command, cwd)
  }
  await ran(["git", "worktree", "remove", "--force", folder])
  if (last.ok) {
    console.log("The tests passed on this Mac")
    return true
  }
  writeFileSync(log, last.out)
  const failed = last.out.split("\n").filter((line) => line.startsWith("(fail)"))
  console.error([...failed, `The tests failed on this Mac; nothing was started. All of it is in ${log}`].join("\n"))
  return false
}

// Starts both macOS binaries of the run; null when they could not be downloaded.
async function startHere(id: string): Promise<boolean | null> {
  const folder = join(DIST, ".mac")
  rmSync(folder, { recursive: true, force: true })
  console.log("Downloading the macOS binaries")
  const files = join(folder, "files")
  const got = await gh("run", "download", id, "--repo", GITHUB, "--name", "tarballs-mac", "--dir", files)
  if (!got.ok) {
    console.error(got.out)
    return null
  }
  // They are in a folder named after the tag.
  const [tag = ""] = readdirSync(files)
  const started = await Promise.all(
    MAC.map(async (platform) => {
      const inner = join(folder, platform)
      mkdirSync(inner)
      const unpacked = await ran(["tar", "-xzf", join(files, tag, tarball(platform)), "-C", inner])
      const check = ["tools/build-check.ts", "--binary", join(inner, "yellowcode"), "--version", tag.slice(1)]
      const result = unpacked.ok ? await ran(["bun", ...check]) : unpacked
      console.log(`  ${platform} ${result.ok ? "starts on this Mac" : `failed on this Mac:\n${result.out}`}`)
      return result.ok
    }),
  )
  rmSync(folder, { recursive: true, force: true })
  return started.every(Boolean)
}

// Lets the publish job go on where it waits; a problem when this account may not.
async function approve(id: string): Promise<string | null> {
  const path = `repos/${GITHUB}/actions/runs/${id}/pending_deployments`
  const waiting = await gh("api", path)
  const pending = waiting.ok ? pendingApproval(waiting.out) : null
  if (pending === null) return null
  if (!pending.mine) return "the publish job waits for an approval that the account of gh may not give"
  const fields = ["-F", `environment_ids[]=${pending.environment}`, "-f", "state=approved"]
  const done = await gh("api", "-X", "POST", path, ...fields, "-f", "comment=The macOS binaries start on a Mac")
  if (done.ok) console.log("Approved: GitHub publishes now")
  return null
}

// Follows the run to its end, does this Mac's part of it on the way, and gives the exit code. A job GitHub found no
// machine for is started again.
export async function follow(id: string): Promise<number> {
  const url = `https://github.com/${GITHUB}/actions/runs/${id}`
  const goOn = `Go on with: bun run release --run ${id}`
  const told = new Map<string, string>()
  // The artifact whose binaries started here. A build that ran again makes another one.
  let checked: number | null = null
  let tries = 1
  // The attempt that ended and was started again. GitHub shows it for a moment longer.
  let over = 0
  const tell = (name: string, state: string) => {
    if (told.get(name) !== state) console.log(`  ${name}: ${state}`)
    told.set(name, state)
  }
  for (let looks = 0; ; looks++) {
    // oxlint-disable-next-line no-await-in-loop -- one look after the other
    if (looks > 0) await Bun.sleep(LOOK_MS)
    // oxlint-disable-next-line no-await-in-loop
    const view = await gh("run", "view", id, "--repo", GITHUB, "--json", "attempt,status,conclusion,jobs")
    const run = view.ok ? runState(view.out) : null
    // A look that fails, as without a network, is no end of the run.
    if (run === null) tell("gh", view.out.trim())
    if (run === null || run.attempt === over) continue
    for (const { name, state } of run.jobs) tell(name, state)
    if (run.done) {
      if (run.passed) return 0
      if (tries === MAX_TRIES || !gotNoMachine(view.out)) {
        console.error(`The release stopped: ${url}`)
        return 1
      }
      tries += 1
      console.log(`GitHub had no free machine for a job; starting it again (${tries} of ${MAX_TRIES})`)
      // oxlint-disable-next-line no-await-in-loop
      const again = await gh("run", "rerun", id, "--failed", "--repo", GITHUB)
      if (again.ok) over = run.attempt
      continue
    }
    // oxlint-disable-next-line no-await-in-loop
    const listed = await gh("api", `repos/${GITHUB}/actions/runs/${id}/artifacts`)
    const artifact = listed.ok ? macArtifact(listed.out) : null
    if (artifact === null) continue
    if (artifact !== checked) {
      // oxlint-disable-next-line no-await-in-loop
      const starts = await startHere(id)
      if (starts === null) {
        console.error(`The macOS binaries could not be downloaded. ${goOn}`)
        return 1
      }
      if (!starts) {
        // oxlint-disable-next-line no-await-in-loop
        const cancelled = await gh("run", "cancel", id, "--repo", GITHUB)
        console.error(`Nothing was published; ${cancelled.ok ? "the run is cancelled" : `cancel the run: ${url}`}`)
        return 1
      }
      checked = artifact
    }
    // oxlint-disable-next-line no-await-in-loop
    const problem = await approve(id)
    if (problem !== null) {
      console.error(`${problem}: ${url}`)
      return 1
    }
  }
}
