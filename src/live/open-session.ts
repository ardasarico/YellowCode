// Opens a session of /resume in the place of the one on the screen.
import type { AgentKind } from "../agent/agent.ts"
import type { AgentKindId } from "../agent/ids.ts"
import type { ModeRow } from "../agent/lists.ts"
import type { SessionEntry } from "../agent/sessions.ts"
import { resumeAsk, widerText } from "../models/move.ts"
import type { AppAsks } from "./app-asks.ts"
import type { Across } from "./keep.ts"
import type { Live } from "./live.ts"
import type { Switch } from "./switch.ts"

type Named = { kind: Pick<AgentKind, "id" | "name"> }

export const createOpenSession =
  <Shown extends Pick<Live, "store"> & { runner: Named }>(deps: {
    live: () => Shown
    runnerOf: (ref: SessionEntry["ref"]) => Named
    knobs: { across: (old: Shown, id: AgentKindId) => Promise<(Across & { from: ModeRow }) | null> }
    asks: Pick<AppAsks, "confirm">
    switcher: Pick<Switch, "open" | "working">
  }) =>
  async (entry: SessionEntry): Promise<void> => {
    const { live, switcher } = deps
    const old = live()
    const { id, name } = deps.runnerOf(entry.ref).kind
    if (id !== old.runner.kind.id) {
      if (switcher.working("open the session")) return
      const across = await deps.knobs.across(old, id)
      if (live() !== old) return
      if (across?.wider) {
        const wider = widerText(name, across.mode, across.from)
        const ask = resumeAsk(crypto.randomUUID(), { from: old.runner.kind.name, to: name, wider })
        if (!(await deps.asks.confirm(old.store, ask)) || live() !== old) return
      }
    }
    await switcher.open(entry)
  }
