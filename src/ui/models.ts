// The model, effort and mode of the session on the screen: what the agent tells of them, what the user picks, and the
// models of the other providers.
import { createEffect, createMemo, createSignal, on } from "solid-js"
import type { AgentKindId, ModelRef, Outcome, EffortId } from "../agent/ids.ts"
import type { ModelRow } from "../agent/lists.ts"
import type { Definition } from "../subagents/definitions.ts"
import type { Submission } from "./completion.ts"
import {
  type PickerGroup,
  type PickerModel,
  favoriteWalk,
  isModelOf,
  matches as modelMatches,
} from "../models/picker.ts"
import { isFavorite, isHidden, setKnobs, pickModel, settings, pickedMode } from "../settings/settings.ts"
import { setControlProblem } from "../session/problem.ts"
import { setModelChoices, modelChoices, providerModelId, modelIds, effortsOf, modelRef } from "../models/choices.ts"
import type { AppProps } from "./app.tsx"
import type { Draft } from "../input/draft.ts"
import { pickerModel } from "./model-picker.tsx"
import type { Mentionable, InputProvider } from "../input/provider.ts"
import { mentionName } from "../subagents/mentions.ts"
import type { Agent } from "../agent/agent.ts"

export type KnobActions = Pick<Agent, "setMode" | "setModel" | "setEffort" | "setExtraEffort" | "setThinking">

export type ModelSource = {
  // In /providers order.
  added: () => { id: AgentKindId; name: string; shortName?: string | undefined }[]
  // Null while the catalog has no list of the provider.
  listed: (id: AgentKindId) => ModelRow[] | null
  // Lists the provider's models into the catalog; never rejects.
  ensure: (id: AgentKindId) => Promise<unknown>
  // The agents a subagent can run as now.
  agents: () => Pick<Definition, "name" | "description">[]
  // How many agents are defined, those without a usable model included.
  defined: () => number
  // True while the session can't be left, as a turn runs; the user is told.
  busy: (provider: AgentKindId) => boolean
  // Asks what a switch to the model has to ask; null when the session stays, which the user knows by then. `sends`: a
  // message goes along. `talked`: the user sent this session something. `wider` goes to `start`.
  agree: (
    provider: AgentKindId,
    model: ModelRef,
    how: { sends: boolean; talked: boolean },
  ) => Promise<{ wider: boolean } | null>
  // A new session of the provider on the model takes the screen, with the conversation ahead of its next message;
  // `first` goes to it once it runs, or back to the prompt. `wider`: it may run in a mode that asks less.
  start: (provider: AgentKindId, model: ModelRef, first: Submission | null, how: { wider: boolean }) => void
}

const MENTION_MODELS = 6

// What Shift+←→ walks: the favorites of every provider, or the running provider's models while none is a favorite.
export function modelWalk(groups: PickerGroup[]): PickerModel[] {
  const marks = {
    favorite: (one: PickerModel) => isFavorite(one.provider, one.ref),
    hidden: (one: PickerModel) => isHidden(one.provider, one.ref),
  }
  const favorites = favoriteWalk(groups, marks)
  return favorites.length > 0 ? favorites : (groups[0]?.models ?? []).filter((one) => !marks.hidden(one))
}

// Says what the agent refused; false when it did.
export async function knobTaken(change: Promise<Outcome> | undefined): Promise<boolean> {
  const done = await change
  if (done && !done.ok) setControlProblem({ text: done.problem })
  return done?.ok !== false
}

type ModelProps = Pick<AppProps, "session" | "agent" | "caps" | "provider" | "knobs" | "models" | "model">

export function useModels(
  props: ModelProps,
  deps: {
    // Whether the user sent this session something.
    sent: () => boolean
    // Puts a message that stays unsent back in the prompt.
    refill: (draft: Draft) => void
    // Whether what the prompt holds goes to the model, and not to a shell or a subagent.
    toModel: () => boolean
  },
) {
  // A pick goes to the agent only when it changed what the knobs show. One the agent turns down goes back to what the
  // session runs.
  const toModel = (id: string | null) => {
    if (id === null || !props.knobs) return
    void props.knobs.setModel(modelRef(id)).then((picked) => {
      if (picked.ok) return
      setControlProblem({ text: picked.problem })
      const running = sessionModel()
      if (running) setKnobs({ model: running })
    })
  }
  // An agent that tells its models, model and effort as events has them in the session, and the knobs show them.
  createEffect(
    on(
      () => props.session.models,
      (groups) => {
        if (groups) setModelChoices(modelChoices(groups.flatMap((group) => group.models)))
      },
    ),
  )
  const sessionModel = () => {
    const ref = props.session.model
    if (ref === undefined || ref === null) return ref
    return ref.provider === null ? ref.id : providerModelId(ref.provider, ref.id)
  }
  createEffect(
    on(sessionModel, (id) => {
      if (id !== undefined) setKnobs({ model: id })
    }),
  )
  createEffect(
    on(
      () => props.session.effort,
      (effort) => {
        if (effort !== undefined) setKnobs({ effort })
      },
    ),
  )
  const [pendingModel, setPending] = createSignal<PickerModel | null>(null)
  // The running provider's models come from its own lists, the others' from the catalog: null while one is listed.
  const [catalogs, setCatalogs] = createSignal<ReadonlyMap<AgentKindId, ModelRow[] | null>>(new Map())
  const otherProviders = () => (props.models?.added() ?? []).filter(({ id }) => id !== props.agent.id)
  const readCatalogs = () => new Map(otherProviders().map(({ id }) => [id, props.models?.listed(id) ?? null]))
  const modelGroups = (lists: ReadonlyMap<AgentKindId, ModelRow[] | null>): PickerGroup[] => {
    const own = props.provider.models()
    const running: PickerGroup = {
      provider: props.agent.id,
      name: props.agent.name,
      models: modelIds().map((id) => pickerModel(props.agent.id, id, modelRef(id), own)),
    }
    return [
      running,
      ...otherProviders().map(({ id, name }) => {
        const known = lists.get(id)
        return {
          provider: id,
          name,
          models: known ? modelChoices(known).map((one) => pickerModel(id, one.id, one.ref, known)) : null,
        }
      }),
    ]
  }
  // What `@` lists above the files: the models a subagent can run on, favorites first, then the agents.
  const mentionables = (query: string): Mentionable[] => {
    const models = props.models
    if (!models || props.caps.clientTools === "none") return []
    const lists = readCatalogs()
    const groups = modelGroups(lists)
    const names = new Map(groups.map((group) => [group.provider, group.name]))
    const all = groups.flatMap((group) => group.models ?? []).filter((one) => !isHidden(one.provider, one.ref))
    const choices = all.map((model) => ({ provider: { id: model.provider }, row: model, model }))
    // Every listed row, those the list leaves out too, since a name is looked up among them all.
    const listed = [...lists, [props.agent.id, props.provider.models()] as const].flatMap(([id, rows]) =>
      (rows ?? []).map((row) => ({ provider: { id }, row })),
    )
    const found = choices.filter(({ model }) => modelMatches(model, query))
    const favorite = ({ model }: (typeof choices)[number]) => isFavorite(model.provider, model.ref)
    const shown = [...found.filter(favorite), ...found.filter((one) => !favorite(one))].slice(0, MENTION_MODELS)
    const needle = query.trim().toLowerCase()
    return [
      ...shown.map((choice) => ({
        name: mentionName(choice, listed),
        note: [names.get(choice.model.provider), choice.model.ref.provider].filter(Boolean).join(" · "),
      })),
      ...models
        .agents()
        .filter((one) => one.name.toLowerCase().includes(needle))
        .map((one) => ({ name: one.name, note: one.description })),
    ]
  }
  const videos = () => {
    if (!deps.toModel() || pendingModel()) return false
    const now = sessionModel()
    const ref = now ? modelRef(now) : null
    return props.provider
      .models()
      .some((row) => row.videos === true && row.ref.id === ref?.id && row.ref.provider === ref.provider)
  }
  const promptProvider = createMemo((): InputProvider => ({ ...props.provider, mentionables, videos }))
  const listCatalogs = () => {
    const lists = readCatalogs()
    setCatalogs(lists)
    for (const id of lists.keys())
      void props.models
        ?.ensure(id)
        .then(() => setCatalogs((now) => new Map(now).set(id, props.models?.listed(id) ?? [])))
  }
  const currentModel = () => {
    const id = settings.model ?? props.model()
    return id === null ? null : { provider: props.agent.id, id }
  }
  // A model of the running provider switches in place; another provider's starts a new session on it, which the
  // conversation moves to as text. A message sent on a pending choice asks first, and stays in the prompt while the
  // switch is not on.
  const [choosing, setChoosing] = createSignal(false)
  const chooseModel = (model: PickerModel, first: Submission | null = null): boolean => {
    if (model.provider === props.agent.id) {
      setPending(null)
      toModel(pickModel(model.id))
      return true
    }
    const models = props.models
    if (!models || choosing() || models.busy(model.provider)) return false
    setChoosing(true)
    void models
      .agree(model.provider, model.ref, { sends: first !== null, talked: deps.sent() })
      .finally(() => setChoosing(false))
      .then((agreed) => {
        if (agreed) {
          setPending(null)
          models.start(model.provider, model.ref, first, agreed)
        } else if (first) deps.refill(first.draft)
      })
    return true
  }
  // Another provider's model waits as the pending choice until a message is sent.
  const stepModel = (step: 1 | -1) => {
    const walk = modelWalk(modelGroups(readCatalogs()))
    const now = pendingModel() ?? currentModel()
    const at = walk.findIndex((one) => now !== null && isModelOf(one, now))
    const next = walk[at === -1 ? 0 : (at + step + walk.length) % walk.length]
    if (!next) return
    if (next.provider === props.agent.id) {
      setPending(null)
      toModel(pickModel(next.id))
    } else {
      setPending(next)
      void props.models?.ensure(next.provider)
    }
  }
  // The provider the next message goes to.
  const nextAgent = (): { id: AgentKindId; name: string; shortName?: string | undefined } => {
    const model = pendingModel()
    if (!model) return props.agent
    return props.models?.added().find(({ id }) => id === model.provider) ?? { id: model.provider, name: model.provider }
  }
  // The levels of the model the session uses; `levels` leaves out the ones the agent sets from a message.
  const efforts = () => effortsOf(props.provider.models(), settings.model ?? props.model())
  const levels = () => efforts().filter((level) => level.message === undefined)
  const toEffort = (level: EffortId | null) => {
    if (level === null || !props.caps.effort) return
    void knobTaken(props.knobs?.setEffort(level)).then((taken) => {
      // Shows again what the session still runs with.
      const effort = props.session.effort
      if (!taken && effort !== undefined) setKnobs({ effort })
    })
  }
  // The Config tab saves these; the running session takes them too.
  createEffect(
    on(
      () => settings.thinking,
      (thinking) => {
        if (props.caps.thinking) void knobTaken(props.knobs?.setThinking(thinking !== "hidden"))
      },
      { defer: true },
    ),
  )
  createEffect(
    on(
      pickedMode,
      (picked) => {
        if (picked?.agent === props.agent.id && picked.mode !== null) void knobTaken(props.knobs?.setMode(picked.mode))
      },
      { defer: true },
    ),
  )

  return {
    // Another provider's model, which the next message switches to.
    pending: pendingModel,
    nextAgent,
    current: currentModel,
    // By provider, for a list on the screen; `known` reads the catalog again.
    groups: () => modelGroups(catalogs()),
    known: () => modelGroups(readCatalogs()),
    list: listCatalogs,
    choose: chooseModel,
    // A switch to another provider is being prepared, or asked about.
    choosing,
    step: stepModel,
    efforts,
    levels,
    toEffort,
    promptProvider,
  }
}
