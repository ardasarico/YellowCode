import { mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs"
import { dirname } from "node:path"
import { z } from "zod"
import { homePath } from "../paths.ts"
import { log } from "../log/log.ts"
import { parseJson } from "../json.ts"
import type { ModStorage } from "./api.ts"

function readValues(path: string): Record<string, unknown> {
  let text: string
  try {
    text = readFileSync(path, "utf8")
  } catch {
    return {}
  }
  const json = parseJson(text)
  const values = z.record(z.string(), z.unknown()).safeParse(json.ok ? json.value : null)
  if (values.success) return values.data
  const kept = `${path}.bad-${Date.now()}`
  try {
    renameSync(path, kept)
    log.warn(`mod data ${path} is not a JSON object, kept as ${kept} and starting empty`)
  } catch (error) {
    log.warn(`mod data ${path} is not a JSON object, starting empty`, error)
  }
  return {}
}

// Tells one state of the file from the next; every save makes a new file.
function stampOf(path: string): string {
  const stat = statSync(path, { throwIfNoEntry: false })
  return stat ? `${stat.ino} ${stat.mtimeMs}` : ""
}

export function modStorage(id: string): ModStorage {
  const path = homePath("mod-data", `${id}.json`)
  let values: Record<string, unknown> = {}
  let stamp: string | null = null
  // Read again once another YellowCode saved.
  const current = () => {
    const now = stampOf(path)
    if (now !== stamp) {
      values = readValues(path)
      stamp = now
    }
    return values
  }
  return {
    get: (key) => current()[key],
    set(key, value) {
      const next = { ...current(), [key]: value }
      const temp = `${path}.${process.pid}.tmp`
      try {
        // A value JSON cannot hold throws here and is not kept.
        const text = `${JSON.stringify(next, null, 2)}\n`
        values = next
        mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
        writeFileSync(temp, text)
        renameSync(temp, path)
        stamp = stampOf(path)
      } catch (error) {
        rmSync(temp, { force: true })
        log.warn(`cannot save the data of mod ${id}`, error)
      }
    },
  }
}

// The app keeps a mod's setting values and open sections in the same file, under keys the mod cannot use.
const APP_PREFIX = "__yellowcode."

export function readAppValue(storage: ModStorage, name: "settings" | "sections"): unknown {
  return storage.get(`${APP_PREFIX}${name}`)
}

export function writeAppValue(storage: ModStorage, name: "settings" | "sections", value: unknown): void {
  storage.set(`${APP_PREFIX}${name}`, value)
}

function checkModKey(key: string): void {
  if (key.startsWith(APP_PREFIX)) throw new Error(`storage keys starting with "${APP_PREFIX}" belong to YellowCode`)
}

// What the mod gets as mod.storage.
export function modFacingStorage(storage: ModStorage): ModStorage {
  return {
    get(key) {
      checkModKey(key)
      return storage.get(key)
    },
    set(key, value) {
      checkModKey(key)
      storage.set(key, value)
    },
  }
}
