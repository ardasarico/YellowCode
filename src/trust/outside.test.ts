import { expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from "node:fs"
import { homedir, tmpdir } from "node:os"
import { join } from "node:path"
import { programServers } from "../agents/claude/own-mcp.ts"
import { ownServers, threadMcp } from "../agents/codex/mcp-config.ts"
import { withServersOff } from "../agents/opencode/private-service.ts"
import { piMcp } from "../agents/pi/mcp.ts"
import { parseJson } from "../json.ts"
import { handover } from "../mcp/handover.ts"
import { loadShared } from "../mcp/trust.ts"
import { claudeArgs } from "../agents/claude/connection/args.ts"
import { placeOf, safePath } from "./outside.ts"

function valueOf(text: string): unknown {
  const json = parseJson(text)
  return json.ok ? json.value : null
}

function setup() {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "outside-")))
  const project = join(home, "code/app")
  const cwd = join(project, "src")
  mkdirSync(join(project, ".git"), { recursive: true })
  mkdirSync(cwd)
  return { home, project, cwd }
}

test("a program found by name runs in the home folder, and one of the project's own does not run", () => {
  const { home, project, cwd } = setup()
  symlinkSync(project, join(home, "link"))
  const place = (command: string, own?: string, at = cwd) =>
    placeOf({ command, ...(own !== undefined && { cwd: own }) }, at, home)
  expect(place("npx")).toBe(home)
  expect(place("/usr/bin/node", "/opt")).toBe("/opt")
  for (const command of ["./server", "bin/server", join(project, "server"), join(home, "link/server")])
    expect(place(command)).toBeNull()
  for (const own of [".", "tools", project, join(home, "link")]) expect(place("npx", own)).toBeNull()
  // The home folder is the project there, but its programs are the user's.
  expect(place("npx", undefined, home)).toBe("/")
  expect(place(join(home, ".bun/bin/bunx"), undefined, home)).toBe("/")
  expect(place("npx", "tools", home)).toBeNull()
})

test("PATH loses what is relative or in the project", () => {
  const { home, project, cwd } = setup()
  const path = `./node_modules/.bin:${project}/node_modules/.bin::.:/usr/bin:${home}/.bun/bin`
  expect(safePath(path, cwd, home)).toBe(`/usr/bin:${home}/.bun/bin`)
  expect(safePath(path, home, home)).toBe(`${project}/node_modules/.bin:/usr/bin:${home}/.bun/bin`)
})

test("the shared servers start outside a folder without a yes, and one that runs from it is held", () => {
  const { home, cwd } = setup()
  const global = join(home, "mcp.json")
  const servers = {
    docs: { command: "npx", args: ["-y", "docs-mcp"] },
    here: { command: "./server" },
    web: { type: "http", url: "https://a.test" },
  }
  writeFileSync(global, JSON.stringify({ mcpServers: servers }))
  const given = (trusted: boolean) => handover(loadShared(cwd, join(home, "t.json"), global, trusted), true, {})
  expect(given(false).launches.map((one) => ("command" in one ? [one.name, one.cwd] : [one.name]))).toEqual([
    ["docs", realpathSync(homedir())],
    ["web"],
  ])
  expect(given(false).session.held.map((one) => one.name)).toEqual(["here"])
  expect(given(true).launches).toHaveLength(3)
  expect(JSON.stringify(given(true).launches)).not.toContain("cwd")
})

test("claude leaves its own servers off by name, and all of them when it cannot be told their names", () => {
  const { home, project, cwd } = setup()
  const file = join(home, ".claude.json")
  const names = (value: unknown) => {
    writeFileSync(file, typeof value === "string" ? value : JSON.stringify(value))
    return programServers(cwd, file)
  }
  const stdio = { command: "npx", env: { KEY: "secret" } }
  expect(
    names({
      mcpServers: { a: stdio, web: { type: "http", url: "https://a.test" } },
      projects: { [project]: { mcpServers: { b: stdio } }, "/elsewhere": { mcpServers: { c: stdio } } },
    }),
  ).toEqual(["a", "b"])
  expect(names({ mcpServers: { "my server": stdio } })).toBeNull()
  expect(names("{")).toBeNull()
  expect(programServers(cwd, join(home, "none.json"))).toEqual([])
  const args = claudeArgs(
    { thinking: "summarized" },
    { mode: "auto", bypass: false },
    {},
    undefined,
    undefined,
    [],
    ["a"],
  )
  expect(valueOf(args[args.indexOf("--settings") + 1] ?? "")).toMatchObject({
    deniedMcpServers: [{ serverName: "a" }],
    enabledPlugins: {},
  })
})

test("codex and pi start their own servers outside; opencode denies them after the user's own policies", () => {
  const { cwd, project } = setup()
  const own = ownServers({
    layers: [
      {
        config: {
          mcp_servers: {
            docs: { command: "npx", args: ["docs"] },
            opt: { command: "node", cwd: "/opt" },
            here: { command: "./server" },
            tools: { command: "node", cwd: "tools" },
            web: { url: "https://a.test" },
          },
        },
      },
    ],
  })
  const outside = realpathSync(homedir())
  expect(threadMcp([], own, { on: true, project: [] }, cwd, true)).toMatchObject({
    config: {
      "mcp_servers.docs.cwd": outside,
      "mcp_servers.opt.cwd": "/opt",
      "mcp_servers.here.enabled": false,
      "mcp_servers.tools.enabled": false,
    },
    left: ["here", "tools"],
  })
  expect(threadMcp([], own, { on: true, project: [] }, cwd).config).toEqual({})

  const start = { mcpServers: [], plain: false }
  expect(piMcp(start, "1.4.0", cwd)).toMatchObject({
    flags: ["--no-mcp"],
    extension: { replace: true, own: { outside, project: [project] } },
  })
  expect(piMcp(start, "1.3.0", cwd)).toMatchObject({ flags: ["--no-mcp"], extension: null })
  expect(piMcp({ ...start, ownMcp: { on: false, project: [] } }, "1.4.0", cwd).extension).toBeNull()

  const allow = { action: "mcp.use", resource: "*", effect: "allow" }
  const web = { type: "remote", url: "https://a.test" }
  const theirs = {
    model: "a/b",
    mcp: { servers: { web, docs: { type: "local", command: ["npx"] } } },
    policies: [allow],
  }
  expect(valueOf(withServersOff(JSON.stringify(theirs), ["docs"]))).toEqual({
    model: "a/b",
    mcp: { servers: { web, docs: { type: "local", command: ["true"], disabled: true } } },
    policies: [allow, { action: "mcp.use", resource: "docs", effect: "deny" }],
  })
})
