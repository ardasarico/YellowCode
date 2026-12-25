import { afterAll, expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { homedir, tmpdir } from "node:os"
import { join } from "node:path"
import { branchOf, findSession, listSessions, readSession, removeSession, sessionsDir } from "./sessions.ts"

const agent = mkdtempSync(join(tmpdir(), "yc-pi-sessions-"))
afterAll(() => rmSync(agent, { recursive: true, force: true }))
const env = { PI_CODING_AGENT_DIR: agent }
const CWD = "/private/tmp/x/project"

const user = (id: string, parentId: string | null, text: string) =>
  JSON.stringify({ type: "message", id, parentId, message: { role: "user", content: [{ type: "text", text }] } })

test("a session file is found in pi's folder for the project and read along its branch", async () => {
  const { dir, shared } = sessionsDir(CWD, env)
  expect(dir).toBe(join(agent, "sessions", "--private-tmp-x-project--"))
  expect(shared).toBe(false)
  mkdirSync(dir, { recursive: true })
  const path = join(dir, "2026-11-02T01-18-12-254Z_s1.jsonl")
  const header = JSON.stringify({ type: "session", id: "s1", cwd: CWD })
  writeFileSync(
    path,
    [header, user("a1", null, "ONE"), user("b1", "a1", "TWO"), "not json", user("c1", "a1", "THREE")].join("\n"),
  )

  const file = readSession(path)
  expect(file).toMatchObject({ id: "s1", cwd: CWD })
  expect(branchOf(file?.entries ?? []).map((entry) => entry.id)).toEqual(["a1", "c1"])
  expect(findSession("s1", env)).toBe(path)
  expect((await listSessions(CWD, env)).map((entry) => [entry.ref.id, entry.firstPrompt])).toEqual([["s1", "ONE"]])
})

test("a shared folder written with ~ lists only the project's sessions", async () => {
  const shared = { ...env, PI_CODING_AGENT_SESSION_DIR: sessionsDir(CWD, env).dir }
  expect(sessionsDir(CWD, { PI_CODING_AGENT_SESSION_DIR: "~/pi-sessions" }).dir).toBe(join(homedir(), "pi-sessions"))
  expect(await listSessions(CWD, shared)).toHaveLength(1)
  expect(await listSessions("/elsewhere", shared)).toEqual([])
})

test("a delete takes the session's file only, also when the trash command does nothing", async () => {
  const { dir } = sessionsDir("/private/tmp/y", env)
  mkdirSync(dir, { recursive: true })
  const paths = ["d1", "d2"].map((id) => join(dir, `2026-11-02T01-18-12-254Z_${id}.jsonl`))
  for (const path of paths) writeFileSync(path, "{}")
  await removeSession(paths[0] ?? "", "/usr/bin/false")
  expect(paths.map((path) => existsSync(path))).toEqual([false, true])
})

test("with one id in two projects, the listed project's file is the one opened and deleted", async () => {
  const dirs = ["/private/tmp/dup/old", "/private/tmp/dup/new"].map((cwd) => {
    const { dir } = sessionsDir(cwd, env)
    mkdirSync(dir, { recursive: true })
    const path = join(dir, "2026-11-02T01-18-12-254Z_twice.jsonl")
    writeFileSync(path, [JSON.stringify({ type: "session", id: "twice", cwd }), user("a1", null, cwd)].join("\n"))
    return { cwd, path }
  })
  const opened = async (cwd: string) => {
    await listSessions(cwd, env)
    return findSession("twice", env)
  }
  expect(await opened("/private/tmp/dup/old")).toBe(dirs[0]?.path ?? "")
  expect(await opened("/private/tmp/dup/new")).toBe(dirs[1]?.path ?? "")
  // The listed file gone, the other project's one is not taken for it.
  rmSync(dirs[1]?.path ?? "")
  expect(findSession("twice", env)).toBeNull()
})
