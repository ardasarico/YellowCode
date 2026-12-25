import { OWN_COMMANDS } from "../../input/commands.ts"
import type { InputProvider } from "../../input/provider.ts"
import type { SessionStore } from "../../session/session.ts"
import { listedProvider } from "../opencode/provider.ts"

// What YellowCode does itself for the other providers and has no list or call for here: the agent's own command of that
// name shows and goes to it, and where it has none, none shows.
const HANDLED = new Set(["effort", "context", "rename"])
const YIELDING = new Set(["mcp", "skills"])
// They need parts of YellowCode these agents do not get yet.
const MISSING = new Set(["agents", "rewind", "redo", "btw", "memory"])

export function acpProvider(store: () => SessionStore, files: (query: string) => Promise<string[]>): InputProvider {
  const base = listedProvider(store, files)
  return {
    ...base,
    // A command the agent does not list would go to its model as a message.
    listedOnly: () => store().lists().commands !== undefined,
    commands() {
      const own = store().lists().commands ?? []
      const theirs = own.filter(({ name }) => HANDLED.has(name) || YIELDING.has(name))
      const rows = base
        .commands()
        .filter(
          (row) =>
            !HANDLED.has(row.name) &&
            !((YIELDING.has(row.name) || MISSING.has(row.name)) && OWN_COMMANDS.includes(row)),
        )
      return [
        ...theirs.map(({ name, description, argumentHint, aliases, builtin }) => ({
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
