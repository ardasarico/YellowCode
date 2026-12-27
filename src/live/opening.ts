// Which provider, session and model a start opens: what the command line names, else what the project was last used
// with, and the next provider when one does not start. Nothing of the app is up yet, so what cannot go on ends it here.
import { SignInNeeded, type Detection } from "../agent/agent.ts"
import type { AgentKindId, ModelRef } from "../agent/ids.ts"
import { createRegistry, detectSafely } from "../agent/registry.ts"
import type { SessionEntry } from "../agent/sessions.ts"
import type { AppArgs } from "../cli/args.ts"
import { addedIds, lastProvider, openingAgent } from "../cli/known-agents.ts"
import { log } from "../log/log.ts"
import { catalogOf } from "../models/listed.ts"
import type { PickerModel } from "../models/picker.ts"
import { modsFor } from "../mods/mods.ts"
import { lastOpened } from "../settings/project-last.ts"
import { createSession, type SessionStore } from "../session/session.ts"
import { modelChoices } from "../models/choices.ts"
import { fallbackAgents, pickAgent, type StoredSettings } from "../settings/settings-file.ts"
import { NO_PROVIDER } from "../setup/providers.ts"
import { pickerModel } from "../ui/model-picker.tsx"
import { modelNamed, sessionNamed } from "./first.ts"
import type { Live, Runner } from "./live.ts"
import { listedKind } from "./session-list.ts"
import type { Starter } from "./start.ts"
import { tellOnce } from "./told-once.ts"

export type Asked = {
  open: SessionEntry | null
  model: ModelRef | null
  provider: AgentKindId | undefined
}

// `notice`: why it is not the provider that was meant. `none`: no added provider is installed.
export type Picked = { runner: Runner; model: ModelRef | null; notice: string | null; none: boolean }

export function createOpening(deps: {
  cwd: string
  args: Pick<AppArgs, "continue" | "resume" | "model">
  stored: StoredSettings
  runners: Runner[]
  // Of the providers in use, those the user added.
  added: () => { id: AgentKindId; name: string }[]
  ensure: (id: AgentKindId) => Promise<unknown>
  fail: (message: string) => never
}) {
  const { cwd, args, stored, runners, fail } = deps
  const runnerById = (id: AgentKindId | undefined) => runners.find((runner) => runner.kind.id === id)

  // --continue and --resume <id> name a session, --model a model. Both are found before anything starts, so a wrong
  // one ends here.
  async function asked(): Promise<Asked> {
    // --resume without an id names no session: the list opens once the app runs.
    const wanted = args.resume?.id ?? null
    const open = args.continue || wanted !== null ? await sessionAsked(wanted) : null
    const model = args.model === null ? null : await modelAsked(args.model)
    if (open && model && model.provider !== open.ref.agent) {
      const name = (id: AgentKindId) => runnerById(id)?.kind.name ?? id
      fail(`${args.model} is a model of ${name(model.provider)}, and the session is ${name(open.ref.agent)}'s`)
    }
    return { open, model: model?.ref ?? null, provider: open?.ref.agent ?? model?.provider }
  }

  async function sessionAsked(id: string | null): Promise<SessionEntry> {
    const usable = await Promise.all(
      runners.map(async ({ kind }) => {
        const found = await detectSafely(kind)
        return found.installed && found.blocked === null ? [listedKind(kind, deps.added())] : []
      }),
    )
    // Longer than /resume waits, as a list left out here would open another session.
    const entries = await createRegistry(usable.flat(), 20_000).sessions(cwd)
    const found = sessionNamed(entries, id)
    return "problem" in found ? fail(found.problem) : found
  }

  async function modelAsked(name: string): Promise<PickerModel> {
    const providers = deps.added()
    const slow = setTimeout(() => process.stderr.write("Reading the providers' model lists…\n"), 1000)
    await Promise.all(providers.map(({ id }) => deps.ensure(id)))
    clearTimeout(slow)
    const groups = providers.map((provider) => {
      const rows = catalogOf(provider.id)
      const models = modelChoices(rows).map((one) => pickerModel(provider.id, one.id, one.ref, rows))
      return { provider: provider.id, name: provider.name, models }
    })
    const found = modelNamed(groups, name, await openingAgent(stored))
    return "problem" in found ? fail(found.problem) : found
  }

  // The provider of the last used model when it runs here, with that model, else the first added one that does, with a
  // notice saying why the last one did not open. The last added one is started unchecked and says itself why it cannot.
  async function pick(named: Asked): Promise<Picked> {
    const wanted = runnerById(named.provider)
    if (wanted) {
      const detection = await detectSafely(wanted.kind)
      if (!detection.installed) return fail(`${wanted.kind.name} is not installed`)
      if (detection.blocked !== null) return fail(`${wanted.kind.name} ${detection.version} ${detection.blocked}`)
      return { runner: wanted, model: named.model, notice: null, none: false }
    }
    const [fallback] = runners
    if (!fallback) return fail(NO_PROVIDER)
    const found = new Map<AgentKindId, Detection>()
    const saved = lastProvider(stored)
    const first = await pickAgent(saved, addedIds(stored), async (id) => {
      const detection = await detectSafely((runnerById(id) ?? fallback).kind)
      found.set(id, detection)
      return detection.installed && detection.blocked === null
    })
    const runner = runnerById(first) ?? fallback
    const model = saved === runner.kind.id ? (lastOpened(cwd, stored)?.ref ?? null) : null
    // With nothing saved, the first added provider is the one meant to open.
    const meant = saved ?? addedIds(stored)[0]
    const why = meant !== undefined && meant !== runner.kind.id ? found.get(meant) : undefined
    const blocked = why?.installed && why.blocked !== null ? `${why.version} ${why.blocked}` : null
    const reason = why === undefined ? null : why.installed ? blocked : "is not installed"
    const name = runnerById(meant)?.kind.name
    // The last added provider starts unchecked, so with every one missing it is the one that fails.
    const none = [...found.values()].every((detection) => !detection.installed) && !found.has(runner.kind.id)
    const notice = name && reason !== null ? `${name} ${reason} · opened ${runner.kind.name}` : null
    return { runner, model, notice, none }
  }

  // Starts the picked provider in `session`. One that fails gives way to the next added one that runs here, in a session
  // of its own, with a notice saying why.
  async function start(
    { runner: meant, model, none, notice }: Picked,
    session: SessionStore,
    starter: Pick<Starter, "start" | "options" | "problem">,
    named: Asked,
  ): Promise<{ live: Live; notice: string | null }> {
    let error: unknown
    try {
      return { live: await starter.start(meant, { ...starter.options(meant, null), model }, session), notice }
    } catch (caught) {
      error = caught
    }
    if (none && !(await detectSafely(meant.kind)).installed) return fail(NO_PROVIDER)
    const { name } = meant.kind
    const said = starter.problem(error)
    log.warn(`${name} did not start`, said.text)
    const others =
      named.provider === undefined ? fallbackAgents(lastProvider(stored), addedIds(stored), meant.kind.id) : []
    for (const id of others) {
      const runner = runnerById(id)
      // oxlint-disable-next-line no-await-in-loop
      const detection = runner ? await detectSafely(runner.kind) : null
      if (!runner || !detection?.installed || detection.blocked !== null) continue
      const next = createSession({ starting: true })
      try {
        // oxlint-disable-next-line no-await-in-loop
        await modsFor(runner.kind)
        // oxlint-disable-next-line no-await-in-loop
        const live = await starter.start(runner, starter.options(runner, null), next)
        const why = error instanceof SignInNeeded ? "is not signed in" : "couldn't start"
        if (said.detail.length > 0) {
          const text = `Couldn't start ${name}: ${said.text}`
          tellOnce(next, { type: "notice", level: "error", text, detail: said.detail, at: Date.now() })
        }
        return { live, notice: `${name} ${why} · opened ${runner.kind.name}` }
      } catch (caught) {
        log.warn(`${runner.kind.name} did not start either`, starter.problem(caught).text)
      }
    }
    if (error instanceof SignInNeeded)
      return fail(`${name} is not signed in. Run \`${error.command}\`${error.there}, then start YellowCode again.`)
    return fail([`Couldn't start ${name}: ${said.text}`, ...said.detail.map((line) => `  ${line}`)].join("\n"))
  }

  return { asked, pick, start }
}
