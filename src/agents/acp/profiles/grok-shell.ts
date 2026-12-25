// The folder a command of Grok's shell names (`working_directory`). Neither its updates nor its ask say it, and what a
// hook gets has it only mixed with other fields; the record Grok keeps of the conversation has the call as the model
// made it. A copy of a session has no such record.
import { existsSync, readdirSync, readFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { z } from "zod"
import { parseJson } from "../../../json.ts"
import { listAt, stringAt } from "../wire.ts"

const SAFE_ID = /^[\w-]+$/

// Strict: with a field that is not known here, the folder is not sure.
const shellInput = z.strictObject({
  command: z.string(),
  working_directory: z.string().optional(),
  description: z.unknown().optional(),
  block_until_ms: z.unknown().optional(),
  notify_on_output: z.unknown().optional(),
})

// `agent`: the session of the subagent that made the call.
function recordOf(session: string, agent: string | null, home: string): string | null {
  if (!SAFE_ID.test(session) || (agent !== null && !SAFE_ID.test(agent))) return null
  const projects = join(home, "agent-host", "projects")
  const inside = join(
    "agent-transcripts",
    session,
    agent === null ? `${session}.jsonl` : `subagents/${agent}/${agent}.jsonl`,
  )
  return (
    readdirSync(projects)
      .map((project) => join(projects, project, inside))
      .find((path) => existsSync(path)) ?? null
  )
}

export type ShellCall = { session: string; agent: string | null; id: string; command: string }

// `folder`: null when the call names none. Null when nothing tells.
export function grokShellFolder(
  { session, agent, id, command }: ShellCall,
  home = process.env["GROK_HOME"] || join(homedir(), ".grok"),
): { folder: string | null } | null {
  try {
    const path = recordOf(session, agent, home)
    if (path === null) return null
    const quoted = JSON.stringify(id)
    const line = readFileSync(path, "utf8")
      .split("\n")
      .findLast((one) => one.includes(quoted))
    const row = parseJson(line ?? "")
    const call = row.ok
      ? listAt(row.value, "message", "content").find((part) => stringAt(part, "id") === id)
      : undefined
    const input = shellInput.safeParse(call && typeof call === "object" && "input" in call ? call.input : undefined)
    if (!input.success || input.data.command !== command) return null
    return { folder: input.data.working_directory || null }
  } catch {
    return null
  }
}
