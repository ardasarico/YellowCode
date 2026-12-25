// A process of an ACP agent: how it starts, shakes hands, and says what went wrong.
import { type Detection, SignInNeeded } from "../../agent/agent.ts"
import { appVersion } from "../../build-info.ts"
import { log } from "../../log/log.ts"
import { homePath } from "../../paths.ts"
import { RpcError } from "../shared/json-rpc.ts"
import { startFailure, stdioTransport, type Transport } from "../shared/stdio.ts"
import { blockedBy, detect, findBinary } from "./detect.ts"
import type { Ask, Launch, Profile } from "./profile.ts"
import { type AcpClient, acpClient, type Handlers } from "./rpc.ts"
import { at, initialized, metaOf, stringAt } from "./wire.ts"

const PROTOCOL = 1
const SIGNED_OUT = -32000

export type Deps = {
  detect(): Promise<Detection>
  spawn(cwd: string, launch: Launch): Transport
}

export const realDeps = (profile: Profile): Deps => ({
  detect: () => detect(profile),
  spawn(cwd, launch) {
    const binary = findBinary(profile)
    if (!binary) throw new Error(`${profile.name} is not installed`)
    return stdioTransport({
      command: [binary, ...launch.args],
      cwd,
      env: { ...process.env, ...launch.env },
      name: profile.binary,
    })
  },
})

export const signedOut = (error: unknown) => error instanceof RpcError && error.code === SIGNED_OUT
const signIn = (profile: Profile) => new SignInNeeded(`Sign in with \`${profile.signIn}\``, profile.signIn)

// The agent's own words for what went wrong, for the screen only.
export function said(profile: Profile, error: Error): string {
  if (signedOut(error)) return signIn(profile).message
  if (!(error instanceof RpcError)) return error.message
  const text = typeof error.data === "string" ? error.data : error.message.replace(`${error.method}: `, "")
  return `${profile.shortName}: ${text}`
}

export async function usable(profile: Profile, deps: Deps): Promise<string> {
  const found = await deps.detect()
  if (!found.installed) throw new Error(`${profile.name} is not installed`)
  if (found.blocked) throw new Error(`${profile.name} ${found.version} ${found.blocked}`)
  return found.version
}

export const NOTHING: Handlers = {
  notification() {},
  request: () => false,
  unreadable() {},
  ended() {},
}

// The empty folder of ours for a process that runs no session of the user's: nothing of a project is there to run.
export const ownFolder = () => homePath("acp")

type Gate = NonNullable<ReturnType<Profile["gate"]>>

export const waitsFor = (profile: Profile, gate: Gate) =>
  gate.trust === "refused"
    ? gate.refusal
    : `${profile.shortName} waits for your answer about this folder · /trust asks it`

// What keeps the agent from starting in the folder now; null when nothing does.
export function heldIn(profile: Profile, folder: string): Gate | null {
  const gate = folder === ownFolder() ? null : profile.gate(folder)
  return gate?.holds === "start" ? gate : null
}

const LISTS = "session/list"
const LOADS = new Set(["session/load", "session/resume"])

// The same for a request: each one that names a folder opens a session there, but for the list. `opensWhereMade`: a
// saved session opens in the project it is from, whatever folder the request names.
function heldBack(profile: Profile, method: string, params: unknown): string | null {
  if (method === LISTS) return null
  const folders = [at(params, "cwd"), at(params, "newCwd")].filter((folder) => typeof folder === "string")
  if (profile.opensWhereMade && LOADS.has(method)) folders.push(process.cwd())
  const gate = folders.map((folder) => heldIn(profile, folder)).find((one) => one !== null)
  return gate ? waitsFor(profile, gate) : null
}

// Every request passes here, so none can open a session in a folder that still waits, or has a no.
function guarded(profile: Profile, client: AcpClient): AcpClient {
  return {
    ...client,
    request(method, params, timeoutMs) {
      const why = heldBack(profile, method, params)
      return why === null ? client.request(method, params, timeoutMs) : Promise.reject(new Error(why))
    },
    call(method, params, done) {
      const why = heldBack(profile, method, params)
      if (why === null) client.call(method, params, done)
      else done({ ok: false, error: new Error(why) })
    },
  }
}

// A new process after the handshake. Refuses a folder that holds the agent's start.
export async function connect(
  profile: Profile,
  deps: Deps,
  cwd: string,
  launch: Launch,
  handlers: Handlers = NOTHING,
): Promise<{ client: AcpClient; meta: Record<string, unknown>; fail: (error: unknown) => Promise<unknown> }> {
  let transport: Transport
  try {
    const gate = heldIn(profile, cwd)
    if (gate) throw new Error(waitsFor(profile, gate))
    transport = deps.spawn(cwd, launch)
  } catch (error) {
    launch.done?.()
    throw error
  }
  const client = guarded(profile, acpClient(transport, profile.binary, handlers))
  void client.exited.then(() => launch.done?.())
  // What a start that went wrong throws, once the process is gone.
  const fail = async (error: unknown) => {
    const failure = signedOut(error) ? signIn(profile) : await startFailure(profile.name, client.exited, error)
    await client.close()
    return failure
  }
  try {
    const reply = initialized.safeParse(
      await client.request("initialize", {
        protocolVersion: PROTOCOL,
        clientCapabilities: profile.capabilities,
        clientInfo: { name: "yellowcode", title: "YellowCode", version: appVersion },
      }),
    )
    if (!reply.success || reply.data.protocolVersion !== PROTOCOL)
      throw new Error(`${profile.name} speaks a version of ACP that YellowCode does not know`)
    // What starts can be another version than `--version` told: Copilot picks one from its cache.
    const version = profile.version(
      reply.data.agentInfo?.version ?? stringAt(reply.data, "_meta", "agentVersion") ?? "",
    )
    const old = version === null ? null : blockedBy(profile, version)
    if (old !== null) throw new Error(`${profile.name} ${version} ${old}`)
    return { client, meta: metaOf(reply.data), fail }
  } catch (error) {
    throw await fail(error)
  }
}

// Requests that only leave something out when the agent does not answer them.
export const asker =
  (profile: Profile, client: AcpClient): Ask =>
  (method, params) =>
    client.request(method, params).catch((error: unknown) => {
      log.info(`${profile.binary}: ${method} gave nothing`, error instanceof RpcError ? { code: error.code } : "")
      return null
    })
