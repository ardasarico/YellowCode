// The installed agents and their saved sessions of the folder, for /providers and /resume.
import { createSignal } from "solid-js"
import type { AgentKindId } from "../agent/ids.ts"
import { createRegistry, detectSafely, type Missing, type SessionKind } from "../agent/registry.ts"
import type { SessionEntry, SessionRef } from "../agent/sessions.ts"
import { errorText } from "../errors.ts"
import { log } from "../log/log.ts"
import { listPeers } from "../peers/registry.ts"
import type { Backups } from "../rewind/backups.ts"
import type { Capture } from "../rewind/live-rewind.ts"
import { promptsOf } from "../rewind/prune.ts"
import { copies, setCopy } from "../session/copies.ts"
import { pinned, setPinned } from "../session/pins.ts"
import { setControlProblem } from "../session/problem.ts"
import type { ProviderChoice } from "../ui/providers-dialog.tsx"
import { type Live, type Runner, sameSession } from "./live.ts"
import { createSaved } from "./saved.ts"
import type { Switch } from "./switch.ts"

// The running agent is listed even when its binary no longer answers.
export function createInstalled(kinds: Runner["kind"][], live: () => Live) {
  // The last look at them.
  const [found, setFound] = createSignal<ProviderChoice[] | null>(null)
  let detecting: Promise<ProviderChoice[]> | null = null

  async function choicesOf(kind: Runner["kind"]): Promise<ProviderChoice[]> {
    const detection = await detectSafely(kind)
    const { id, name } = kind
    if (detection.installed) return [{ id, name, version: detection.version, blocked: detection.blocked }]
    return kind === live().runner.kind ? [{ id, name, version: live().agent.version, blocked: null }] : []
  }

  const detect = (): Promise<ProviderChoice[]> => {
    detecting ??= Promise.all(kinds.map(choicesOf))
      .then((lists) => {
        const choices = lists.flat()
        setFound(choices)
        return choices
      })
      .finally(() => (detecting = null))
    return detecting
  }

  return {
    known: kinds.map(({ id, name }): { id: AgentKindId; name: string } => ({ id, name })),
    installed: found,
    detect,
    // Those the last look found usable, or a new look.
    usable: async (): Promise<SessionKind[]> => {
      const choices = found() ?? (await detect())
      return kinds.filter(({ id }) => choices.some((choice) => choice.id === id && choice.blocked === null))
    },
  }
}

// As the lists read `kind`: only a provider the user added is started for its sessions.
export const listedKind = (kind: SessionKind, added: readonly { id: AgentKindId }[]): SessionKind =>
  added.some(({ id }) => id === kind.id) ? kind : { ...kind, sessions: (cwd) => kind.sessions(cwd, { start: false }) }

export function createSessionList(deps: {
  cwd: string
  // The agents whose sessions are listed.
  kinds: () => Promise<SessionKind[]>
  // Of the providers in use, those the user added.
  added: () => { id: AgentKindId }[]
  open: (entry: SessionEntry) => Promise<void>
}) {
  const { cwd } = deps
  return {
    // `running`: the session the agent runs is not one to open. Until the agent reports it, that is the one it was
    // started with; after that the App leaves out the id the session reports, which a /clear changes.
    list: async (running: Live | null) => {
      const kinds = await deps.kinds()
      const id = running?.runner.kind.id ?? null
      const added = [...deps.added(), ...(id === null ? [] : [{ id }])]
      const missing: Missing[] = []
      const registry = createRegistry(kinds.map((kind) => listedKind(kind, added)))
      const entries = await registry.sessions(cwd, id, (one) => missing.push(one))
      const starting = running && running.store.state.info === null ? running.agent.session : null
      return {
        entries: entries.filter((entry) => !starting || !sameSession(entry.ref, starting)),
        // With one agent listed the rows stay as they were, without a name.
        names:
          kinds.length > 1 ? Object.fromEntries(kinds.map((kind) => [kind.id, kind.shortName ?? kind.name])) : null,
        pinned: pinned(cwd),
        copies: copies(),
        missing,
      }
    },
    open: (entry: SessionEntry): void => {
      deps.open(entry).catch((error: unknown) => {
        log.error("cannot open session", error)
        setControlProblem({ text: `Couldn't open the session: ${errorText(error)}` })
      })
    },
  }
}

// What /resume does with them besides opening them.
export function manageSessions(deps: {
  cwd: string
  kinds: SessionKind[]
  // The session this window has open.
  mine: () => SessionRef
  switcher: Pick<Switch, "left">
  capture: Pick<Capture, "snapshots"> | null
  backups: Pick<Backups, "forget"> | null
}) {
  const { cwd } = deps
  const storeOf = async () => (await deps.capture?.snapshots)?.store
  const { search, removal, remove } = createSaved({
    kindOf: ({ agent }) => deps.kinds.find((kind) => kind.id === agent),
    open: () => [deps.mine(), ...listPeers().flatMap(({ agent, session: id }) => (id === null ? [] : [{ agent, id }]))],
    left: (ref) => deps.switcher.left(ref),
    prompts: async ({ id }) => {
      const store = await storeOf()
      return store === undefined ? new Set() : promptsOf(store, id)
    },
    forget: async ({ id }, shared) => {
      const store = await storeOf()
      if (store !== undefined) await deps.backups?.forget(store, id, shared)
    },
    unpin(ref) {
      setPinned(cwd, ref, false)
      setCopy(ref, false)
    },
  })
  return {
    search,
    removal,
    remove,
    pin: ({ ref }: SessionEntry, pin: boolean): string | null => {
      try {
        setPinned(cwd, ref, pin)
        return null
      } catch (error) {
        return errorText(error)
      }
    },
  }
}
