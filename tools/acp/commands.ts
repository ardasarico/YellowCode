import type { AgentName } from "./env.ts"

// The commands each agent brings itself, as of Copilot 1.0.129, Grok 2.0.25 and fx 0.0.21. The scrubber drops every other
// one: it is a skill or a plugin of the user's.
const COPILOT = `add-dir allow-all permissions autopilot compact blame chronicle context cwd env escalate every after
  fleet index init list-dirs mcp memory model plan plugin rename research remote remove-dir reset-allowed-tools
  review rubber-duck sandbox security-review session share skills subconscious usage`
const GROK = `compact always-approve context session-info feedback deep-research workflow goal code-review
  create-skill create-workflow learn statusline builtin:loop resume-claude resume-codex`

export const builtIn: Record<AgentName, ReadonlySet<string>> = {
  copilot: new Set(COPILOT.split(/\s+/)),
  grok: new Set(GROK.split(/\s+/)),
  fx: new Set(["compact", "rename"]),
}
