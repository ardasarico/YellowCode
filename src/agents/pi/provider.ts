import type { SessionStore } from "../../session/session.ts"
import type { InputProvider } from "../../input/provider.ts"
import { sparseProvider } from "../shared/listed-provider.ts"

// pi takes no client tools, so it has no subagent tool to assign models for.
export const piProvider = (store: () => SessionStore, files: (query: string) => Promise<string[]>): InputProvider =>
  sparseProvider(store, files, ["agents"])
