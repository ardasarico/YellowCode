import { basename } from "node:path"
import type { ClientTool, RelayedCall, RelayedReply } from "../agent/agent.ts"
import { loadImage } from "../input/image-file.ts"
import { log } from "../log/log.ts"
import { oneLine } from "../session/agent-message.ts"
import { cut } from "../text.ts"
import { openInbox, type PeerAnswer, type PeerMessage, type Take } from "./inbox.ts"
import { deliver, relay } from "./outbox.ts"
import { defaultPeersDir, listPeers, openRegistry, ownSocket, type PeerState, type Registry } from "./registry.ts"
import { projectOf, sameProject } from "./project.ts"
import { freeTitle } from "./titles.ts"
import { gitDiff, type PeerContext, peerClientTools } from "./tools.ts"

export type PeerSelf = Omit<PeerState, "cwd" | "project">

export type PeerHost = {
  tools: ClientTool[]
  update(patch: Partial<PeerSelf>): void
  // The title, or one like it that no other open session of the project has.
  freeTitle(title: string): string
  // How a message goes out as this session's prompt; false when the agent cannot take one now.
  sendWith(send: (message: PeerMessage) => boolean): void
  // Holds a message for the user's approval instead of running it; false lets it run.
  holdWith(hold: (id: string, message: PeerMessage) => boolean): void
  // The user's answer to a held message.
  release(id: string, run: boolean): void
  // How the user is asked before a broadcast goes to every session on the machine.
  confirmWith(confirm: (message: string) => Promise<boolean>): void
  // Passes a tool call on to the other sessions; the answer of the one that runs its caller, else null.
  relay(call: RelayedCall, signal: AbortSignal): Promise<RelayedReply | null>
  // How a call another session passed on runs here.
  takeWith(take: Take): void
  close(): void
}

const declineText = ({ text, broadcast }: Pick<PeerMessage, "text" | "broadcast">) =>
  `The user of this session declined your ${broadcast ? "broadcast" : "message"}, so it did not run here: “${cut(oneLine(text), 200)}”. This needs no reply. Tell your user, and do not send it again unless they ask.`

// This session's place among the others: its record, its inbox, the queue of messages it holds for its next idle
// moment, and the tools its agent gets.
export async function startPeers(cwd: string, start: PeerSelf, dir = defaultPeersDir()): Promise<PeerHost> {
  const project = projectOf(cwd)
  let self = start
  let queue: PeerMessage[] = []
  let send: ((message: PeerMessage) => boolean) | null = null
  let hold: ((id: string, message: PeerMessage) => boolean) | null = null
  let confirm: ((message: string) => Promise<boolean>) | null = null
  let take: Take | null = null
  const held = new Map<string, PeerMessage>()
  // What this session sent that waits for the user of another one.
  let unanswered: PeerMessage[] = []
  // Set while a sent message has not yet made the session busy, so a second one waits for its own idle moment.
  let starting = false
  let broadcastFrom: string | null = null

  function drain(): void {
    if (self.status !== "idle" || starting || !send) return
    const next = queue[0]
    if (!next) return
    if (!send(next)) return
    queue.shift()
    starting = true
    broadcastFrom = next.broadcast ? next.from.id : null
  }

  // The message of this session's own that a report says was declined.
  function declinedOf({ from, declined }: PeerMessage): PeerMessage | undefined {
    const sent = unanswered.find((one) => one.to === from.id && one.text === declined)
    unanswered = unanswered.filter((one) => one !== sent)
    return sent
  }

  function handle(received: PeerMessage): PeerAnswer {
    // Nothing holds back news of this session's own message, so the words of it are not the other session's to choose.
    const declined = received.declined === undefined ? undefined : declinedOf(received)
    const message = declined ? { ...received, text: declineText(declined), images: [] } : received
    if (self.hidden && !declined) return { error: "hidden" }
    if (message.to !== self.session) return { error: "not-active" }
    const id = crypto.randomUUID()
    if (!declined && hold?.(id, message)) {
      held.set(id, message)
      return { ok: "held" }
    }
    const runsNow = self.status === "idle" && !starting && queue.length === 0
    queue.push(message)
    drain()
    return { ok: runsNow ? "run" : "queued" }
  }

  const inbox = await openInbox(ownSocket(dir), handle, (call, signal, claim) =>
    take ? take(call, signal, claim) : Promise.resolve(null),
  )
  let registry: Registry
  try {
    registry = openRegistry({ ...start, cwd, project }, dir)
  } catch (error) {
    inbox.close()
    throw error
  }

  const unlikeOthers = (title: string): string => {
    if (title === "") return title
    const others = listPeers(dir).filter((peer) => peer.pid !== process.pid && sameProject(peer.project, project))
    return freeTitle(
      title,
      others.map((peer) => peer.title),
    )
  }

  // The sender's agent was told that its message waits for an approval.
  function reportDeclined(message: PeerMessage): void {
    const { from } = message
    const record = listPeers(dir).find((peer) => peer.session === from.id)
    if (!record || self.session === null) return
    const report: PeerMessage = {
      from: { id: self.session, title: self.title || basename(cwd), agent: self.agent },
      to: from.id,
      broadcast: false,
      declined: message.text,
      text: declineText(message),
      images: [],
    }
    void deliver(record.socket, report).then((answer) => {
      if ("error" in answer) log.info("a decline was not reported", answer.error)
    })
  }

  const context: PeerContext = {
    self: () =>
      self.session === null
        ? null
        : { id: self.session, title: self.title || basename(cwd), agent: self.agent, cwd, project },
    peers: () => listPeers(dir),
    async deliver(record, message) {
      const answer = await deliver(record.socket, message)
      if ("ok" in answer && answer.ok === "held") unanswered.push(message)
      return answer
    },
    loadImage,
    diff: gitDiff,
    broadcastFrom: () => broadcastFrom,
    confirm: (message) => confirm?.(message) ?? Promise.resolve(false),
  }

  return {
    tools: peerClientTools(context),
    update(change) {
      const patch = change.title === undefined ? change : { ...change, title: unlikeOthers(change.title) }
      const { status: was, session: before } = self
      self = { ...self, ...patch }
      registry.update(patch)
      if (self.status === "busy") starting = false
      if (was === "busy" && self.status === "idle") broadcastFrom = null
      // What waited for a session that has ended is not the new one's to run.
      if (self.session !== before) {
        starting = false
        broadcastFrom = null
        queue = queue.filter((message) => message.to === self.session)
        unanswered = []
        for (const [id, message] of held) if (message.to !== self.session) held.delete(id)
      }
      drain()
    },
    freeTitle: unlikeOthers,
    sendWith(next) {
      send = next
      drain()
    },
    holdWith(next) {
      hold = next
    },
    confirmWith(next) {
      confirm = next
    },
    relay(call, signal) {
      const others = listPeers(dir).filter((record) => record.pid !== process.pid)
      return new Promise((resolve) => {
        let left = others.length
        if (left === 0) return resolve(null)
        for (const record of others)
          void relay(record.socket, call, signal).then((reply) => {
            left -= 1
            if (reply !== null) resolve(reply)
            else if (left === 0) resolve(null)
          })
      })
    },
    takeWith(next) {
      take = next
    },
    release(id, run) {
      const message = held.get(id)
      held.delete(id)
      if (!message || message.to !== self.session) return
      if (!run) return reportDeclined(message)
      queue.push(message)
      drain()
    },
    close() {
      inbox.close()
      registry.remove()
    },
  }
}
