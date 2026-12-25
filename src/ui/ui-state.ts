import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { dirname } from "node:path"
import { z } from "zod"
import { homePath } from "../paths.ts"
import { log } from "../log/log.ts"
import { parseJson } from "../json.ts"
import { SIDEBAR_MIN_WIDTH } from "./layout.ts"

const DEFAULT_SIDEBAR_WIDTH = 40
// `terminals`: the ones whose check screen was answered with Continue. `version`: the YellowCode that ran last.
const State = z.object({
  sidebarWidth: z.number().int().min(SIDEBAR_MIN_WIDTH).optional().catch(undefined),
  terminals: z.array(z.string()).optional().catch(undefined),
  version: z.string().optional().catch(undefined),
})
type State = z.output<typeof State>

function load(): State {
  let text: string
  try {
    text = readFileSync(homePath("state.json"), "utf8")
  } catch {
    return {}
  }
  const json = parseJson(text)
  return (json.ok && State.safeParse(json.value).data) || {}
}

function save(change: State): void {
  const path = homePath("state.json")
  try {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
    writeFileSync(path, `${JSON.stringify({ ...load(), ...change })}\n`)
  } catch (error) {
    log.warn("cannot save state.json", error)
  }
}

export const loadSidebarWidth = () => load().sidebarWidth ?? DEFAULT_SIDEBAR_WIDTH
export const saveSidebarWidth = (width: number) => save({ sidebarWidth: width })

// Whether this is the first start since an update to `running`; true once for each update, and not for a first install.
export function justUpdated(running: string): boolean {
  const last = load().version
  if (last === running) return false
  save({ version: running })
  return last !== undefined && Bun.semver.order(running, last) > 0
}

export const terminalKnown = (name: string) => load().terminals?.includes(name) ?? false
export const rememberTerminal = (name: string) => save({ terminals: [...(load().terminals ?? []), name] })
