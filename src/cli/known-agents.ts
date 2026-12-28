// Every agent YellowCode can run, and which of them a start opens. Loads no more than their detection.
import type { Detection } from "../agent/agent.ts"
import type { AgentKindId } from "../agent/ids.ts"
import { detect as detectAcp } from "../agents/acp/detect.ts"
import { COPILOT } from "../agents/acp/profiles/copilot.ts"
import { FX } from "../agents/acp/profiles/fx.ts"
import { GROK } from "../agents/acp/profiles/grok.ts"
import { CLAUDE, CLAUDE_NAME } from "../agents/claude/caps.ts"
import { detect as detectClaude } from "../agents/claude/detect.ts"
import { CODEX, CODEX_NAME } from "../agents/codex/caps.ts"
import { detect as detectCodex } from "../agents/codex/detect.ts"
import { OPENCODE, OPENCODE_NAME } from "../agents/opencode/caps.ts"
import { detect as detectOpencode } from "../agents/opencode/detect.ts"
import { PI, PI_NAME } from "../agents/pi/caps.ts"
import { detect as detectPi } from "../agents/pi/detect.ts"
import { lastOpened } from "../settings/project-last.ts"
import { pickAgent, type StoredSettings } from "../settings/settings-file.ts"

export const KNOWN_AGENTS: { id: AgentKindId; name: string; detect: () => Promise<Detection> }[] = [
  { id: CLAUDE, name: CLAUDE_NAME, detect: () => detectClaude() },
  { id: OPENCODE, name: OPENCODE_NAME, detect: () => detectOpencode() },
  { id: CODEX, name: CODEX_NAME, detect: () => detectCodex() },
  { id: PI, name: PI_NAME, detect: () => detectPi() },
  ...[COPILOT, GROK, FX].map((agent) => ({ id: agent.id, name: agent.name, detect: () => detectAcp(agent) })),
]

// The added providers in YellowCode's order; every one while none is added, which only happens with none installed.
export function addedIds(saved: StoredSettings): AgentKindId[] {
  const ids = KNOWN_AGENTS.map(({ id }) => id)
  const { providers } = saved
  return providers === undefined ? ids : ids.filter((id) => providers.includes(id))
}

// The provider last used in the project, or anywhere for a new one, while it is added.
export function lastProvider(saved: StoredSettings): AgentKindId | undefined {
  const last = lastOpened(process.cwd(), saved)?.provider
  return last !== undefined && addedIds(saved).includes(last) ? last : undefined
}

// The agent a start opens, as pickFirst finds it, without starting it.
export function openingAgent(saved: StoredSettings): Promise<AgentKindId | undefined> {
  return pickAgent(lastProvider(saved), addedIds(saved), async (id) => {
    const detection = await KNOWN_AGENTS.find((agent) => agent.id === id)?.detect()
    return detection?.installed === true && detection.blocked === null
  })
}
