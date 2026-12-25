// What a start asks in a dialog, one at a time, before the other questions of a new session: a rewind that was cut off
// here, and backups that grew too large.
import { createSignal } from "solid-js"
import { log } from "../log/log.ts"
import type { Backups, Deleted, TooBig } from "../rewind/backups.ts"
import { within } from "../rewind/common.ts"
import type { FileRewind, FilesOutcome, Unfinished } from "../rewind/rewind-files.ts"

export type StartAsk =
  | { kind: "cut off"; found: Unfinished; answer(how: "put back" | "forget" | "later"): void }
  | { kind: "backups"; found: TooBig; answer(how: "keep" | "delete" | "later"): void }

// A store that opens slower than this does not hold the first message; the question then comes when it is found.
const FIND_MS = 3000

export function createStartAsks(deps: {
  // Messages wait for it, so the agent starts from files that are settled.
  hold: <T>(work: () => Promise<T>) => Promise<T>
  settled(outcome: FilesOutcome): void
  // Null when another window was at it.
  deleted: (result: Deleted | null) => void
}) {
  const [ask, setAsk] = createSignal<StartAsk | null>(null)
  let state: "waiting" | "asking" | "done" = "waiting"
  let next: (() => void) | null = null
  // The questions asked in order are answered.
  const { promise: finished, resolve: finish } = Promise.withResolvers<void>()

  const askEach = async (files: FileRewind, found: Unfinished[]) => {
    for (const one of found) {
      // oxlint-disable-next-line no-await-in-loop -- one question at a time
      const how = await new Promise<"put back" | "forget" | "later">((answer) =>
        setAsk({ kind: "cut off", found: one, answer }),
      )
      setAsk(null)
      // oxlint-disable-next-line no-await-in-loop
      if (how !== "later") deps.settled(await files.settleUnfinished(one.id, how))
    }
  }

  const cutOff = async (files: FileRewind) => {
    const finding = files.unfinished()
    const found = await within(finding, FIND_MS)
    if (found) return askEach(files, found)
    void finding
      .then(async (late) => {
        await finished
        if (late.length > 0) await askEach(files, late)
      })
      .catch((error: unknown) => log.warn("cut off rewinds not looked for", String(error)))
  }

  const tooBig = async (backups: Backups) => {
    const found = backups.tooBig()
    if (!found) return
    const how = await new Promise<"keep" | "delete" | "later">((answer) => setAsk({ kind: "backups", found, answer }))
    setAsk(null)
    if (how === "keep") backups.keep()
    // In the background: it can take a while.
    if (how === "delete")
      void backups
        .deleteOldest()
        .then(deps.deleted, (error: unknown) => log.warn("oldest backups not deleted", String(error)))
  }

  async function run(files: FileRewind, backups: Backups): Promise<void> {
    try {
      await deps.hold(() => cutOff(files))
      await tooBig(backups)
    } catch (error) {
      log.warn("start questions failed", String(error))
    } finally {
      setAsk(null)
      state = "done"
      next?.()
      next = null
      finish()
    }
  }

  let begin: (() => void) | null = null
  // Asks, once in a run, then calls `then`: the latest one given, as another session may start meanwhile.
  const offer = (then: () => void): void => {
    if (state === "done") return then()
    next = then
    if (state === "asking" || !begin) return
    state = "asking"
    begin()
  }
  return {
    ask,
    // The rewind is there to ask about; it asks once a start got to it.
    ready(files: FileRewind, backups: Backups): void {
      begin = () => void run(files, backups)
      if (state === "waiting" && next) offer(next)
    },
    offer,
  }
}
