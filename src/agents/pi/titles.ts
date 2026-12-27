// One answer from pi for YellowCode's session titles (pi titles nothing itself): a print run on the default model with
// no session, tools, customizations or thinking. The prompt goes in on stdin, where an `@path` stays plain text.
// A side question forks the session into a folder of its own, deleted after: pi cannot fork without saving.
import { rmSync } from "node:fs"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { OneShotOptions } from "../../agent/agent.ts"
import { log } from "../../log/log.ts"
import { spawnLimited } from "../../spawn.ts"
import { findSession } from "./sessions.ts"
import { errorText } from "../../errors.ts"

const TITLE_MS = 30_000
const INSTRUCTIONS = "Answer the user's message exactly as it asks, in plain text."

const PRINT = [
  "pi",
  "--print",
  "--no-tools",
  "--no-extensions",
  "--no-mcp",
  "--no-skills",
  "--no-prompt-templates",
  "--no-context-files",
  "--no-approve",
  "--thinking",
  "off",
  "--system-prompt",
  INSTRUCTIONS,
]

export async function answerOnce(prompt: string, cwd: string, options: OneShotOptions = {}): Promise<string | null> {
  const { model, from } = options
  const named = model ? ["--model", model.provider ? `${model.provider}/${model.id}` : model.id] : []
  const source = from ? findSession(from.id) : null
  if (from && source === null) {
    log.warn("pi: no file for the session a side question forks")
    return null
  }
  const copies = source ? await mkdtemp(join(tmpdir(), "yellowcode-pi-")) : null
  const session = source && copies ? ["--fork", source, "--session-dir", copies] : ["--no-session"]
  const onQuit = () => {
    if (copies) rmSync(copies, { recursive: true, force: true })
  }
  const run = { cwd, stdin: prompt, timeoutMs: options.timeoutMs ?? TITLE_MS, onQuit }
  const done = await spawnLimited([...PRINT, ...session, ...named], run).catch((error: unknown) => {
    log.warn("pi: one-shot failed", errorText(error))
    return null
  })
  if (copies) await rm(copies, { recursive: true, force: true })
  if (done?.code === 0) return done.stdout.trim() || null
  options.failed?.(done ? (done.stderr.trim().split("\n")[0] ?? "") : "No answer in time")
  if (done) log.warn("pi: one-shot failed", { code: done.code, stderrChars: done.stderr.length })
  else log.warn("pi: one-shot failed", "no answer in time")
  return null
}
