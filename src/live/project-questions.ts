// What a start asks in the chat once the folder has its answer: whether the project's MCP servers may run, and whether
// Claude Code's own memory comes in.
import type { AskId } from "../agent/ids.ts"
import { log } from "../log/log.ts"
import { askKey, type Handover, toAsk, trustAsk } from "../mcp/handover.ts"
import type { McpFile } from "../mcp/servers.ts"
import { recordTrust, type SharedList } from "../mcp/trust.ts"
import { answerImport, claudeMemoryFolder, importAsk, importCount } from "../memory/import.ts"
import type { SessionStore } from "../session/session.ts"
import type { AppAsks } from "./app-asks.ts"
import { hasMessage, type Live, type Runner } from "./live.ts"

export function createProjectQuestions(deps: {
  cwd: string
  live: () => Live
  asks: AppAsks
  // YellowCode's own memory of the project.
  memory: { folder: string; on(): boolean }
  // The shared servers a session of `runner` gets now.
  sharedFor: (runner: Runner) => Handover
  // A new session of the same agent takes the place of this one, which has no message yet; false when none did.
  startAgain: (waits: string) => Promise<boolean>
}) {
  const { asks, memory } = deps
  // The project files asked about in this run, by fingerprint, and the ask still open.
  const asked = new Set<string>()
  let trusting: { id: AskId; file: McpFile } | null = null
  let importing: AskId | null = null
  let importOffered = false

  function offerServers(store: SessionStore, shared: SharedList): void {
    // One still open in the session this one replaces is asked again here.
    if (trusting) {
      asked.delete(askKey(trusting.file))
      asks.forget(trusting.id)
    }
    const file = toAsk(shared, asked)
    if (!file) return
    asked.add(askKey(file))
    const ask = trustAsk(crypto.randomUUID(), file)
    trusting = { id: ask.id, file }
    asks.open(store, ask, (reply) => {
      trusting = null
      if (reply.type === "option") useServers(file, reply.option === "yes")
    })
  }

  // Esc leaves the file unanswered. A yes reaches the session that runs now: at once where its agent takes servers
  // mid-session, else with a new session while this one has no message yet.
  function useServers(file: McpFile, yes: boolean): void {
    recordTrust(file, yes)
    const target = deps.live()
    const next = deps.sharedFor(target.runner)
    const cap = target.runner.kind.caps.mcpServers
    if (!yes || cap === "none") return target.mcp.set(next)
    if (cap === "live") {
      target.mcp.set(next)
      void target.agent.setMcpServers(next.launches).then((done) => {
        if (!done.ok) log.warn(`${target.runner.kind.id} did not take the shared MCP servers`, done.problem)
      })
      return
    }
    if (hasMessage(target.store.state)) {
      target.mcp.later()
      const text = "The project's MCP servers start with the next session"
      return target.store.event({ type: "notice", level: "info", text, at: Date.now() })
    }
    void deps.startAgain("use the project's MCP servers")
  }

  function offerImport(store: SessionStore): void {
    // One still open in the session this one replaces is asked again here.
    if ((importOffered && importing === null) || !memory.on()) return
    const count = importCount(memory.folder, claudeMemoryFolder(deps.cwd))
    if (count === 0) return
    if (importing !== null) asks.forget(importing)
    importOffered = true
    const ask = importAsk(crypto.randomUUID(), count)
    importing = ask.id
    asks.open(store, ask, (reply) => {
      importing = null
      if (reply.type === "option") bringIn(reply.option === "yes")
    })
  }

  // Esc leaves it unanswered. A session without a message yet starts again, so its list holds what came in.
  function bringIn(yes: boolean): void {
    const copied = answerImport(memory.folder, claudeMemoryFolder(deps.cwd), yes)
    if (!yes) return
    const fresh = !hasMessage(deps.live().store.state)
    const said = `Brought in ${copied} ${copied === 1 ? "memory" : "memories"} from Claude Code`
    const tell = (text: string) =>
      deps.live().store.event({ type: "notice", level: "info", text, brief: text, at: Date.now() })
    if (copied === 0 || !fresh) return tell(copied > 0 ? `${said}; the next session has them in its list` : said)
    void deps
      .startAgain("bring in Claude Code's memory")
      .then((started) => tell(started ? said : `${said}; the next session has them in its list`))
  }

  return {
    // A claude that cleared itself goes on in the same process, so what a start asks and gives is done here: a changed
    // file's servers are taken away until the user answers.
    cleared(shared: SharedList): void {
      const target = deps.live()
      const next = deps.sharedFor(target.runner)
      if (JSON.stringify(next.launches) !== JSON.stringify(target.mcp.handover.launches)) {
        target.mcp.set(next)
        void target.agent.setMcpServers(next.launches).then((done) => {
          if (!done.ok) log.warn(`${target.runner.kind.id} did not take the shared MCP servers`, done.problem)
        })
      }
      offerServers(target.store, shared)
    },
    offer(store: SessionStore, shared: SharedList): void {
      offerServers(store, shared)
      offerImport(store)
    },
  }
}
