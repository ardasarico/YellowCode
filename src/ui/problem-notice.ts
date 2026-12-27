// The one problem the notice row shows: of the settings file, or what the agent refused.
import { type Accessor, createSignal, createEffect, on } from "solid-js"
import type { ItemId } from "../session/types.ts"
import { READ_ONLY_PROBLEM, SAVE_PROBLEM, failedSaves, saveProblem } from "../settings/settings-file.ts"
import { settings, pickedMode } from "../settings/settings.ts"
import { controlProblem } from "../session/problem.ts"

// `first`: the settings file's own, from the start. `lastUser`: the newest message, which clears what is past.
export function useProblemNotice(first: string | null, lastUser: Accessor<ItemId | null>): Accessor<string | null> {
  const [settingsProblem, setSettingsProblem] = createSignal(first)
  // What the agent refused while a settings file problem was in view.
  let waiting: string | null = null
  // What the agent refused shows until the next Enter; a broken settings file stays past the Enter that leaves the
  // welcome screen (`previous` is undefined on the first run and null on that Enter).
  const refusalShown = () => settingsProblem() !== null && settingsProblem() === controlProblem()?.text
  createEffect(
    on(lastUser, (_, previous) => {
      if (previous || refusalShown()) setSettingsProblem(null)
    }),
  )
  createEffect(
    on(
      () => [
        settings.theme,
        settings.sidebar,
        settings.thinking,
        settings.sessionTitle,
        pickedMode(),
        settings.editor,
        settings.notifications,
      ],
      () => {
        waiting = null
        setSettingsProblem(null)
      },
      { defer: true },
    ),
  )
  createEffect(on(failedSaves, () => setSettingsProblem(saveProblem()), { defer: true }))
  // A problem with the settings file stays in view (it may offer the backup); what the agent refused meanwhile waits
  // until it has gone.
  const fileProblemShown = () => {
    const shown = settingsProblem()
    return shown !== null && (shown === first || shown === SAVE_PROBLEM || shown === READ_ONLY_PROBLEM)
  }
  createEffect(
    on(
      controlProblem,
      (problem, previous) => {
        if (problem && fileProblemShown()) waiting = problem.text
        else if (problem) setSettingsProblem(problem.text)
        // Taken back by the agent: the refused change came true after all.
        else if (previous && waiting === previous.text) waiting = null
        else if (previous && settingsProblem() === previous.text) setSettingsProblem(null)
      },
      { defer: true },
    ),
  )
  createEffect(
    on(settingsProblem, (shown) => {
      if (shown !== null || waiting === null) return
      const text = waiting
      waiting = null
      setSettingsProblem(text)
    }),
  )

  return settingsProblem
}
