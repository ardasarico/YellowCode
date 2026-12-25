import type { Outcome } from "../../agent/ids.ts"

// For what an adapter does not do. The app does not ask for it, as the agent's caps leave it out.
export const notBuilt = (agent: string) => (what: string) => (): Promise<Outcome> =>
  Promise.resolve({ ok: false, problem: `${agent} ${what} is not built yet` })
