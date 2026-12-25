// Claude Code has no command that deletes one session: `claude purge` deletes a whole project and `claude rm` keeps the
// conversation. This removes what its Agent SDK's deleteSession() documents: the transcript, and the folder of the same
// name with its subagents' transcripts and saved tool output. The copies of files it kept for its own rewind stay until
// its cleanupPeriodDays.
import { readdir, rm } from "node:fs/promises"
import { dirname, join } from "node:path"
import type { PromptId } from "../../agent/ids.ts"
import { matchingLines } from "../shared/find-text.ts"

const SESSION_ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i

export async function removeTranscript(path: string, id: string): Promise<void> {
  if (!SESSION_ID.test(id) || !path.endsWith(`/${id}.jsonl`)) throw new Error("not a Claude Code session")
  await rm(path)
  await rm(join(dirname(path), id), { recursive: true, force: true })
}

const UUID = /"uuid":"([0-9a-f-]{36})"/g

// The prompts that another transcript of the folder has too: a fork takes them over with their ids.
export async function sharedPrompts(path: string, prompts: ReadonlySet<PromptId>): Promise<Set<PromptId>> {
  const shared = new Set<PromptId>()
  const folder = dirname(path)
  for (const name of await readdir(folder)) {
    const other = join(folder, name)
    if (other === path || !name.endsWith(".jsonl")) continue
    // oxlint-disable-next-line no-await-in-loop -- one file at a time keeps the disk free for the user
    for await (const line of matchingLines(other, /"type":"user"/g))
      for (const [, uuid = ""] of line.matchAll(UUID)) if (prompts.has(uuid)) shared.add(uuid)
  }
  return shared
}
