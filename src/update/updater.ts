import { createSignal } from "solid-js"
import { appVersion } from "../build-info.ts"
import { log } from "../log/log.ts"
import { applyUpdate, currentState, heldVersion, readState, type UpdateState } from "./apply.ts"
import type { Channel } from "./channels.ts"
import { autoUpdateOff, CHECK_EVERY, fetchChannels, lastCheck, pickUpdate } from "./check.ts"
import { installMethod, type Method, runsOnce } from "./method.ts"

const [updateNotice, setUpdateNotice] = createSignal<UpdateState | null>(null)
export { updateNotice }

export function updateText(state: UpdateState): string {
  if (state.status === "failed") return `Couldn't update to ${state.version} · ${state.command}`
  if (state.status === "available") return `${state.version} is out · ${state.command}`
  return `${state.version} ready · restart to use it`
}

const RELEASES = "github.com/ardasarico/YellowCode/releases"
export const updatedText = (version: string) => `Updated to ${version} · ${RELEASES}`
export const releasePage = (version: string) => `https://${RELEASES}/tag/v${version}`

// Homebrew has the stable formula only.
export const channelFor = (method: Method, picked: Channel): Channel => (method === "brew" ? "stable" : picked)

// A window started on the new version clears the saved state, so this one also remembers what it saw installed and
// does not install it again.
let installed: UpdateState | null = null

export async function updateOnce(method: Method, channel: Channel): Promise<UpdateState | null> {
  const channels = await fetchChannels(channel)
  // A hold and the saved state are about installed copies, which a run through npx and the like is not.
  const once = runsOnce(method)
  const release = channels ? pickUpdate(channels, channel, undefined, once ? null : heldVersion()) : null
  if (channels) log.info(`update check (${channel}): ${release ? `${release.version} found` : "up to date"}`)
  if (!release) return null
  if (once) return applyUpdate(release, method, channel)
  if (installed?.version === release.version) return installed
  const saved = readState()
  const state =
    saved?.version === release.version && saved.status === "ready" ? saved : await applyUpdate(release, method, channel)
  if (state?.status === "ready") installed = state
  return state
}

let checkNow: () => void = () => {}

// Checks again at once when the user picks another channel, so a new beta shows up without waiting for the next check.
export const channelChanged = () => checkNow()

// Checks in the background, at most once in CHECK_EVERY across starts unless the channel changed since, and installs
// what it finds; a failure shows until an update gets through or the user updates by hand.
export function startUpdater(channel: () => Channel): void {
  const method = installMethod()
  if (method === "none" || autoUpdateOff()) return
  const once = runsOnce(method)
  if (!once) setUpdateNotice(currentState(appVersion))
  let running = false
  let again = false
  const run = async () => {
    if (running) {
      again = true
      return
    }
    running = true
    try {
      const state = await updateOnce(method, channelFor(method, channel()))
      if (state) setUpdateNotice(state)
    } catch (error) {
      log.warn("update failed", error)
    } finally {
      running = false
    }
    if (again) {
      again = false
      void run()
    }
  }
  checkNow = () => void run()
  const last = lastCheck()
  // Nothing is saved for a run that installs nothing, so it asks at each start.
  const due = !once && last?.channel === channelFor(method, channel()) ? last.checkedAt + CHECK_EVERY : 0
  setTimeout(() => void run(), Math.max(0, due - Date.now())).unref()
  setInterval(() => void run(), CHECK_EVERY).unref()
}
