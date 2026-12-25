import type { CommandRow } from "../../agent/lists.ts"
import { agentCommands, withModCommands, OWN_COMMANDS } from "../../input/commands.ts"
import type { InputProvider } from "../../input/provider.ts"
import type { SessionStore } from "../../session/session.ts"

// The agent's /clear is its own terminal's (opencode's, Codex's); here YellowCode starts a new session.
export const CLEAR: CommandRow = {
  name: "clear",
  description: "Start a new session; this one stays in /resume",
  argumentHint: "",
  aliases: [],
  builtin: false,
  setting: null,
  knob: null,
}

const row = (name: string, description: string, argumentHint = "", knob: CommandRow["knob"] = null): CommandRow => ({
  name,
  description,
  argumentHint,
  aliases: [],
  builtin: true,
  setting: null,
  knob,
})

// What YellowCode does itself for an agent that lists no such command: the knobs, the context report, a name for the
// session and plan mode.
const HANDLED: CommandRow[] = [
  row("model", "Choose the model", "[model]", "model"),
  row("effort", "Choose the effort level", "[level]", "effort"),
  row("context", "See how full the context is"),
  row("rename", "Name this session", "<name>"),
]
const PLAN = row("plan", "Switch to plan mode, or plan what follows", "[task]")

// The lists of the session on screen, for an agent that tells them as events: its commands, then `own` (/clear by
// default), the ones YellowCode handles, YellowCode's commands and the mods'.
export const listedProvider = (
  store: () => SessionStore,
  files: (query: string) => Promise<string[]>,
  own: CommandRow[] = [CLEAR],
): InputProvider => ({
  commands: () => {
    const planning = (store().state.modes ?? []).some((mode) => mode.kind === "plan")
    const handled = planning ? [...HANDLED, PLAN] : HANDLED
    return withModCommands(agentCommands([...(store().lists().commands ?? []), ...own, ...handled], []))
  },
  blocked: () => false,
  setting: () => null,
  knob: () => null,
  models: () => (store().state.models ?? []).flatMap((group) => group.models),
  modes: () => store().state.modes ?? [],
  skills: () => store().lists().skills ?? null,
  settingSources: () => [],
  plan: () => null,
  files,
})

// Dialogs of lists an agent does not fill, which would open empty; its own command of the same name shows.
const YIELDING = new Set(["mcp", "skills"])

// The same for an agent with neither a server nor a skill list. `missing`: YellowCode's commands it cannot do.
export function sparseProvider(
  store: () => SessionStore,
  files: (query: string) => Promise<string[]>,
  missing: string[],
): InputProvider {
  const base = listedProvider(store, files)
  const hidden = new Set([...YIELDING, ...missing])
  return {
    ...base,
    commands() {
      const own = (store().lists().commands ?? []).filter(({ name }) => YIELDING.has(name))
      const rows = base.commands().filter((command) => !(hidden.has(command.name) && OWN_COMMANDS.includes(command)))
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
