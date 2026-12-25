import type { SessionStore } from "../../session/session.ts"
import type { InputProvider } from "../../input/provider.ts"
import { sparseProvider } from "../shared/listed-provider.ts"

// A command the agent does not list would go to its model as a message.
export const acpProvider = (store: () => SessionStore, files: (query: string) => Promise<string[]>): InputProvider => ({
  ...sparseProvider(store, files, []),
  listedOnly: () => store().lists().commands !== undefined,
})
