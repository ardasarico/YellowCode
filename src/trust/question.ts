// Asks about the folder the app runs in, once: over the first session, which already runs with the project's own things
// off, and again on /trust. A yes starts that session anew with them on.
import type { AskReply } from "../agent/ask.ts"
import { findProjectFile, type McpFile, readMcpFile } from "../mcp/servers.ts"
import { recordTrust, trustFile, trustState } from "../mcp/trust.ts"
import type { SessionStore } from "../session/session.ts"
import { folderAsk, folderOf, foundIn } from "./ask.ts"
import { folderAnswer, folderFile, folderTrust, recordFolder, trustRoot } from "./folder.ts"

export type FolderQuestionDeps = {
  cwd: string
  // The session on the screen.
  store(): SessionStore
  // Whether the user sent that session something.
  begun(): boolean
  // A new session takes its place; false when none did.
  startAgain(): Promise<boolean>
  // The session goes on as it is, and the project's MCP servers come with the next one.
  later(): void
  // The other questions of a start, which wait for this one.
  next(store: SessionStore): void
  // What the chat says after a no when the agent cannot work here at all; null when it can.
  refusal?(): string | null
  files?: { folders: string; mcp: string }
  // How often an open question looks for an answer given in another window.
  lookMs?: number
}

const OFF = "This project's hooks, plugins, MCP servers and agent files are off · /trust changes it"
const OFF_LATER = "This project's hooks, plugins, MCP servers and agent files are off from the next session"
const ON_LATER = "This project's files are used from the next session"
const OFF_BRIEF = "This project's files are off · /trust changes it"
const OFF_LATER_BRIEF = "This project's files are off from the next session"
const YES_ELSEWHERE = "You said yes to this folder in another window, so that stays · /trust changes it"
const NOT_SAVED = "Couldn't save the answer, so nothing changed about this folder"

// `given`: when the answer there was as the question opened was given.
type Waiting = { store: SessionStore; project: McpFile | null; asked: boolean; given: string | null }

export function createFolderQuestion(deps: FolderQuestionDeps) {
  const { cwd, files = { folders: folderFile(), mcp: trustFile() } } = deps
  const waiting = new Map<string, Waiting>()
  // The sessions that started with the project's things on; another window may have answered since.
  const on = new WeakSet<SessionStore>()
  let offered = false
  // Messages held until the question that is open closes.
  let held: (() => void)[] = []
  let looking: ReturnType<typeof setInterval> | undefined

  // The answer another window saved since the question opened.
  function elsewhere({ given }: Waiting): "yes" | "no" | null {
    const answer = folderAnswer(cwd, files.folders)
    if (answer === null || answer.at === given) return null
    return answer.trusted ? "yes" : "no"
  }

  function look(): void {
    const newest = [...waiting].at(-1)
    if (!newest) return clearInterval(looking)
    const [askId, entry] = newest
    const answer = elsewhere(entry)
    if (answer !== null) void close(askId, entry, answer, true)
  }

  function open(store: SessionStore, asked: boolean, given = folderAnswer(cwd, files.folders)?.at ?? null): void {
    const root = trustRoot(cwd)
    const path = findProjectFile(cwd)
    const project = path === null ? null : readMcpFile(path)
    const ask = folderAsk(crypto.randomUUID(), root, foundIn(cwd), project)
    waiting.set(ask.id, { store, project, asked, given })
    clearInterval(looking)
    looking = setInterval(look, deps.lookMs ?? 1000)
    looking.unref()
    store.event({ type: "ask.open", ask, at: Date.now() })
  }

  const tell = (text: string, brief = text) =>
    deps.store().event({ type: "notice", level: "info", text, brief, at: Date.now() })

  // `given`: another window has saved the answer already.
  async function yes({ project }: Waiting, given: boolean): Promise<void> {
    const covered = project !== null && Object.keys(project.servers).length > 0
    const same = on.has(deps.store()) && (!covered || trustState(project, files.mcp) === "trusted")
    if (!given && !recordFolder(trustRoot(cwd), true, files.folders)) return tell(NOT_SAVED)
    if (!given && covered) recordTrust(project, true, files.mcp)
    if (same || (!deps.begun() && (await deps.startAgain()))) return
    deps.later()
    tell(ON_LATER)
  }

  async function no(given: boolean): Promise<void> {
    if (!given && !recordFolder(trustRoot(cwd), false, files.folders)) return tell(NOT_SAVED)
    const refusal = deps.refusal?.() ?? null
    if (refusal !== null) return tell(refusal)
    if (!on.has(deps.store())) return tell(OFF, OFF_BRIEF)
    if (deps.begun() || !(await deps.startAgain())) return tell(OFF_LATER, OFF_LATER_BRIEF)
    tell(OFF, OFF_BRIEF)
  }

  async function close(askId: string, entry: Waiting, option: string | null, given: boolean): Promise<void> {
    waiting.clear()
    clearInterval(looking)
    entry.store.event({
      type: "ask.close",
      id: askId,
      outcome:
        option === "yes"
          ? { status: "allowed" }
          : option === "no"
            ? { status: "denied", said: "", why: "declined", note: "" }
            : { status: "cancelled" },
      at: Date.now(),
    })
    const release = held
    held = []
    if (option === "yes") await yes(entry, given)
    // A yes given in another window a moment before stands; this session goes on without the project's things.
    else if (option === "no" && !given && elsewhere(entry) === "yes") tell(YES_ELSEWHERE)
    else if (option === "no") await no(given)
    for (const go of release) go()
    // A session that took this one's place has asked them itself.
    if (!entry.asked && deps.store() === entry.store) deps.next(entry.store)
  }

  return {
    owns: (askId: string) => folderOf(askId) !== null,
    // Every session that starts tells here whether it has the project's things. It opens the question once in the app's
    // life; false when there is nothing to ask, so the other questions can come.
    offer(store: SessionStore, trusted: boolean): boolean {
      if (trusted) on.add(store)
      // One still open in the session this one replaces is asked again here.
      const [left] = waiting.values()
      if (left) {
        open(store, left.asked, left.given)
        return !left.asked
      }
      if (offered || folderTrust(cwd, files.folders) !== "new") return false
      offered = true
      open(store, false)
      return true
    },
    // /trust
    ask(): void {
      if (waiting.size === 0) open(deps.store(), true)
    },
    // For a message that must not go out without an answer: opens the question when there is none and it is not open,
    // and resolves once it closed.
    wait(): Promise<void> {
      if (waiting.size === 0) {
        if (folderTrust(cwd, files.folders) !== "new") return Promise.resolve()
        open(deps.store(), true)
      }
      return new Promise((resolve) => held.push(resolve))
    },
    // Esc leaves it unanswered, for the next start.
    async answer(askId: string, reply: AskReply): Promise<void> {
      const entry = waiting.get(askId)
      if (entry) await close(askId, entry, reply.type === "option" ? reply.option : null, false)
    },
  }
}
