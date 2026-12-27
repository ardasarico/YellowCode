import { realpathSync } from "node:fs"
import { createSignal } from "solid-js"
import { createStore } from "solid-js/store"
import { homePath } from "../paths.ts"
import { log } from "../log/log.ts"
import { setDisabledMods, settings } from "../settings/settings.ts"
import { createModHost, type ModAgent, revokedReason } from "./host.ts"
import { autoUpdate } from "./install/auto-update.ts"
import { installAt } from "./install/install.ts"
import { type ListedMod, type ModList, onListFetched, readCachedList, refreshList } from "./install/list.ts"
import { modRunning, onModError, onModNotify } from "./registry.ts"
import { createLoadGuard, type LoadGuard } from "./load-guard.ts"
import { modOfElement } from "./mod-view.tsx"
import { linkRuntime } from "./runtime.ts"

let saying: ((id: string | null) => void) | null = null
const watched = (guard: LoadGuard): LoadGuard => ({
  ...guard,
  enter(id, version) {
    saying?.(id)
    guard.enter(id, version)
  },
  leave(id) {
    guard.leave(id)
    saying?.(null)
  },
})

export const mods = createModHost({
  folder: homePath("mods"),
  disabled: () => settings.disabledMods,
  saveDisabled: setDisabledMods,
  guard: watched(createLoadGuard(homePath("mod-loading"))),
  revoked: (id, manifest, record) => revokedReason(readCachedList()?.list.revoked ?? [], id, manifest, record),
})

onModError((mod, error) => mods.fail(mod, error))

function real(folder: string): string {
  try {
    return realpathSync(folder)
  } catch {
    return folder
  }
}

function inFolder(error: unknown, folder: string): boolean {
  const stack = error instanceof Error ? (error.stack ?? "") : ""
  return stack.includes(`${folder}/`) || stack.includes(`${real(folder)}/`)
}

// The mod's own frames in an error's stack, with paths relative to its folder and without the reload query. A mod linked
// into the mods folder has its real path there.
export function framesOf(error: { stack?: string | null }, folder: string): string[] {
  const folders = [...new Set([folder, real(folder)])].map((path) => `${path}/`)
  return (error.stack ?? "")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.startsWith("at ") && folders.some((path) => line.includes(path)))
    .map((line) => folders.reduce((rest, path) => rest.replaceAll(path, ""), line).replace(/\?v=\d+/g, ""))
}

// The mod whose files appear in the error's stack. An error without a stack, such as a thrown text, tells no more than
// whose timer it came from.
function modOfError(error: unknown): string | null {
  if (!(error instanceof Error) || !error.stack?.includes("\n")) return modRunning()
  return mods.entries.find((entry) => inFolder(error, entry.folder))?.id ?? null
}

// For errors that surface where no mod is known: a timer, a promise nobody waits for, a mouse handler, a frame that could
// not be drawn (`element` is the one that threw). Turns the mod they came from off, or answers false when they are no
// mod's.
export function blameMod(error: unknown, element?: unknown): boolean {
  const mod = modOfError(error) ?? modOfElement(element)
  if (mod === null) return false
  if (mods.entries.some((entry) => entry.id === mod && entry.status === "on")) mods.fail(mod, error)
  // What a mod that is off already left running may fail for as long as it likes.
  else log.debug(`mod ${mod}: an error after it was turned off`, error)
  return true
}

// `problem` is false for the plain "mods are off" line; `error` is a mod's notice at its error level.
export type ModNotice = { text: string; problem: boolean; error?: boolean }

const [modNotice, setModNotice] = createSignal<ModNotice | null>(null)
export { modNotice }
export const clearModNotice = () => setModNotice(null)

onModNotify((mod, text, level) => {
  const name = mods.entries.find((entry) => entry.id === mod)?.manifest?.name ?? mod
  setModNotice({ text: `${name}: ${text}`, problem: level !== "info", error: level === "error" })
})

// A revoke in a list fetched while YellowCode runs turns the mod off at once, not at the next start.
onListFetched(() => {
  const revoked = mods.applyRevoked()
  if (revoked.length === 1)
    setModNotice({ text: `Mod ${revoked[0]} was revoked and turned off · /mods`, problem: true })
  else if (revoked.length > 1)
    setModNotice({ text: `${revoked.length} mods were revoked and turned off · /mods`, problem: true })
})

// Why a mod is off, for the end of the notice line, where a narrow window cuts it; /mods has the rest.
function reasonOf(id: string | undefined): string {
  const entry = mods.entries.find((candidate) => candidate.id === id)
  const reason = entry?.error?.message.replace(/^Error: /, "") ?? entry?.problem ?? ""
  return reason === "" ? "" : `: ${reason.split("\n")[0]}`
}

// The agent the mods loaded for last, and the load of the moment; null while mods are off.
let loadedFor: ModAgent | null = null
let loading = Promise.resolve()

async function loadFor(agent: ModAgent): Promise<void> {
  loadedFor = agent
  // A mod that fails while it loads is reported for its load and for its turn-off; it counts once.
  const failed: string[] = []
  const stop = mods.onFailure(({ id }) => {
    if (!failed.includes(id)) failed.push(id)
  })
  mods.discover(agent)
  if (mods.entries.length > 0) {
    linkRuntime(mods.folder)
    // An error deep in Solid or OpenTUI still names the mod's file that led there; the default is ten calls.
    Error.stackTraceLimit = 50
  }
  await mods.loadAll()
  stop()
  if (failed.length === 1)
    setModNotice({ text: `Mod ${failed[0]} did not load, see /mods${reasonOf(failed[0])}`, problem: true })
  else if (failed.length > 1) setModNotice({ text: `${failed.length} mods did not load · /mods`, problem: true })
  for (const entry of mods.entries) log.info(`mod ${entry.id}: ${entry.status}`, entry.problem ?? undefined)
}

// Set for a run started with --no-mods, so /mods can say why it lists nothing.
let modsOff = false
export const modsAreOff = () => modsOff

// The mods turned off by failures of the moment.
const turnedOff = new Set<string>()

// `onLoading` hears which mod's code runs now, null once it came back: code that does not come back leaves nothing else
// on the screen.
export async function startMods(off: boolean, agent: ModAgent, onLoading: (id: string | null) => void): Promise<void> {
  modsOff = off
  if (off) {
    setModNotice({ text: "Mods are off (--no-mods)", problem: false })
    return
  }
  saying = onLoading
  await loadFor(agent)
  saying = null
  mods.onFailure(({ id, late }) => {
    if (!late) return
    // Mods that fail together are counted, so the notice does not name only the last one.
    turnedOff.add(id)
    const text =
      turnedOff.size === 1
        ? `Mod ${id} was turned off, see /mods${reasonOf(id)}`
        : `${turnedOff.size} mods failed and were turned off · /mods`
    setModNotice({ text, problem: true })
    setTimeout(() => turnedOff.clear(), 0)
  })
}

// A session of another agent: every mod loads again for it, with its own manifest list and what it takes.
export function modsFor(agent: ModAgent): Promise<void> {
  loading = loading
    .then(() => (loadedFor && loadedFor.id !== agent.id ? loadFor(agent) : undefined))
    .catch((error: unknown) => log.error(`mods did not load for ${agent.id}`, error))
  return loading
}

// The version each mod was updated to on disk since this start; the running copy stays the old one.
const [updatedTo, setUpdatedTo] = createStore<Record<string, string>>({})
export { updatedTo }

export function startModUpdates(off: boolean): void {
  if (off) return
  autoUpdate(mods.folder, (id, version) => {
    log.info(`mod ${id}: updated to ${version} on disk`)
    setUpdatedTo(id, version)
  }).catch((error: unknown) => log.warn("mod updates failed", error))
}

export type ModListState = { list: ModList | null; fetching: boolean; failed: boolean }

const [modList, setModList] = createSignal<ModListState>({ list: null, fetching: false, failed: false })
export { modList }

// The cached list at once, then a fresh one. The Mods tab asks for this each time it opens.
export function refreshModList(): void {
  if (modList().fetching) return
  setModList({ list: readCachedList()?.list ?? null, fetching: true, failed: false })
  const done = (list: ModList | null) =>
    setModList((state) => ({ list: list ?? state.list, fetching: false, failed: list === null }))
  refreshList()
    .then((fetched) => {
      if (!fetched.ok) log.info("mod list not fetched", fetched.problem)
      done(fetched.ok ? fetched.list : null)
    })
    .catch((error: unknown) => {
      log.warn("mod list not fetched", error)
      done(null)
    })
}

// Listed mods installed from the Mods tab since this start; they load on the next one.
const [installedNow, setInstalledNow] = createStore<Record<string, ListedMod>>({})
export { installedNow }

export async function installListed(mod: ListedMod): Promise<void> {
  const result = await installAt({ ...mod, listed: true }, mods.folder)
  if (!result.ok) throw new Error(result.problem)
  log.info(`mod ${mod.id}: installed ${result.record.version}`)
  setInstalledNow(mod.id, mod)
}
