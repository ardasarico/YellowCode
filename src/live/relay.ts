import type { RelayedCall, RelayedReply } from "../agent/agent.ts"
import type { PeerHost } from "../peers/host.ts"
import type { Live } from "./live.ts"

// A call opencode gave this YellowCode for a session it does not run: a subagent's call goes to the session that runs
// now, any other to the other YellowCodes. opencode may give one while the first session still starts.
export const createRelay =
  (deps: { running: () => Live | undefined; others: () => Pick<PeerHost, "relay"> | null }) =>
  async (call: RelayedCall, signal: AbortSignal): Promise<RelayedReply | null> => {
    const here = await deps.running()?.agent.take?.(call, signal, () => {})
    return here ?? (await deps.others()?.relay(call, signal)) ?? null
  }
