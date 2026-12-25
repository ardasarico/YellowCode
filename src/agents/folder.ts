// The folder a command asks to run in.
import { realpathSync } from "node:fs"
import { resolve } from "node:path"

function real(path: string): string {
  try {
    return realpathSync(path)
  } catch {
    return resolve(path)
  }
}

// The folder to name in an ask: the one the command runs in when it is not the session's, else null. A relative one
// is in the session's folder; a link reads as where it leads.
export function otherFolder(folder: unknown, session: string | null): string | null {
  if (typeof folder !== "string" || folder === "" || folder === session) return null
  if (session === null || session === "" || folder.startsWith("~")) return folder
  const path = real(resolve(session, folder))
  return path === real(session) ? null : path
}
