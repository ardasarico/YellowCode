// What the agents do not keep of a session: YellowCode's own id of each prompt, which rewind snapshots are filed under,
// and what the session was made with. One small file per session. A prompt is known by a hash of its text and how many
// of that text came before it, as an agent gives a session back as texts.
import { createHash } from "node:crypto"
import { existsSync, readdirSync, readFileSync, rmSync } from "node:fs"
import { join } from "node:path"
import { z } from "zod"
import type { PromptId } from "../../agent/ids.ts"
import { parseJson } from "../../json.ts"
import { log } from "../../log/log.ts"
import { homePath } from "../../paths.ts"
import { saveFile } from "../../files.ts"
import { ownAlive } from "../../process.ts"

const SAFE_ID = /^[\w-]+$/
const stored = z.object({
  // The start's `binds` (profile.ts); null for a session made elsewhere.
  binds: z.string().nullable().catch(null),
  prompts: z.array(z.tuple([z.string(), z.string()])).catch([]),
  // A session of ours, such as a subagent's, which no list shows.
  hidden: z.boolean().catch(false),
  // One made for a single answer, which the YellowCode with this pid deletes after it. `making`: the agent was asked for
  // one then, and its id is not known yet, so the file has a name of its own.
  once: z.object({ agent: z.string(), pid: z.number(), making: z.number().optional() }).optional().catch(undefined),
})

export type Kept = z.output<typeof stored>
// A prompt of the session: as it went out, or as the agent gives it back.
export type Past = { id: PromptId; key: string; text: string }

const flat = (text: string) => text.replace(/\s+/g, " ").trim()
const hashOf = (text: string) => createHash("sha256").update(flat(text)).digest("hex").slice(0, 16)

const file = (session: string, dir: string) => (SAFE_ID.test(session) ? join(dir, `${session}.json`) : null)

export function readKept(session: string, dir = homePath("acp-prompts")): Kept {
  const path = file(session, dir)
  const none: Kept = { binds: null, prompts: [], hidden: false }
  if (path === null) return none
  try {
    const json = parseJson(readFileSync(path, "utf8"))
    return (json.ok ? stored.safeParse(json.value).data : undefined) ?? none
  } catch {
    return none
  }
}

export function writeKept(session: string, kept: Kept, dir = homePath("acp-prompts")): void {
  const path = file(session, dir)
  if (path === null) return
  try {
    saveFile(path, JSON.stringify(kept), 0o600)
  } catch (error) {
    log.warn("cannot keep the prompt ids of a session", error)
  }
}

export function removeKept(session: string, dir = homePath("acp-prompts")): void {
  const path = file(session, dir)
  if (path !== null) rmSync(path, { force: true })
}

export const hasKept = (session: string): boolean => existsSync(file(session, homePath("acp-prompts")) ?? "")

// The sessions made for a single answer of an agent, whose YellowCode ended before it deleted them.
export function leftovers(agent: string, dir = homePath("acp-prompts")): { id: string; making: number | null }[] {
  return idsIn(dir).flatMap((id) => {
    const { once } = readKept(id, dir)
    return once?.agent === agent && !ownAlive(once.pid) ? [{ id, making: once.making ?? null }] : []
  })
}

function idsIn(dir: string): string[] {
  try {
    return readdirSync(dir).flatMap((name) => (name.endsWith(".json") ? [name.slice(0, -".json".length)] : []))
  } catch {
    return []
  }
}

// Those of the prompts that another session has too: a copy keeps the ids of its original.
export function sharedWith(
  session: string,
  prompts: ReadonlySet<PromptId>,
  dir = homePath("acp-prompts"),
): Set<PromptId> {
  const others = readdirSync(dir).filter((name) => name.endsWith(".json") && name !== `${session}.json`)
  const held = others.flatMap((name) => readKept(name.slice(0, -".json".length), dir).prompts.map(([, id]) => id))
  return new Set(held.filter((id) => prompts.has(id)))
}

export function keyFor(text: string, before: readonly Past[]): string {
  const hash = hashOf(text)
  return `${hash}-${before.filter(({ key }) => key.startsWith(`${hash}-`)).length}`
}

// The prompts behind a session's texts, oldest first. One YellowCode did not send goes by its place.
export function identify(agent: string, texts: readonly string[], kept: Kept): Past[] {
  const ids = new Map(kept.prompts)
  const found: Past[] = []
  for (const [index, text] of texts.entries()) {
    const key = keyFor(text, found)
    found.push({ id: ids.get(key) ?? `${agent}-prompt-${index}`, key, text })
  }
  return found
}

export type Point = { index: number; preview: string }

// Where the agent has the prompt. Its points leave some prompts out (its own commands) and may hold ones that are not
// known here, so the two lists are walked back side by side by their texts.
export function pointOf(id: PromptId, past: readonly Past[], points: readonly Point[]): number | null {
  const same = (one: Past, point: Point) => {
    const preview = flat(point.preview).replace(/(?:…|\.\.\.)$/, "")
    return preview !== "" && flat(one.text).startsWith(preview)
  }
  let at = points.length - 1
  for (const one of past.toReversed()) {
    let match = at
    while (match >= 0 && !same(one, points[match] ?? { index: 0, preview: "" })) match--
    if (match >= 0) at = match - 1
    if (one.id === id) return match < 0 ? null : (points[match]?.index ?? null)
  }
  return null
}
