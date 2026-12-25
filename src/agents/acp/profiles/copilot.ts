// GitHub Copilot CLI: `copilot --acp --stdio`.
import { mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { log } from "../../../log/log.ts"
import { homePath } from "../../../paths.ts"
import { folderGate } from "../../../trust/agents.ts"
import type { Profile } from "../profile.ts"
import type { Call, Named } from "../tools.ts"
import { listAt, stringAt } from "../wire.ts"

const VARIABLE = "COPILOT_CUSTOM_INSTRUCTIONS_DIRS"
const FOLDER = "copilot-instructions"
let made = 0

const alive = (pid: number) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

// Folders of a YellowCode that ended without taking them away.
function sweep(root: string): void {
  for (const name of readdirSync(root)) {
    const pid = Number(name.split("-")[0])
    if (Number.isInteger(pid) && !alive(pid)) rmSync(join(root, name), { recursive: true, force: true })
  }
}

// Copilot reads our text from a folder a variable names, and there only files of this path and name. It goes with the
// process: another session's may differ.
function writeInstructions(text: string, root = homePath(FOLDER)): string {
  mkdirSync(root, { recursive: true, mode: 0o700 })
  sweep(root)
  const folder = join(root, `${process.pid}-${++made}`)
  const inside = join(folder, ".github", "instructions")
  mkdirSync(inside, { recursive: true, mode: 0o700 })
  writeFileSync(join(inside, "yellowcode.instructions.md"), `---\napplyTo: "**"\n---\n${text}\n`, { mode: 0o600 })
  return folder
}

function tool(call: Call): Named {
  // A subagent: the only call with a kind of agent and a prompt for it.
  const type = stringAt(call.input, "agent_type")
  const prompt = stringAt(call.input, "prompt")
  if (type !== null && prompt !== null) {
    const name = stringAt(call.input, "name") ?? type
    const task = stringAt(call.input, "description") ?? ""
    return {
      name: "task",
      kind: "agent",
      agent: { name, task, prompt, type, model: stringAt(call.input, "model") ?? "" },
    }
  }
  // A server's tool is called `<server>-<tool>`; only the ask, which names the tool alone, tells the two apart.
  if (call.kind === "other" && call.asked && call.title.endsWith(`-${call.asked}`)) {
    const server = call.title.slice(0, -call.asked.length - 1)
    if (server !== "") return { name: call.title, kind: "mcp", mcp: { server, tool: call.asked } }
  }
  if (call.title === "ask_user") return { kind: "question" }
  return {}
}

const HOOKS = "Copilot runs this project's hooks whatever you answer, so it stays off here · /trust changes it"
const TRUSTS =
  "Copilot's own list trusts this folder, so it would run this project's hooks and servers; it stays off here · /trust changes it"

export const COPILOT: Profile = {
  id: "copilot",
  name: "GitHub Copilot",
  shortName: "Copilot",
  binary: "copilot",
  minimum: "1.0.129",
  version: (printed) => /^(?:GitHub Copilot CLI )?v?(\d+\.\d+\.\d+(?:-[\w.]+)?)/.exec(printed.trim())?.[1] ?? null,
  signIn: "copilot login",
  anyAccount: { id: "auto", name: "Auto" },
  launch(_cwd, instructions) {
    // With this one set to `true` Copilot trusts every folder, and with any value it stops asking.
    const env: Record<string, string | undefined> = { COPILOT_ALLOW_ALL: undefined }
    if (instructions === "") return { args: ["--acp", "--stdio"], env }
    let folder: string
    try {
      folder = writeInstructions(instructions)
    } catch (error) {
      log.warn("copilot: cannot write YellowCode's instructions", error)
      return { args: ["--acp", "--stdio"], env }
    }
    const own = process.env[VARIABLE]
    return {
      args: ["--acp", "--stdio"],
      env: { ...env, [VARIABLE]: own ? `${own},${folder}` : folder },
      done: () => rmSync(folder, { recursive: true, force: true }),
    }
  },
  // A person answers its asks, which Copilot otherwise takes for a script.
  capabilities: { _meta: { "github.com/copilot": { interactive: true } } },
  gate(cwd) {
    const gate = folderGate("copilot", cwd)
    return gate && { ...gate, refusal: gate.holds === "messages" ? HOOKS : TRUSTS }
  },
  ofSubagent: (meta) => stringAt(meta["github.com/copilot"], "agentId") !== null,
  isAside: (text) => text === "Info: Operation cancelled by user",
  countsAdd: true,
  tool,
  always({ request, facts }) {
    const names = listAt(request.toolCall.rawInput, "commands").filter((one) => typeof one === "string")
    const subject =
      facts.kind === "shell"
        ? names.length > 0
          ? names.join(", ")
          : "this command"
        : facts.kind === "edit" || facts.kind === "write"
          ? "file changes"
          : facts.title
    return { lasts: "session", subject }
  },
  approvesAll: () => null,
}
