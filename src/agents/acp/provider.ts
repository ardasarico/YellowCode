import { OWN_COMMANDS } from "../../input/commands.ts"
import type { InputProvider } from "../../input/provider.ts"
import type { SessionStore } from "../../session/session.ts"
import { listedProvider } from "../opencode/provider.ts"

// Dialogs of lists these agents do not fill, which would open empty; their own command of the same name shows.
const YIELDING = new Set(["mcp", "skills"])
// It needs an answer outside of the session, which these agents do not give yet.
const MISSING = new Set(["btw"])

export function acpProvider(store: () => SessionStore, files: (query: string) => Promise<string[]>): InputProvider {
  const base = listedProvider(store, files)
  return {
    ...base,
    // A command the agent does not list would go to its model as a message.
    listedOnly: () => store().lists().commands !== undefined,
    commands() {
      const own = (store().lists().commands ?? []).filter(({ name }) => YIELDING.has(name))
      const rows = base
        .commands()
        .filter((row) => !((YIELDING.has(row.name) || MISSING.has(row.name)) && OWN_COMMANDS.includes(row)))
      return [
        ...own.map(({ name, description, argumentHint, aliases, builtin }) => ({
          name,
          description,
          argumentHint,
          aliases,
          builtin,
        })),
        ...rows,
      ]
    },
  }
}
