// What the command line asks of the first session: the session to open, the model, the message. The session and the
// message wait for the questions of the start, so no ask is ever answered by them.
import { createEffect, createRoot, untrack } from "solid-js"
import type { AgentKindId } from "../agent/ids.ts"
import type { SessionEntry } from "../agent/sessions.ts"
import { log } from "../log/log.ts"
import { importOf } from "../memory/import.ts"
import { distance } from "../cli/args.ts"
import { trustOf } from "../mcp/handover.ts"
import { modelsNamed, type PickerGroup, type PickerModel } from "../models/picker.ts"
import type { SessionStore } from "../session/session.ts"
import { setControlProblem } from "../settings/settings.ts"
import type { Session } from "../session/types.ts"
import { folderOf } from "../trust/ask.ts"
import type { Submission } from "../ui/completion.ts"
import type { Switch } from "./switch.ts"

// Whether an ask is one of the questions a start asks in the chat.
export const startQuestion = (id: string): boolean =>
  folderOf(id) !== null || trustOf(id) !== null || importOf(id) !== null

// Whether one of them is open.
export const questionOpen = (state: Session): boolean =>
  state.items.some((id) => {
    const item = state.byId[id]
    return item?.kind === "ask" && item.status === "pending" && startQuestion(item.requestId)
  })

export type FirstStart = {
  // The session of --continue or --resume <id>.
  open: SessionEntry | null
  // --resume without an id.
  list: boolean
  send: Submission | null
}

type Deps = {
  // Reactive: every question of the start is asked and answered.
  ready: () => boolean
  switcher: Pick<Switch, "after" | "open" | "typed" | "giveBack">
  // The session the agent runs.
  store: () => SessionStore
}

// Runs once, as soon as the start is through; an answer may start the session anew, which it waits for.
function whenReady({ ready, switcher }: Deps, run: () => void): void {
  createRoot((dispose) => {
    let done = false
    createEffect(() => {
      if (!ready()) return
      // After what the answer that made it ready does next.
      queueMicrotask(() =>
        switcher.after(() => {
          if (done || !untrack(ready)) return
          done = true
          dispose()
          run()
        }),
      )
    })
  })
}

export function startFirst({ open, list, send }: FirstStart, deps: Deps): void {
  if (!open && !list && !send) return
  const { switcher, store } = deps
  whenReady(deps, () => {
    if (!open) {
      if (list) switcher.typed({ text: "/resume", images: [], draft: { text: "/resume", chips: [] } })
      if (send) switcher.typed(send)
      return
    }
    const before = store()
    void switcher
      .open(open)
      .catch((error: unknown) => {
        log.error("cannot open session", error)
        setControlProblem({ text: `Cannot open the session: ${String(error)}` })
      })
      .then(() => {
        if (!send) return
        // The message was for that session; when it did not open, it waits in the prompt.
        if (store() === before) switcher.giveBack(send)
        else switcher.typed(send)
      })
  })
}

// The session --continue or --resume <id> names, out of the folder's sessions, newest first.
export function sessionNamed(entries: SessionEntry[], id: string | null): SessionEntry | { problem: string } {
  const found = id === null ? entries[0] : entries.find((entry) => entry.ref.id === id)
  if (found) return found
  if (id === null) return { problem: "This folder has no session to continue." }
  return { problem: `This folder has no session with the id ${id}. yellowcode --resume lists them.` }
}

const CLOSE = 3

const names = (model: PickerModel) =>
  [model.id, model.ref.id, model.label, `${model.ref.provider}/${model.ref.id}`].map((one) => one.toLowerCase())

// The model --model names, by the names /model finds. Of exact matches on several providers, the one of the provider
// that would open anyway.
export function modelNamed(
  groups: PickerGroup[],
  name: string,
  preferred: AgentKindId | undefined,
): PickerModel | { problem: string } {
  const needle = name.trim().toLowerCase()
  const found = modelsNamed(groups, name)
  // The full id wins over a match on the part after a provider's prefix.
  const whole = found.filter((model) => model.id.toLowerCase() === needle)
  const exact = found.every((model) => names(model).includes(needle))
  const mine = exact ? found.filter((model) => model.provider === preferred) : []
  const only = [found, whole, mine].find((some) => some.length === 1)?.[0]
  if (only) return only
  const provider = new Map(groups.map((group) => [group.provider, group.name]))
  const written = (model: PickerModel) =>
    `${model.ref.provider === null ? model.ref.id : `${model.ref.provider}/${model.ref.id}`} (${provider.get(model.provider)})`
  const list = (models: PickerModel[]) => {
    const rest = models.length - CLOSE
    return `${models.slice(0, CLOSE).map(written).join(", ")}${rest > 0 ? ` and ${rest} more` : ""}`
  }
  if (found.length > 0)
    return { problem: `${name} could be several models: ${list(found)}. Name one in full, or pick it with /model.` }
  const near = groups
    .flatMap((group) => group.models ?? [])
    .map((model) => ({ model, edits: Math.min(...names(model).map((one) => distance(needle, one))) }))
    .filter(({ edits }) => edits <= Math.max(2, Math.floor(needle.length / 3)))
    .toSorted((a, b) => a.edits - b.edits)
    .map(({ model }) => model)
  const said = near.length > 0 ? `Close: ${list(near)}.` : "/model in YellowCode lists them."
  // Such as one that is not signed in: the name may be its.
  const unread = groups.filter((group) => !group.models?.length).map((group) => group.name)
  const also = unread.length > 0 ? ` The models of ${unread.join(" and ")} could not be listed.` : ""
  return { problem: `No provider in use has a model ${name}. ${said}${also}` }
}
