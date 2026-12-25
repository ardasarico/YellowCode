function signalled(pid: number): "yes" | "not ours" | "gone" {
  try {
    process.kill(pid, 0)
    return "yes"
  } catch (error) {
    return error instanceof Error && "code" in error && error.code === "EPERM" ? "not ours" : "gone"
  }
}

// A process this user cannot signal belongs to someone, so it counts as running.
export const alive = (pid: number): boolean => signalled(pid) !== "gone"

// For a process this user started: a pid another user holds now was reused.
export const ownAlive = (pid: number): boolean => signalled(pid) === "yes"
