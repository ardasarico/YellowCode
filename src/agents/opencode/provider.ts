import type { SessionStore } from "../../session/session.ts"
import { listedProvider, CLEAR } from "../shared/listed-provider.ts"
import type { CommandRow } from "../../agent/lists.ts"

// YellowCode's dialog of the rules opencode saved, which opencode itself offers no command for.
const PERMISSIONS: CommandRow = {
  name: "permissions",
  description: "See and remove the permission rules opencode saved",
  argumentHint: "",
  aliases: [],
  builtin: false,
  setting: null,
  knob: null,
}

// opencode's lists, with /permissions and its own /new for /clear. A command opencode does not list stays here.
export const opencodeProvider = (store: () => SessionStore, files: (query: string) => Promise<string[]>) => ({
  ...listedProvider(store, files, [{ ...CLEAR, aliases: ["new"] }, PERMISSIONS]),
  listedOnly: () => store().lists().commands !== undefined,
})
