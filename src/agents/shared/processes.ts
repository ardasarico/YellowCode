// What runs on this machine, to tell whether another program has a session.
import { readlinkSync } from "node:fs"

export type Process = { pid: number; parent: number; args: string }

// Null when the list cannot be read.
export async function processes(): Promise<Process[] | null> {
  try {
    const child = Bun.spawn(["ps", "-Aww", "-o", "pid=", "-o", "ppid=", "-o", "args="], {
      env: process.env,
      stdout: "pipe",
      stderr: "ignore",
      timeout: 2000,
    })
    const [text, code] = await Promise.all([new Response(child.stdout).text(), child.exited])
    if (code !== 0) return null
    return text.split("\n").flatMap((line) => {
      const match = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line)
      return match ? [{ pid: Number(match[1]), parent: Number(match[2]), args: match[3] ?? "" }] : []
    })
  } catch {
    return null
  }
}

// YellowCode itself and everything it started, its own claude processes among them.
export function ours(all: Process[]): Set<number> {
  const own = new Set([process.pid])
  let grew = true
  while (grew) {
    grew = false
    for (const { pid, parent } of all) {
      if (own.has(parent) && !own.has(pid)) {
        own.add(pid)
        grew = true
      }
    }
  }
  return own
}

// The folder each of these processes works in; one that cannot be read is left out.
export async function foldersOf(pids: number[]): Promise<string[]> {
  if (process.platform === "linux")
    return pids.flatMap((pid) => {
      try {
        return [readlinkSync(`/proc/${pid}/cwd`)]
      } catch {
        return []
      }
    })
  try {
    const lsof = Bun.which("lsof") ?? "/usr/sbin/lsof"
    const child = Bun.spawn([lsof, "-a", "-d", "cwd", "-Fn", "-p", pids.join(",")], {
      env: process.env,
      stdout: "pipe",
      stderr: "ignore",
      timeout: 2000,
    })
    const text = await new Response(child.stdout).text()
    return text.split("\n").flatMap((line) => (line.startsWith("n") ? [line.slice(1)] : []))
  } catch {
    return []
  }
}
