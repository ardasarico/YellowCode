import { mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { rm } from "node:fs/promises"
import { join } from "node:path"
import { z } from "zod"
import { log } from "../log/log.ts"
import { parseJson } from "../json.ts"
import { listPeers } from "../peers/registry.ts"
import { writeJson } from "./common.ts"
import { tildePath } from "../files.ts"
import { alive } from "../process.ts"
import { freeable, isGone, isStore, pruneStore } from "./prune.ts"
import { PROJECT_FILE } from "./snapshots.ts"

// The backups of every project: once a day one window prunes them all and measures what is left. Too much is not
// deleted but asked about, at the next start, so nothing opens over what the user types.

export const BACKUP_LIMIT = 5 * 1024 ** 3
// After "keep them" the question comes back once the backups grew by this much.
const ASK_AGAIN = 1024 ** 3
const DAY_MS = 24 * 60 * 60 * 1000
// A window's start comes first.
const START_WAIT_MS = 10_000
const CHECK_MS = 60 * 60 * 1000
// A lock this old was left by a process whose id another one has now.
const LOCK_MS = 6 * 60 * 60 * 1000
// Deleting the oldest goes in this many steps at most, each measured.
const STEPS = 8
const LARGEST = 3
const FORGET_TRIES = 10

const stateFile = z.object({
  checkedAt: z.number().default(0),
  total: z.number().default(0),
  largest: z.array(z.object({ name: z.string(), size: z.number() })).default([]),
  // The size the user said to keep.
  kept: z.number().nullable().default(null),
})
type State = z.infer<typeof stateFile>

export type TooBig = { total: number; largest: State["largest"]; limit: number; again: number }

// `fits`: the backups are within the limit now. `deleted`: some went.
export type Deleted = { total: number; fits: boolean; deleted: boolean }

export type Backups = ReturnType<typeof createBackups>

type Options = {
  root: string
  // How many days backups are kept.
  days: () => number
  limit?: number
  // The ids of the sessions open in any window.
  open?: () => ReadonlySet<string>
}

const openSessions = () => new Set(listPeers().flatMap((peer) => peer.session ?? []))

export function createBackups({ root, days, limit = BACKUP_LIMIT, open = openSessions }: Options) {
  const file = join(root, "backups.json")
  const lock = join(root, "pruning")

  const read = (): State => {
    try {
      const json = parseJson(readFileSync(file, "utf8"))
      return stateFile.parse(json.ok ? json.value : {})
    } catch {
      return stateFile.parse({})
    }
  }
  const write = (patch: Partial<State>) => writeJson(file, { ...read(), ...patch })

  const stores = () => readdirSync(root).filter((name) => !isGone(name) && isStore(join(root, name)))

  const measure = async (): Promise<Map<string, number>> => {
    const names = stores()
    const sizes = new Map<string, number>()
    if (names.length === 0) return sizes
    const du = Bun.spawn(["nice", "-n", "19", "du", "-sk", "--", ...names], {
      env: process.env,
      cwd: root,
      stdin: "ignore",
      stdout: "pipe",
      stderr: "ignore",
    })
    // It ends with an error when a file goes away under it, and still says the rest.
    for (const line of (await new Response(du.stdout).text()).split("\n")) {
      const [, size, name] = /^(\d+)\s+(.+)$/.exec(line) ?? []
      if (size && name) sizes.set(name, Number(size) * 1024)
    }
    return sizes
  }

  const nameOf = (store: string) => {
    try {
      return tildePath(readFileSync(join(root, store, PROJECT_FILE), "utf8"))
    } catch {
      return store
    }
  }

  const note = async (): Promise<number> => {
    const sizes = [...(await measure())].toSorted((a, b) => b[1] - a[1])
    const total = sizes.reduce((sum, [, size]) => sum + size, 0)
    const { kept } = read()
    write({
      total,
      largest: sizes.slice(0, LARGEST).map(([store, size]) => ({ name: nameOf(store), size })),
      // Once they fit again, the next time they do not is a new question.
      kept: total > limit ? kept : null,
    })
    return total
  }

  // One window at a time; false when another one has it, or this one does already.
  let holding = false
  const locked = async (work: () => Promise<void>): Promise<boolean> => {
    mkdirSync(root, { recursive: true, mode: 0o700 })
    for (let attempt = 0; ; attempt++) {
      try {
        writeFileSync(lock, String(process.pid), { flag: "wx" })
        break
      } catch {
        if (holding || attempt > 0 || !stale(lock)) return false
        rmSync(lock, { force: true })
      }
    }
    holding = true
    try {
      await work()
      return true
    } finally {
      holding = false
      rmSync(lock, { force: true })
    }
  }

  const pruneAll = async (cutoff: number, wanted: (store: string) => boolean = () => true) => {
    const redoCutoff = Date.now() - days() * DAY_MS
    for (const store of stores()) {
      if (!wanted(store)) continue
      try {
        // oxlint-disable-next-line no-await-in-loop -- one store at a time keeps the disk free for the user
        await pruneStore(join(root, store), { cutoff, redoCutoff, open: open() })
      } catch (error) {
        log.warn("snapshots not pruned", { error: String(error) })
      }
    }
  }

  // A time to come is from a clock that was wrong.
  const checkedLately = () => {
    const age = Date.now() - read().checkedAt
    return age >= -CHECK_MS && age < DAY_MS
  }

  // Prunes and measures, unless a window did in the last day.
  const check = async (): Promise<boolean> => {
    if (checkedLately()) return false
    return locked(async () => {
      if (checkedLately()) return
      const started = Date.now()
      // Written first, so a store that fails or takes the process down does not start this over at every check.
      write({ checkedAt: started })
      // What a removal that was cut off left behind.
      for (const name of readdirSync(root))
        // oxlint-disable-next-line no-await-in-loop
        if (isGone(name)) await rm(join(root, name), { recursive: true, force: true })
      await pruneAll(started - days() * DAY_MS)
      const total = await note()
      log.info("backups checked", { ms: Date.now() - started, total })
    })
  }

  const checkQuietly = () => void check().catch((error: unknown) => log.warn("backups not checked", String(error)))

  return {
    check,

    // Checks in the background from now on, never in the way of a start.
    watch(): void {
      setTimeout(checkQuietly, START_WAIT_MS).unref()
      setInterval(checkQuietly, CHECK_MS).unref()
    },

    // What to ask at a start; null when the backups fit, or the user kept them and they did not grow much since.
    tooBig(): TooBig | null {
      const { total, largest, kept } = read()
      if (total <= limit || (kept !== null && total < kept + ASK_AGAIN)) return null
      return { total, largest, limit, again: total + ASK_AGAIN }
    },

    // Deletes the backups of a deleted session in the project's store. What another window's prune keeps it from goes with
    // the old backups.
    async forget(store: string, session: string, shared: ReadonlySet<string>): Promise<void> {
      const limits = { cutoff: -Infinity, redoCutoff: -Infinity, open: open(), deleted: { session, shared } }
      const work = async () => void (await pruneStore(store, limits))
      for (let attempt = 0; attempt < FORGET_TRIES; attempt++) {
        // oxlint-disable-next-line no-await-in-loop -- another try once the other window had time to end
        if (await locked(work)) return
        // oxlint-disable-next-line no-await-in-loop
        await Bun.sleep(1000)
      }
      log.warn("the backups of a deleted session stay until they are old")
    },

    keep(): void {
      write({ kept: read().total })
    },

    // Deletes the oldest backups of all projects until they fit; those of open sessions stay. Deletes none when it could
    // not make them fit. Null when another window is at it.
    async deleteOldest(): Promise<Deleted | null> {
      let result: Deleted = { total: 0, fits: true, deleted: false }
      const done = await locked(async () => {
        let total = await note()
        const free = new Map<string, Awaited<ReturnType<typeof freeable>>>()
        // oxlint-disable-next-line no-await-in-loop -- one store at a time, as in pruneAll
        for (const store of stores()) free.set(store, await freeable(join(root, store), open()))
        const needed = [...free.values()].reduce((sum, store) => sum + store.needed, 0)
        const all = [...free.values()].flatMap((store) => store.ages).toSorted((a, b) => a - b)
        const start = total
        for (let step = needed > limit ? STEPS + 1 : 1; step <= STEPS; step++) {
          const last = all[Math.ceil((all.length * step) / STEPS) - 1]
          if (last === undefined || total <= limit) break
          const before = total
          // oxlint-disable-next-line no-await-in-loop -- each step needs the size the one before left
          await pruneAll(last + 1, (store) => (free.get(store)?.ages[0] ?? Infinity) <= last)
          // oxlint-disable-next-line no-await-in-loop
          total = await note()
          if (total >= before) break
        }
        result = { total, fits: total <= limit, deleted: total < start }
        // Asked again only once there is more, as nothing else would come of it.
        if (!result.fits) write({ kept: total })
        log.info("oldest backups deleted", { ...result, needed })
      })
      return done ? result : null
    },
  }
}

function stale(lock: string): boolean {
  try {
    const pid = Number(readFileSync(lock, "utf8"))
    return !alive(pid) || pid === process.pid || Date.now() - statSync(lock).mtimeMs > LOCK_MS
  } catch {
    return true
  }
}
