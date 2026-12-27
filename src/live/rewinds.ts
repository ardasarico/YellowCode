// Taking the conversation, its files and its background work back to before a prompt, and forward again with /redo.
import { controlProblem, setControlProblem } from "../session/problem.ts"
import type { FileRewind } from "../rewind/rewind-files.ts"
import type { Sends } from "./send.ts"
import type { Live, View } from "./live.ts"
import { type Rewound, type RewindRecheck, rewoundTasks, onlyPaths } from "../session/rewind.ts"
import { log } from "../log/log.ts"
import type { SessionStore } from "../session/session.ts"

// The warning a rewind or /redo left; the next one replaces it, or clears it when it has nothing to say.
let rewindNotice: string | null = null

export function noticeRewind(text: string | null): void {
  if (text) setControlProblem({ text })
  else if (rewindNotice !== null && controlProblem()?.text === rewindNotice) setControlProblem(null)
  rewindNotice = text
}

export function keptNotice(kept: string[]): string | null {
  if (kept.length === 0) return null
  return kept.length === 1
    ? `1 file kept as it is: ${kept[0]}`
    : `${kept.length} files kept as they are: ${kept.join(", ")}`
}

// Sentences of one notice; with more than one, each ends with a full stop.
const sentences = (parts: (string | null)[]) => {
  const said = parts.filter((part): part is string => part !== null)
  return said.length === 0 ? null : said.length === 1 ? (said[0] ?? null) : `${said.join(". ")}.`
}

// The conversation goes back with the next send; until then the agent hides the turns the rewound prompts' tasks
// start.
function cutConversation(target: Live, rewound: Rewound): void {
  const item = target.store.state.byId[rewound.userId]
  if (item?.kind !== "user" || item.uuid === undefined) return log.warn("rewound prompt has no id; its task turns show")
  void target.agent.cut(item.uuid).then((done) => {
    if (!done.ok) log.warn("cut refused", done.problem)
  })
}

// The subagents the undone turns asked for stop, as the agent forgets them.
async function stopSubagents(target: Live, { userId }: Rewound): Promise<string | null> {
  const { items } = target.store.state
  const halted = await target.subagents.rewound(new Set(items.slice(items.indexOf(userId))))
  return halted.length > 0 ? `Stopped ${halted.join(", ")}, which /redo does not start again` : null
}

export function createRewinds(deps: {
  files: Pick<FileRewind, "refused" | "rewind" | "redo" | "adopt">
  sends: Pick<Sends, "queueRewind" | "redone">
  // Reads the part of the conversation before what is on the screen.
  loadEarlier: (shown: View) => Promise<void>
}) {
  const { sends, loadEarlier } = deps

  // Enter in the rewind dialog: the background tasks the rewound prompts started stop, their files go back, and only
  // then does the session rewind. False when the files could not be touched and nothing was rewound; the ⚠ paths and
  // files when they changed since the dialog showed them, so it asks again.
  async function rewindTo(target: Live, rewound: Rewound, seen: string[]): Promise<boolean | RewindRecheck> {
    const session = target.store
    const refused = deps.files.refused(session.state)
    if (refused) {
      noticeRewind(`Couldn't rewind the files: ${refused}`)
      return false
    }
    // What comes after it is a turn a kept task started, not one the rewind hides.
    const last = session.state.items.at(-1)
    const tasks = rewoundTasks(session.state, rewound.userId)
    cutConversation(target, rewound)
    const stops = await Promise.all(
      tasks.map((task) =>
        target.agent.tasks.stop(task.id).then((done) => {
          if (done.ok) return null
          log.warn("rewind did not stop a task", done.problem)
          return task.description || task.command || task.name
        }),
      ),
    )
    const failed = stops.filter((name): name is string => name !== null)
    // Before the files go back.
    const agentsStopped = await stopSubagents(target, rewound)
    const stoppedCount = stops.length - failed.length
    const notStopped = failed.length > 0 ? `Couldn't stop: ${failed.join(", ")}` : null
    const tasksStopped =
      stoppedCount > 0 ? `Stopped ${stoppedCount} background task${stoppedCount === 1 ? "" : "s"}` : null
    const files = await deps.files.rewind(session.state, rewound.userId, new Set(seen))
    log.info("rewind files", files.kind === "done" ? { changed: files.paths.length, kept: files.kept.length } : files)
    // The files did not go back, so the cut that already went out is taken back (a no-op on Claude). An earlier rewind
    // still pending is staged again by goBack on the next send.
    if (files.kind === "failed" || files.kind === "changed") void target.agent.undoCut()
    if (files.kind === "failed") {
      noticeRewind(sentences([`Couldn't rewind the files: ${files.reason}`, tasksStopped, agentsStopped, notStopped]))
      return false
    }
    if (files.kind === "changed") {
      noticeRewind(sentences([tasksStopped, agentsStopped, notStopped]))
      return files
    }
    session.rewind(
      files.kind === "done"
        ? { ...rewound, last, files: onlyPaths(rewound.files, files.paths) }
        : { ...rewound, last, keptFiles: true },
    )
    const untracked =
      files.kind === "untracked" && files.which
        ? `Files were not rewound: ${files.which === "later" ? "a later" : "this"} prompt was not tracked`
        : null
    const keptFiles = files.kind === "done" ? keptNotice(files.kept) : null
    noticeRewind(sentences([untracked, agentsStopped, notStopped, keptFiles]))
    return true
  }

  // The session whose files the last /redo could not bring back.
  let redoFailed: SessionStore | null = null

  // Files that cannot come back leave all as it is for another try; after that the conversation comes back without them.
  async function redoIn(target: Live): Promise<void> {
    const files = await deps.files.redo(target.store.state)
    log.info("redo files", files.kind === "done" ? { changed: files.paths.length, kept: files.kept.length } : files)
    if (files.kind === "failed" && redoFailed !== target.store) {
      redoFailed = target.store
      return noticeRewind(`Couldn't bring the files back: ${files.reason} · /redo tries again`)
    }
    redoFailed = null
    target.store.redo()
    const undone = await target.agent.undoCut()
    sends.redone()
    const notUndone = undone.ok ? null : undone.problem
    if (files.kind === "failed") noticeRewind(sentences([`Couldn't bring the files back: ${files.reason}`, notUndone]))
    else noticeRewind(sentences([files.kind === "done" ? keptNotice(files.kept) : null, notUndone]))
  }

  // A session left while rewound goes on as it was: its prompts stay hidden, and /redo works until the next send.
  function resumeRewind(target: Live, shown: View): void {
    sends
      .queueRewind(async () => {
        let rewound = await deps.files.adopt(target.store.state)
        while (rewound === "earlier" && shown.earlier() !== null) {
          // oxlint-disable-next-line no-await-in-loop -- each part tells where the next one starts
          await loadEarlier(shown)
          // oxlint-disable-next-line no-await-in-loop
          rewound = await deps.files.adopt(target.store.state)
        }
        if (rewound === null || rewound === "earlier") return
        // opencode keeps the cut itself.
        if (target.store.state.rewound?.userId !== rewound.userId) cutConversation(target, rewound)
        target.store.rewind(rewound)
      })
      .catch((error: unknown) => log.warn("rewind not taken up", String(error)))
  }

  return {
    // Enter in the rewind dialog. A message sent meanwhile waits until it is done.
    rewind(target: Live, rewound: Rewound, seen: string[]): Promise<boolean | RewindRecheck> {
      log.info("rewind", { prompts: rewound.prompts, keptFiles: rewound.keptFiles })
      if (!rewound.keptFiles) return sends.queueRewind(() => rewindTo(target, rewound, seen)).catch(() => false)
      return sends.queueRewind(async () => {
        const last = target.store.state.items.at(-1)
        cutConversation(target, rewound)
        noticeRewind(await stopSubagents(target, rewound))
        target.store.rewind({ ...rewound, last })
        return true
      })
    },
    redo(target: Live): void {
      sends
        .queueRewind(() => redoIn(target))
        .catch((error: unknown) => {
          log.error("redo failed", error)
          noticeRewind("Couldn't bring the chat back")
        })
    },
    resume: resumeRewind,
  }
}
