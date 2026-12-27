import type { ChildState } from "../subagents/children.ts"
import { plural } from "../ui/format.ts"
import { runningShellCount } from "./shells.ts"
import type { Session } from "./types.ts"
import { itemsOf } from "./walk.ts"

// An idle one holds no work, as for /fork.
const WORKING = new Set<ChildState>(["queued", "running"])

// What ends with the session, in the user's words. `children`: the subagents YellowCode runs for it.
export function stopsWith(session: Session, children: readonly { state: ChildState }[]): string[] {
  const commands = itemsOf(session, "tool").filter((tool) => tool.local && tool.status === "running").length
  const shells = runningShellCount(session)
  const agents =
    children.filter((child) => WORKING.has(child.state)).length +
    Object.values(session.tasks).filter(
      ({ kind, parentId, state }) => kind === "agent" && !parentId && state === "running",
    ).length
  return [
    ...(commands > 0 ? [`the running ! ${commands === 1 ? "command" : "commands"}`] : []),
    ...(shells > 0 ? [plural(shells, "background shell")] : []),
    ...(agents > 0 ? [plural(agents, "subagent")] : []),
  ]
}

export const inWords = (names: string[]) =>
  names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : (names[0] ?? "")
