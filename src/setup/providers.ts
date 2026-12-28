import type { Detection } from "../agent/agent.ts"
import type { AgentKindId } from "../agent/ids.ts"
import { changedList, loadSettings, saveChange, type StoredSettings } from "../settings/settings-file.ts"
import { askProviders, type ProviderRow } from "./providers-prompt.ts"

export type KnownProvider = { id: AgentKindId; name: string; detect: () => Promise<Detection> }

// Each provider's own install command, from its docs.
export const NO_PROVIDER = [
  "No provider is installed. Install one:",
  "  Claude Code  curl -fsSL https://claude.ai/install.sh | bash",
  "  Codex        npm install -g @openai/codex",
  "  opencode     curl -fsSL https://opencode.ai/v2/install | bash",
  "  Pi           curl -fsSL https://pi.dev/install.sh | sh",
  "  Copilot      npm install -g @github/copilot",
  "  Grok Build   curl -fsSL https://x.ai/cli/install.sh | bash",
  "  fx           curl -fsSL https://fx.sh/setup.sh | bash",
  "Sign in, then run yellowcode again.",
].join("\n")

const isTerminal = () => process.stdin.isTTY && process.stdout.isTTY

function exit(message: string, code = 1): never {
  process.stderr.write(`${message}\n`)
  process.exit(code)
}

// The installed providers, and the added ones that are not installed (so they can be kept or removed).
async function providerRows(known: KnownProvider[], added: AgentKindId[]): Promise<ProviderRow[]> {
  const found = await Promise.all(
    known.map(async (agent) => ({
      agent,
      detection: await agent.detect().catch((): Detection => ({ installed: false })),
    })),
  )
  return found.flatMap(({ agent: { id, name }, detection }): ProviderRow[] => {
    if (detection.installed) return [{ id, name, version: detection.version, blocked: detection.blocked }]
    return added.includes(id) ? [{ id, name, version: "not installed", blocked: null }] : []
  })
}

// The providers a live start uses; the first start asks. Undefined when nothing that could be added is installed, so the start fails as it would without one.
export async function settleProviders(
  settings: StoredSettings,
  known: KnownProvider[],
): Promise<AgentKindId[] | undefined> {
  if (settings.providers !== undefined) return settings.providers
  if (!isTerminal()) exit("No provider added. Run yellowcode in a terminal to pick one.")
  const rows = await providerRows(known, [])
  if (!rows.some((row) => row.blocked === null)) return undefined
  const picked = await askProviders(rows, [])
  if (picked === null) process.exit(130)
  saveChange("providers", () => picked, settings)
  return picked
}

// `yellowcode providers`: the same list, with the added ones checked.
export async function runProvidersCommand(known: KnownProvider[]): Promise<number> {
  if (!isTerminal()) exit("yellowcode providers needs a terminal; stdin and stdout must be a TTY")
  const { settings, problem } = loadSettings(undefined, false)
  if (problem !== null) exit(problem)
  const added = settings.providers ?? []
  const rows = await providerRows(known, added)
  if (!rows.some((row) => row.blocked === null)) exit(NO_PROVIDER)
  const picked = await askProviders(rows, added)
  if (picked === null) return 130
  // A window may have added or removed one while the list was open. One the list did not show stays.
  const shown = added.filter((id) => rows.some((row) => row.id === id))
  const update = (saved = added) => {
    const next = changedList(saved, shown, picked)
    if (next.length === 0) return picked
    return [...picked.filter((id) => next.includes(id)), ...next.filter((id) => !picked.includes(id))]
  }
  if (!saveChange("providers", update, settings).saved)
    exit("Couldn't save settings.json, so the providers did not change.")
  return 0
}
