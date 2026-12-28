// A throwaway project and a temp state folder for one run of an ACP agent. Copilot runs on the user's own login, which it
// finds in the system keychain; Grok and fx run signed out, on a mock model. Sessions, settings and trust of all go to
// the temp folder, not to the user's.
import { spawnSync } from "node:child_process"
import { mkdir, mkdtemp, readFile, realpath, writeFile } from "node:fs/promises"
import { homedir } from "node:os"
import { join } from "node:path"
import { parseJson } from "../../src/json.ts"
import { pick } from "../opencode/driver.ts"
import { TMP } from "../tmp.ts"

export type AgentName = "copilot" | "grok" | "fx"
export type Root = { root: string; home: string; state: string; project: string }

export const COMMANDS: Record<AgentName, string[]> = {
  copilot: ["copilot", "--acp", "--stdio"],
  grok: ["grok", "agent", "--no-leader", "stdio"],
  fx: ["fx", "acp", "--permission-mode", "ask"],
}

export const isAgent = (name: string | undefined): name is AgentName =>
  name === "copilot" || name === "grok" || name === "fx"

function git(cwd: string, ...args: string[]): void {
  const identity = ["-c", "user.name=YellowCode Test", "-c", "user.email=test@yellowcode.invalid"]
  const run = spawnSync("git", [...identity, "-c", "commit.gpgsign=false", ...args], { cwd, encoding: "utf8" })
  if (run.status !== 0) throw new Error(`git ${args.join(" ")}: ${run.stderr}`)
}

export async function makeRoot(name: string): Promise<Root> {
  const root = await realpath(await mkdtemp(`${TMP}/yc-acp-${name}-`))
  const dirs = { home: join(root, "home"), state: join(root, "state"), project: join(root, "project") }
  await Promise.all(Object.values(dirs).map((dir) => mkdir(dir)))
  await writeFile(join(dirs.project, "hello.txt"), "the magic word is marmalade\n")
  git(dirs.project, "init", "-q", "-b", "main")
  git(dirs.project, "add", ".")
  git(dirs.project, "commit", "-q", "-m", "seed")
  return { root, ...dirs }
}

// Copilot looks its login up in the keychain by the account named in its config.json, so a new state folder needs that
// name; the file holds no token.
async function copilotAccount(state: string): Promise<void> {
  const text = await readFile(join(homedir(), ".copilot", "config.json"), "utf8")
  const json = parseJson(text.replace(/^\s*\/\/.*$/gm, ""))
  const account = json.ok ? pick(json.value, "lastLoggedInUser") : undefined
  const user = { host: pick(account, "host"), login: pick(account, "login") }
  if (typeof user.host !== "string" || typeof user.login !== "string") throw new Error("copilot is not signed in")
  await writeFile(join(state, "config.json"), JSON.stringify({ loggedInUsers: [user], lastLoggedInUser: user }))
}

// The account's own name, which no fixture may hold.
export async function accountNames(): Promise<string[]> {
  const text = await readFile(join(homedir(), ".copilot", "config.json"), "utf8").catch(() => "")
  const json = parseJson(text.replace(/^\s*\/\/.*$/gm, ""))
  const name = json.ok ? pick(json.value, "lastLoggedInUser", "login") : undefined
  return typeof name === "string" && name.length >= 4 ? [name] : []
}

// `model` is the mock's address, for Grok and fx; without it they have nobody signed in and no model. `signedOut` starts Copilot
// where it finds no login; the user's own login is not touched.
export async function agentEnv(
  agent: AgentName,
  root: Root,
  options: { signedOut: boolean; model: string | null },
): Promise<Record<string, string | undefined>> {
  const env: Record<string, string | undefined> = { ...process.env }
  if (agent === "copilot") {
    if (options.signedOut) env["HOME"] = root.home
    else await copilotAccount(root.state)
    return { ...env, COPILOT_HOME: root.state }
  }
  const { PATH, TMPDIR, LANG } = process.env
  const plain = { PATH, TMPDIR, LANG, TERM: "dumb", HOME: root.home }
  if (agent === "fx") {
    const mock = {
      protocol: "openai-chat-completions",
      base_url: options.model,
      auth: { type: "none" },
      model_metadata: { "mock-1": { context_window: 100_000, supports_tool_use: true, supports_vision: true } },
    }
    const settings = options.model ? { provider: "mock", models: { mock: "mock-1" }, providers: { mock } } : {}
    await writeFile(join(root.state, "settings.json"), JSON.stringify(settings))
    return { ...plain, FX_HOME: root.state, FX_DISABLE_KEYCHAIN: "1", FX_SOUND: "0" }
  }
  const model = [
    '[models]\ndefault = "mock"',
    `[model.mock]\nmodel = "mock-1"\nname = "Mock"\nbase_url = "${options.model}"\napi_key = "mock"`,
    "context_window = 100000\nsupports_reasoning_effort = true",
  ]
  const config = ["[cli]\nauto_update = false", ...(options.model ? model : [])]
  await writeFile(join(root.state, "config.toml"), `${config.join("\n")}\n`)
  return { ...plain, GROK_HOME: root.state }
}
