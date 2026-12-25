import { chmodSync, mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs"
import { sessionsDir } from "../paths.ts"
import { join } from "node:path"
import { z } from "zod"
import { appVersion } from "../build-info.ts"
import { parseJson } from "../json.ts"
import { alive } from "../process.ts"
import { replaceFile } from "../files.ts"

const RECORD = z.object({
  pid: z.number().int(),
  session: z.string().nullable(),
  agent: z.string(),
  title: z.string(),
  cwd: z.string(),
  // The folder that decides which sessions share a project, see projectOf.
  project: z.string(),
  model: z.string(),
  status: z.enum(["busy", "idle"]),
  hidden: z.boolean(),
  socket: z.string(),
  // The app version the window runs, which the updater keeps on disk.
  version: z.string(),
})

export type PeerRecord = z.infer<typeof RECORD>
export type PeerState = Omit<PeerRecord, "pid" | "socket" | "version">
export type Registry = { readonly socket: string; update(patch: Partial<PeerState>): void; remove(): void }

export const defaultPeersDir = sessionsDir

// Only this user may read the records or reach the sockets.
function ensureDir(dir: string): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  chmodSync(dir, 0o700)
}

function removeFiles(dir: string, pid: number): void {
  rmSync(join(dir, `${pid}.json`), { force: true })
  rmSync(join(dir, `${pid}.sock`), { force: true })
}

// For a session whose socket refuses: its pid may now belong to another process, which keeps the record looking alive.
export function forgetPeer(socket: string): void {
  rmSync(socket.replace(/\.sock$/, ".json"), { force: true })
  rmSync(socket, { force: true })
}

// Where this process listens. It does so before its record is written: another window deletes a record whose socket
// refuses.
export function ownSocket(dir = defaultPeersDir()): string {
  ensureDir(dir)
  return join(dir, `${process.pid}.sock`)
}

export function openRegistry(start: PeerState, dir = defaultPeersDir()): Registry {
  const pid = process.pid
  const socket = ownSocket(dir)
  let record: PeerRecord = { ...start, pid, socket, version: appVersion }
  replaceFile(join(dir, `${pid}.json`), JSON.stringify(record))
  return {
    socket,
    update(patch) {
      record = { ...record, ...patch }
      replaceFile(join(dir, `${pid}.json`), JSON.stringify(record))
    },
    remove: () => removeFiles(dir, pid),
  }
}

// Every live record. A record whose process is gone is deleted on the way.
export function listPeers(dir = defaultPeersDir()): PeerRecord[] {
  let names: string[]
  try {
    names = readdirSync(dir).filter((name) => name.endsWith(".json"))
  } catch {
    return []
  }
  return names.flatMap((name) => {
    let text: string
    try {
      text = readFileSync(join(dir, name), "utf8")
    } catch {
      return []
    }
    const json = parseJson(text)
    const parsed = json.ok ? RECORD.safeParse(json.value) : null
    if (!parsed?.success) return []
    if (alive(parsed.data.pid)) return [parsed.data]
    removeFiles(dir, parsed.data.pid)
    return []
  })
}
