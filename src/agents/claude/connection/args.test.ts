import { expect, test } from "bun:test"
import { parseJson } from "../../../json.ts"
import { CLAUDE_MODES } from "../lists.ts"
import { claudeArgs, launchOf, type Spawn, thinkingArg } from "./args.ts"

const modeOf = (args: string[]) => args[args.indexOf("--permission-mode") + 1]

test("the saved mode goes out as --permission-mode, and only bypassPermissions brings the allow flag", () => {
  for (const { id: permissionMode } of CLAUDE_MODES) {
    const args = claudeArgs({ thinking: "summarized" }, launchOf({ permissionMode }))
    expect(modeOf(args)).toBe(permissionMode)
    expect(args.includes("--allow-dangerously-skip-permissions")).toBe(permissionMode === "bypassPermissions")
  }
})

test("a restarted session starts in its own mode, and keeps the allow flag the saved bypassPermissions brings", () => {
  const plan = claudeArgs({ thinking: "summarized" }, launchOf({ permissionMode: "auto" }, "plan"))
  expect(modeOf(plan)).toBe("plan")
  expect(plan.includes("--allow-dangerously-skip-permissions")).toBe(false)
  const fromBypass = claudeArgs({ thinking: "summarized" }, launchOf({ permissionMode: "bypassPermissions" }, "plan"))
  expect(modeOf(fromBypass)).toBe("plan")
  expect(fromBypass.includes("--allow-dangerously-skip-permissions")).toBe(true)
})

test("a new session gets its id, a resume only the id it continues, a fork both", () => {
  const launch = launchOf({ permissionMode: "auto" })
  // They come before the appended prompt, whose line breaks would push them off claude's first line in `ps`.
  const added = (spawn: Spawn) => {
    const args = claudeArgs({ thinking: "summarized" }, launch, spawn)
    return args.slice(args.indexOf(thinkingArg("summarized")) + 1, args.indexOf("--permission-mode"))
  }
  expect(added({})).toEqual([])
  expect(added({ sessionId: "n" })).toEqual(["--session-id", "n"])
  expect(added({ resume: "a" })).toEqual(["--resume", "a"])
  expect(added({ resume: "a", at: "u" })).toEqual(["--resume", "a", "--resume-session-at", "u"])
  expect(added({ resume: "a", fork: true, sessionId: "n" })).toEqual([
    "--resume",
    "a",
    "--fork-session",
    "--session-id",
    "n",
  ])
})

test("every spawn allows our own ask and turns the stock one off, each flag in one argument", () => {
  const spawns: Spawn[] = [{}, { resume: "a", at: "u" }, { resume: "a", fork: true, sessionId: "n" }]
  for (const spawn of spawns) {
    const args = claudeArgs({ thinking: "summarized" }, launchOf({ permissionMode: "plan" }), spawn)
    expect(args).toContain(
      "--allowedTools=mcp__yellowcode__ask,mcp__yellowcode-sessions__list,mcp__yellowcode-agents__agents,mcp__yellowcode-memory",
    )
    expect(args).toContain("--disallowedTools=AskUserQuestion")
  }
})

test("a session claude does not keep starts with its flag", () => {
  const launch = launchOf({ permissionMode: "default" })
  const args = (ephemeral: boolean) => claudeArgs({ thinking: "summarized" }, launch, { sessionId: "n" }, { ephemeral })
  expect(args(false)).not.toContain("--no-session-persistence")
  expect(args(true)).toContain("--no-session-persistence")
})

test("a subagent's instructions go into the appended system prompt", () => {
  const args = claudeArgs(
    { thinking: "summarized" },
    launchOf({ permissionMode: "default" }),
    {},
    {
      ephemeral: true,
      instructions: ["Review only."],
    },
  )
  expect(args[args.indexOf("--append-system-prompt") + 1]).toEndWith("\n\nReview only.")
})

test("each skills folder goes in as a plugin, and claude may read it", () => {
  const args = claudeArgs(
    { thinking: "summarized" },
    launchOf({ permissionMode: "default" }),
    {},
    {
      ephemeral: false,
      skills: ["/home/u/.yellowcode/skills"],
    },
  )
  expect(args.slice(args.indexOf("--plugin-dir"), args.indexOf("--plugin-dir") + 2)).toEqual([
    "--plugin-dir",
    "/home/u/.yellowcode/skills",
  ])
  expect(args.find((arg) => arg.startsWith("--allowedTools="))).toEndWith(",Read(//home/u/.yellowcode/skills/**)")
})

test("plugins off and the project's .mcp.json names go in one --settings, the only one", () => {
  const args = claudeArgs(
    { thinking: "summarized" },
    launchOf({ permissionMode: "default" }),
    {},
    { ephemeral: false, skills: ["/home/u/.yellowcode/skills"] },
    { on: true, project: ["docs"] },
    ["a@market", "b@skills-dir"],
  )
  expect(args.filter((arg) => arg === "--settings")).toHaveLength(1)
  expect(args[args.indexOf("--settings") + 1]).toBe(
    '{"disabledMcpjsonServers":["docs"],"enabledPlugins":{"a@market":false,"b@skills-dir":false},' +
      '"env":{"CLAUDE_CODE_PLUGIN_DIRS":""}}',
  )
  expect(args).toContain("--plugin-dir")
})

const settingsOf = (readOnly: boolean): unknown => {
  const lean = { ephemeral: true, readOnly }
  const args = claudeArgs({ thinking: "summarized" }, launchOf({ permissionMode: "plan" }), {}, lean)
  const given = parseJson(args[args.indexOf("--settings") + 1] ?? "")
  return given.ok ? given.value : null
}

test("a read-only subagent plans without auto mode, whose own judge would let a command write unasked", () => {
  expect(settingsOf(true)).toEqual({ useAutoModeDuringPlan: false })
  expect(settingsOf(false)).toBeNull()
})
