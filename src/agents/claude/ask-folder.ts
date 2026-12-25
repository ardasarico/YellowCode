// The folder claude's shell is in at a Bash call it asks about, which a `cd` of an earlier call moves. The ask does not
// say it, and `system/init` only as of the turn's start; the call's line in the transcript does, which claude writes
// within a moment of asking.
/* oxlint-disable no-await-in-loop */
import { z } from "zod"
import { parseJson } from "../../json.ts"
import { readLinesBackward } from "./reverse-lines.ts"

const WAIT_MS = 2000
const POLL_MS = 50
// The line is one of the last; a transcript can be many megabytes.
const LINES = 50
const CHUNK = 64 * 1024

const called = z.looseObject({
  type: z.literal("assistant"),
  cwd: z.string(),
  message: z.looseObject({ content: z.array(z.looseObject({ type: z.string(), id: z.string().optional() })) }),
})

async function lineOf(transcript: string, toolUseId: string): Promise<string | null> {
  const file = Bun.file(transcript)
  if (!(await file.exists())) return null
  let read = 0
  for await (const { line } of readLinesBackward(transcript, file.size, CHUNK)) {
    if (line.includes(`"${toolUseId}"`)) {
      const json = parseJson(line)
      const found = json.ok ? called.safeParse(json.value) : null
      if (found?.success && found.data.message.content.some((part) => part.id === toolUseId)) return found.data.cwd
    }
    if (++read === LINES) break
  }
  return null
}

// Null when the line does not come.
export async function shellFolder(transcript: string, toolUseId: string, waitMs = WAIT_MS): Promise<string | null> {
  const until = Date.now() + waitMs
  for (;;) {
    const found = await lineOf(transcript, toolUseId).catch(() => null)
    if (found !== null || Date.now() >= until) return found
    await Bun.sleep(POLL_MS)
  }
}
