import { mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs"
import { join } from "node:path"
import { z } from "zod"
import { parseJson } from "../json.ts"
import { alive, startOf, writeJson } from "./common.ts"

// One file per session with rewinds since its last send, at <store>/rewinds/<id>.json: what /redo needs, also after a
// quit, and the snapshots pruning leaves alone for it. Written with `doing` before a restore starts and without it once
// it ended, so a restore that was cut off shows.

const point = z.object({ id: z.string(), tree: z.string(), unknown: z.array(z.string()), at: z.number() })

// The blob each path held before a restore and the one it got, null for no file.
const files = z.array(z.object({ path: z.string(), from: z.string().nullable(), to: z.string().nullable() }))

const redo = z.object({
  // The prompt the latest rewind went back to, and the newest one of the conversation then.
  prompt: z.string(),
  newest: z.string(),
  // The files the latest rewind changed, as the chat names them.
  shown: z.array(z.string()),
  done: z.array(z.object({ safety: point, after: point.nullable() })),
  // Each path with the rewind whose snapshot holds what /redo brings back, and its permissions there where noted.
  paths: z.array(z.object({ path: z.string(), source: z.number(), mode: z.number().optional() })),
  outside: z.array(
    z.object({
      path: z.string(),
      before: z.string().nullable(),
      after: z.string().nullable(),
      mode: z.number().optional(),
    }),
  ),
  // A restore that has not ended.
  doing: z
    .object({
      what: z.enum(["rewind", "redo"]),
      at: z.number(),
      files,
    })
    .nullable(),
  // Stands in for the snapshot after the latest rewind when that could not be taken: what the rewind did.
  left: files.default([]),
})

const recordFile = z.looseObject({
  id: z.string(),
  // The process that can still /redo; null once its session was left.
  pid: z.number().nullable(),
  // startOf that process.
  started: z.string().default(""),
  // The project's folder: two projects may share a store.
  root: z.string().default(""),
  sessionId: z.string().nullable().default(null),
  createdAt: z.number().default(0),
  refs: z.array(z.string()),
  blobs: z.array(z.string()),
  // Absent in a record of an older version, which only its own process could use.
  redo: redo.optional(),
})

export type RewindRecord = z.infer<typeof recordFile>
export type SavedRedo = z.infer<typeof redo>

const folder = (store: string) => join(store, "rewinds")

export function writeRecord(store: string, record: RewindRecord): void {
  mkdirSync(folder(store), { recursive: true, mode: 0o700 })
  writeJson(join(folder(store), `${record.id}.json`), record)
}

export function removeRecord(store: string, id: string): void {
  rmSync(join(folder(store), `${id}.json`), { force: true })
}

// Null stands for a record that cannot be read.
export function readRecords(store: string): (RewindRecord | null)[] {
  let names: string[]
  try {
    names = readdirSync(folder(store))
  } catch {
    return []
  }
  return names
    .filter((name) => name.endsWith(".json"))
    .map((name) => {
      try {
        const json = parseJson(readFileSync(join(folder(store), name), "utf8"))
        return json.ok ? (recordFile.safeParse(json.value).data ?? null) : null
      } catch {
        return null
      }
    })
}

// Whether the process that wrote the record still runs.
export function heldByProcess({ pid, started }: RewindRecord): boolean {
  if (pid === null || !alive(pid)) return false
  const now = started === "" ? "" : startOf(pid)
  return now === "" || now === started
}

// The records of the project a session or a start may take up: their process left them or is gone. One of our own is
// known to who asks.
export function leftRecords(store: string, root: string): (RewindRecord & { redo: SavedRedo })[] {
  return readRecords(store).flatMap((record) =>
    record?.redo && record.root === root && (record.pid === process.pid || !heldByProcess(record))
      ? [{ ...record, redo: record.redo }]
      : [],
  )
}
