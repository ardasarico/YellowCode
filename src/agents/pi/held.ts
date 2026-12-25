import { realpathSync } from "node:fs"
import { log } from "../../log/log.ts"
import { foldersOf, ours, processes } from "../shared/processes.ts"

// pi names its process "pi", arguments and all.
const isPi = (args: string) => /^(\S*\/)?pi(\s|$)/.test(args)

// A pi that is not ours works in the folder. Pi keeps no session file open and says nowhere which session it has, so any
// pi there may be writing this one. False when it cannot be told.
export async function piRunsIn(folder: string): Promise<boolean> {
  const all = await processes()
  if (!all) return false
  const own = ours(all)
  const others = all.filter(({ pid, args }) => !own.has(pid) && isPi(args)).map(({ pid }) => pid)
  if (others.length === 0) return false
  try {
    const real = realpathSync(folder)
    const holds = (await foldersOf(others)).includes(real)
    if (holds) log.info("pi runs in the session's folder", { pids: others })
    return holds
  } catch {
    return false
  }
}
