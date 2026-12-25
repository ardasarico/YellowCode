import type { CliRenderer } from "@opentui/core"
import { log } from "./log/log.ts"

// Program Resume Protocol (OSC 7577): the terminal keeps the command that brings a program back after it restarts. The
// token it gave for that is taken out of the environment at once, so no program YellowCode starts gets it. Bun.spawn
// passes on the environment of the start unless it is given `env: process.env`.
const token = process.env["OSC7577_TOKEN"] ?? ""
delete process.env["OSC7577_TOKEN"]

export const takesResume = (renderer: CliRenderer) => renderer.setProgramResumeToken(token)

// Null while there is no session to come back to.
export function reportResume(renderer: CliRenderer, id: string | null, cwd: string): void {
  if (token === "") return
  if (id === null) return void renderer.clearProgramResume()
  try {
    renderer.setProgramResume({ argv: ["yellowcode", "--resume", id], cwd })
  } catch (error) {
    log.warn("the terminal cannot bring this session back", error)
  }
}
