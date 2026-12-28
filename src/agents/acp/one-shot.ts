// One answer outside of the session: a side question (/btw), or the memory's tidy-up. It gets a process of its own in our
// own folder, where nothing of a project loads, and may neither run nor change anything: the profile starts it without
// tools, and whatever it asks for all the same is refused here, with nobody to say yes. An agent that can copy a session
// answers from a copy, which is deleted after; any other from a new session with the conversation as text, which stays
// in the agent's own list and in none of ours.
import { mkdirSync } from "node:fs"
import type { OneShotOptions } from "../../agent/agent.ts"
import { within } from "../../async.ts"
import { errorText } from "../../errors.ts"
import { log } from "../../log/log.ts"
import { RpcError } from "../shared/json-rpc.ts"
import { CANCELLED, selected } from "./asks.ts"
import { asker, connect, type Deps, ownFolder, usable, waitsFor } from "./connect.ts"
import { hasKept, type Kept, leftovers, removeKept, writeKept } from "./kept.ts"
import { MODEL, modelOf, optionsOf } from "./options.ts"
import type { Profile } from "./profile.ts"
import type { AcpClient, Handlers } from "./rpc.ts"
import { listSessions, removeSession } from "./sessions.ts"
import { type Opened, opened, permissionRequest, promptEnd, sessionUpdate } from "./wire.ts"

const LIMIT_MS = 120_000
// How long each step of clearing up may take; a quit waits for them.
const CLEAR_MS = 2500
const SECOND = 1000
// As long as a request to the agent may take.
const MAKING_MS = 60 * SECOND
const MAKING = "making-"
const OURS: Kept = { binds: null, prompts: [], hidden: true }
const NAME = "YellowCode side request"

type Answering = Profile & { oneShot: NonNullable<Profile["oneShot"]> }

export type OneShots = {
  ask: (prompt: string, cwd: string, options?: OneShotOptions) => Promise<string | null>
  // Ends the ones that still run, with their copies.
  stop: () => Promise<void>
  // Deletes the copies of a YellowCode that was killed.
  sweep: () => Promise<void>
}

// Why no message may go out for the folder: the project's own answer, or hooks above our folder, which an agent would
// run on the first message.
function refusal(profile: Answering, cwd: string): string | null {
  const gate = profile.gate(cwd)
  if (gate) return waitsFor(profile, gate)
  return profile.oneShot.hooks?.(ownFolder()) ? `${profile.shortName} would run hooks in YellowCode's own folder` : null
}

// Runs one of them in the folder; `stopped` rejects when it has to end.
async function answer(
  profile: Answering,
  deps: Deps,
  { prompt, cwd, options, limitMs }: { prompt: string; cwd: string; options: OneShotOptions; limitMs: number },
  stopped: Promise<never>,
): Promise<string | null> {
  const { from, model } = options
  const { branches } = profile
  // The conversation as it is now: the session goes on meanwhile.
  const carried = from && !branches ? options.copy?.() : undefined
  if (from && !branches && !carried) throw new Error("there is no chat to ask about")
  const folder = ownFolder()

  let over = false
  let connecting: ReturnType<typeof connect> | null = null
  let making: ReturnType<typeof make> | null = null
  let client: AcpClient | null = null
  let session: string | null = null
  let asking = false
  const texts: string[] = []
  let last = ""

  const allowed = () => {
    const why = over ? "it was stopped" : refusal(profile, cwd)
    if (why !== null) throw new Error(why)
  }

  const handlers: Handlers = {
    notification(method, params) {
      const one = method === "session/update" && session !== null ? sessionUpdate(params) : null
      if (one === null || session === null) return
      const { update, kind } = one
      if (profile.subagentOf(one.meta, one.session, session) !== null) return
      if (update?.sessionUpdate === "agent_message_chunk") {
        const { text = "" } = update.content
        const aside = profile.isAside(text)
        if (!aside) texts.push(kind === last ? (texts.pop() ?? "") + text : text)
        last = aside ? "" : kind
      } else last = kind
    },
    // Nothing gets a yes here: not YellowCode's own tools, and not what the user allowed for good.
    request(id, method, params) {
      if (method === "session/request_permission") {
        const no = permissionRequest.safeParse(params).data?.options?.find(({ kind }) => kind === "reject_once")
        client?.respond(id, no ? selected(no.optionId) : CANCELLED)
        return client !== null
      }
      const question = profile.question(method, params)
      if (question) client?.respond(id, "now" in question ? question.now : question.cancelled)
      return question !== null && client !== null
    },
    unreadable() {},
    ended() {},
  }

  // The session that answers. No list shows it from here on, and the next start finds what a crash leaves of it: it is
  // noted before the agent is asked for it, as only the reply tells its id.
  async function make(at: AcpClient): Promise<{ id: string; start: Opened | null }> {
    const once = { agent: profile.id, pid: process.pid }
    const note = `${MAKING}${crypto.randomUUID()}`
    if (branches) writeKept(note, { ...OURS, once: { ...once, making: Date.now() } })
    const start =
      from && branches ? null : opened.parse(await at.request("session/new", { cwd: folder, mcpServers: [] }))
    const id = from && branches ? await branches.copy(asker(profile, at), from.id, cwd, folder) : start?.sessionId
    if (!id) throw new Error(from ? "the session was not copied" : "no session was made")
    writeKept(id, branches ? { ...OURS, once } : OURS)
    removeKept(note)
    return { id, start }
  }

  async function run(): Promise<string | null> {
    mkdirSync(folder, { recursive: true, mode: 0o700 })
    allowed()
    await usable(profile, deps)
    allowed()
    connecting = connect(profile, deps, folder, profile.oneShot.launch(folder), handlers)
    client = (await connecting).client
    allowed()
    making = make(client)
    const { id, start } = await making
    const known = { sessionId: id }
    const has = start ?? opened.parse(await client.request("session/load", { ...known, cwd: folder, mcpServers: [] }))
    if (profile.oneShot.mode) await client.request("session/set_mode", { ...known, modeId: profile.oneShot.mode })
    if (model && modelOf(optionsOf(has)) !== model.id) await pick(client, id, model.id)
    const send = (blocks: unknown[]) => client?.request("session/prompt", { ...known, prompt: blocks }, limitMs)
    allowed()
    // It stays in the agent's own list, so it says there what it is.
    const way = branches ? null : profile.rename(NAME, id)
    if (way && "command" in way) await send([{ type: "text", text: way.command }])
    allowed()
    session = id
    const text = [carried?.textFor(0) ?? "", prompt].filter(Boolean).join("\n\n")
    const images = (carried?.images ?? []).map(({ mediaType, base64 }) => ({
      type: "image",
      mimeType: mediaType,
      data: base64,
    }))
    asking = true
    const end = promptEnd.parse(await send([{ type: "text", text }, ...images]))
    asking = false
    return end.stopReason === "end_turn" ? texts.join("\n\n").trim() || null : null
  }

  // The model of the session on screen. One the agent does not take leaves its own.
  async function pick(at: AcpClient, id: string, value: string): Promise<void> {
    const params = { sessionId: id, configId: MODEL, value }
    await at.request("session/set_config_option", params).catch((error: unknown) => {
      log.warn(`${profile.binary}: the side request keeps the agent's own model`, codeOf(error))
    })
  }

  // The copy goes, and then the process, however it went; a turn that still runs ends with them.
  async function clear(): Promise<void> {
    over = true
    if (!connecting) return
    const close = connecting.then(
      ({ client: at }) => at,
      () => null,
    )
    const at = await within(close, CLEAR_MS)
    if (at === undefined) void close.then((late) => late?.close())
    if (!at) return
    const made = making?.catch(() => null)
    const id = made && (await within(made, CLEAR_MS))?.id
    // A turn that still runs would hold up the end of the process.
    if (id && asking) at.notify("session/cancel", { sessionId: id })
    if (id && branches) {
      if (await within(branches.remove(asker(profile, at), id), CLEAR_MS)) removeKept(id)
      else log.warn(`${profile.binary}: the copy of a side request stays until the next start`)
    }
    await at.close()
  }

  try {
    return await Promise.race([run(), stopped])
  } finally {
    await clear()
  }
}

const codeOf = (error: unknown) => (error instanceof RpcError ? { code: error.code } : errorText(error))

export function createOneShots(profile: Answering, deps: Deps): OneShots {
  const running = new Map<Promise<unknown>, (why: Error) => void>()
  return {
    async ask(prompt, cwd, options = {}) {
      const limitMs = options.timeoutMs ?? LIMIT_MS
      const { promise: stopped, reject } = Promise.withResolvers<never>()
      const timer = setTimeout(() => reject(new Error("no answer in time")), limitMs)
      const answered = answer(profile, deps, { prompt, cwd, options, limitMs }, stopped)
        .catch((error: unknown) => {
          log.warn(`${profile.binary}: side request failed`, codeOf(error))
          options.failed?.(errorText(error))
          return null
        })
        .finally(() => {
          clearTimeout(timer)
          running.delete(answered)
        })
      running.set(answered, reject)
      return answered
    },
    async stop() {
      const all = [...running]
      for (const [, end] of all) end(new Error("YellowCode quits"))
      await Promise.all(all.map(([answered]) => answered))
    },
    async sweep() {
      const left = leftovers(profile.id)
      if (left.length === 0) return
      const asked = left.flatMap(({ making }) => making ?? [])
      const listed = asked.length > 0 ? await listSessions(profile, deps, ownFolder()) : []
      const unnamed = listed.filter(
        ({ ref, modified }) =>
          !hasKept(ref.id) && asked.some((at) => modified >= at - SECOND && modified < at + MAKING_MS),
      )
      const ids = [
        ...left.map(({ id }) => id).filter((id) => !id.startsWith(MAKING)),
        ...unnamed.map(({ ref }) => ref.id),
      ]
      // oxlint-disable-next-line no-await-in-loop -- one process at a time
      for (const id of ids) await removeSession(profile, deps, id)
      for (const { id } of left) if (id.startsWith(MAKING)) removeKept(id)
    },
  }
}
