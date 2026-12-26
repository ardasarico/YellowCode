import { expect, spyOn, test } from "bun:test"
import { createHash } from "node:crypto"
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  renameSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs"
import { homedir, tmpdir } from "node:os"
import { join } from "node:path"
import { homePath } from "../paths.ts"
import { applyUpdate, installPackage, installScript, lock, packageHas, type ScriptPaths } from "./apply.ts"
import type { Release } from "./channels.ts"

function setup() {
  const root = mkdtempSync(join(tmpdir(), "yellowcode-update-"))
  const home = join(root, ".yellowcode")
  const binDir = join(root, "bin")
  for (const version of ["0.1.0", "0.2.0"]) {
    mkdirSync(join(home, "versions", version), { recursive: true })
    writeFileSync(join(home, "versions", version, "yellowcode"), version)
  }
  mkdirSync(binDir)
  symlinkSync(join(home, "versions", "0.2.0", "yellowcode"), join(binDir, "yellowcode"))
  const source = join(root, "source")
  mkdirSync(source)
  writeFileSync(join(source, "yellowcode"), "0.3.0")
  Bun.spawnSync(["tar", "-czf", join(root, "release.tar.gz"), "-C", source, "yellowcode"])
  const sha256 = createHash("sha256")
    .update(readFileSync(join(root, "release.tar.gz")))
    .digest("hex")
  const release = (url: string, sum = sha256): Release => {
    const asset = { url, sha256: sum }
    return {
      version: "0.3.0",
      commit: "b".repeat(40),
      bundle: "c".repeat(64),
      assets: { "darwin-arm64": asset, "darwin-x64": asset, "linux-x64": asset, "linux-arm64": asset },
    }
  }
  const paths: ScriptPaths = {
    home,
    binDir,
    running: join(home, "versions", "0.2.0", "yellowcode"),
    platform: "darwin-arm64",
    sessions: join(root, "sessions"),
  }
  return { root, home, binDir, paths, release, url: `file://${join(root, "release.tar.gz")}` }
}

test("a script install moves the launcher to the new version and keeps the running one", async () => {
  const { home, binDir, paths, release, url } = setup()
  await installScript(release(url), paths)
  expect(readlinkSync(join(binDir, "yellowcode"))).toBe(join(home, "versions", "0.3.0", "yellowcode"))
  expect(readFileSync(join(binDir, "yellowcode"), "utf8")).toBe("0.3.0")
  expect(readdirSync(join(home, "versions")).toSorted()).toEqual(["0.2.0", "0.3.0"])
})

test("a version already on disk is not replaced under the windows running it", async () => {
  const { home, binDir, paths, release, url } = setup()
  await installScript(release(url), paths)
  const binary = join(home, "versions", "0.3.0", "yellowcode")
  const before = statSync(binary).ino
  symlinkSync(join(home, "versions", "0.2.0", "yellowcode"), join(binDir, "old"))
  renameSync(join(binDir, "old"), join(binDir, "yellowcode"))
  await installScript(release(url), paths)
  expect(statSync(binary).ino).toBe(before)
  expect(readlinkSync(join(binDir, "yellowcode"))).toBe(binary)
})

test("the versions open windows run stay", async () => {
  const { home, paths, release, url } = setup()
  const versions = () => readdirSync(join(home, "versions")).toSorted()
  // Records of live pids, as windows leave them: one listens on its socket, one crashed and its pid was taken.
  const record = (pid: number, version: string) => {
    const dir = paths.sessions
    mkdirSync(dir, { recursive: true })
    const socket = join(dir, `${pid}.sock`)
    const state = { session: null, agent: "claude", title: "", cwd: "/w", project: "/w", model: "" }
    writeFileSync(
      join(dir, `${pid}.json`),
      JSON.stringify({ ...state, status: "idle", hidden: false, pid, socket, version }),
    )
    return socket
  }
  for (const version of ["0.0.8", "0.0.9"]) mkdirSync(join(home, "versions", version))
  const open = Bun.listen({ unix: record(process.pid, "0.0.9"), socket: { data() {} } })
  record(process.ppid, "0.0.8")
  await installScript(release(url), paths)
  expect(versions()).toEqual(["0.0.9", "0.2.0", "0.3.0"])
  open.stop(true)
})

test("the lock of an update that was quit is taken over, a running one's is not", async () => {
  const quit = Bun.spawn(["true"])
  await quit.exited
  const folder = homePath("update.lock")
  mkdirSync(folder, { recursive: true })
  writeFileSync(join(folder, "pid"), String(quit.pid))
  const unlock = lock()
  expect(unlock).not.toBeNull()
  expect(lock()).toBeNull()
  unlock?.()
})

test("a package manager runs in the home folder, not in the one YellowCode was opened in", async () => {
  // Stood in for by `true`, so no package manager runs. The version does not exist, in case one ever did.
  const real = Bun.spawn
  const standIn = real(["true"], { stdout: "pipe", stderr: "pipe" })
  const spawn = spyOn(Bun, "spawn").mockReturnValue(standIn)
  try {
    await installPackage("pnpm", "0.0.0-never")
    expect(spawn.mock.calls[0]?.[1]).toMatchObject({ cwd: homedir() })
  } finally {
    spawn.mockRestore()
  }
})

test("a failed pnpm update says why, though pnpm tells it in its normal output", async () => {
  const real = Bun.spawn
  const script = "echo ' ERR_PNPM_SOME_CODE  No room left'; echo; echo 'Run it again.'; exit 1"
  const spawn = spyOn(Bun, "spawn").mockReturnValue(real(["sh", "-c", script], { stdout: "pipe", stderr: "pipe" }))
  try {
    expect(await failure(installPackage("pnpm", "0.0.0-never"))).toContain("exited with 1: No room left")
  } finally {
    spawn.mockRestore()
  }
})

test("a run through npx installs nothing and says how to get the version", async () => {
  const { release, url } = setup()
  expect(await applyUpdate(release(url), "npx", "stable")).toEqual({
    version: "0.3.0",
    status: "available",
    command: "npx yellowcode@latest",
  })
})

const failure = (promise: Promise<unknown>) =>
  promise.then(
    () => null,
    (error: unknown) => String(error),
  )

test("a bad download leaves the installed version in place", async () => {
  const { root, home, binDir, paths, release, url } = setup()
  const before = readlinkSync(join(binDir, "yellowcode"))
  expect(await failure(installScript(release(url, "0".repeat(64)), paths))).toContain("does not match its checksum")
  expect(await failure(installScript(release(`file://${join(root, "missing.tar.gz")}`), paths))).not.toBeNull()
  expect(readlinkSync(join(binDir, "yellowcode"))).toBe(before)
  expect(readdirSync(join(home, "versions")).toSorted()).toEqual(["0.1.0", "0.2.0"])
})

test("a version the package manager already holds is found on disk", () => {
  const root = mkdtempSync(join(tmpdir(), "yellowcode-packages-"))
  const make = (folder: string, version?: string) => {
    mkdirSync(join(root, folder, "bin"), { recursive: true })
    if (version) writeFileSync(join(root, folder, "package.json"), JSON.stringify({ version }))
    return join(root, folder, "bin", "yellowcode")
  }
  const npm = make("node_modules/@yellowcode/darwin-arm64", "0.3.0")
  expect(packageHas("0.3.0", npm, "0.2.0")).toBe(true)
  expect(packageHas("0.4.0", npm, "0.2.0")).toBe(false)
  const brew = make("Cellar/yellowcode/0.2.0")
  expect(packageHas("0.3.0", brew, "0.2.0")).toBe(false)
  make("Cellar/yellowcode/0.3.0")
  expect(packageHas("0.3.0", brew, "0.2.0")).toBe(true)
  const pnpm = make(".pnpm/@yellowcode+darwin-arm64@0.2.0/node_modules/@yellowcode/darwin-arm64")
  expect(packageHas("0.3.0", pnpm, "0.2.0")).toBe(false)
  make(".pnpm/@yellowcode+darwin-arm64@0.3.0/node_modules/@yellowcode/darwin-arm64")
  expect(packageHas("0.3.0", pnpm, "0.2.0")).toBe(true)
})
