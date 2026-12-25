import { expect, test } from "bun:test"
import { scrub, settingsFacts } from "./report.ts"
import { DEFAULT_SETTINGS } from "./settings/settings-file.ts"

test("a report hides the home folder and the user name, and leaves a short name alone", () => {
  expect(scrub("/Users/someone/code/app.ts by someone", "/Users/someone", "someone")).toBe("~/code/app.ts by user")
  expect(scrub("a bat and a cat", "/home/a", "a")).toBe("a bat and a cat")
})

test("a report masks keys, hides the project folder and keeps its slashes under a home of /", () => {
  // Put together here, so no scanner takes them for real keys.
  const made = "Q7".repeat(20)
  const log = [
    ["gh", "p_", made].join(""),
    `Authorization: Bearer ${made}`,
    `api_key=${made}`,
    `-----BEGIN PGP PRIVATE KEY BLOCK-----\n\n${made}\n-----END PGP PRIVATE KEY BLOCK-----`,
  ].join("\n")
  expect(scrub(log, "/home/someone", "someone", "/")).not.toContain("Q7Q7")

  expect(scrub("at /usr/lib/x", "/", "someone", "/")).toBe("at /usr/lib/x")
  const project = "/home/someone/code/acme"
  expect(
    scrub(
      `${project}/a.ts ${project}-two snapshots/acme-0123456789ab projects/-home-someone-code-acme/1.jsonl`,
      "/home/someone",
      "someone",
      project,
    ),
  ).toBe("<project>/a.ts ~/code/acme-two snapshots/…-0123456789ab projects/…/1.jsonl")
})

test("a report masks what a request or a command sends along", () => {
  const sent = [
    "Authorization: Basic Q7Q7Q7Q7",
    "cookie: sid=Q7Q7Q7Q7; theme=dark",
    '{"set-cookie":"sid=Q7Q7Q7Q7"}',
    "claude --api-key Q7Q7 --model x",
    '"args":["--token","Q7Q7"]',
    "xai-Q7Q7Q7Q7Q7Q7Q7Q7Q7Q7 gsk_Q7Q7Q7Q7Q7Q7Q7Q7Q7Q7",
  ]
  for (const line of sent) expect(scrub(line, "/home/a", "a", "/")).not.toContain("Q7Q7")
})

test("each agent's saved mode goes under its name", () => {
  const settings = {
    ...DEFAULT_SETTINGS,
    providers: ["claude", "other"],
    agents: { claude: { defaultMode: "plan" }, other: { defaultMode: "build" }, gone: { defaultMode: "ask" } },
  }
  const plan = { id: "plan", label: "Plan", description: "", kind: "plan" as const, cycle: true }
  const modes = [{ ...plan, available: true, group: null }]
  const names = [
    { id: "claude", name: "Claude Code" },
    { id: "other", name: "Other" },
  ]
  const rows = settingsFacts(settings, { id: "claude", name: "Claude Code", modes }, names, null)
  expect(rows).toContainEqual(["Claude Code mode", "Plan"])
  expect(rows).toContainEqual(["Other mode", "build"])
  expect(rows).toContainEqual(["gone mode", "ask"])
  expect(rows).toContainEqual(["Providers", "Claude Code, Other"])
})
