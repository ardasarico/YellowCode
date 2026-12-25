import type { Capabilities } from "../../agent/capabilities.ts"
import type { Profile } from "./profile.ts"

// What both ACP agents have here so far. Each stage turns on only what it built, so the UI never offers what is not
// there yet.
const BASE: Capabilities = {
  // What waits for the turn waits here: a second prompt would replace the first.
  steer: true,
  queue: true,
  images: true,
  fileSuggestions: true,
  // Only with a no to a plan.
  askNote: true,
  ownQuestions: true,
  clientTools: "start",
  mcpServers: "start",
  ownMcpOff: false,
  pluginsOff: false,
  instructions: true,
  planSignal: "ask",
  // Where the agent cannot, both go through a new session that gets the conversation as text.
  cut: true,
  fork: true,
  restart: true,
  subagents: true,
  backgroundTasks: true,
  backgroundNow: false,
  stopTask: false,
  taskOutput: false,
  effort: true,
  extraEffort: null,
  thinking: false,
  rename: true,
  titles: "agent",
  context: "total",
  usageReport: false,
  limits: true,
  cost: false,
  heldElsewhere: { atOpen: false, live: false },
  lists: ["commands", "models", "modes"],
  mcp: { toggle: false, reconnect: false, login: false, reach: null, failNotice: false },
  skills: { toggle: false, reload: false },
  settings: false,
  features: [],
}

// An agent that writes its plan to a file asks nothing about it.
export const capsOf = (
  profile: Pick<Profile, "planFile" | "branches" | "switches" | "limitsReset" | "stopTask">,
): Capabilities => ({
  ...BASE,
  limitWait: profile.limitsReset,
  stopTask: profile.stopTask !== undefined,
  ownMcpOff: profile.switches,
  pluginsOff: profile.switches,
  heldElsewhere: { atOpen: profile.branches !== undefined, live: false },
  ...(profile.planFile ? { planSignal: "file", askNote: false } : {}),
})
