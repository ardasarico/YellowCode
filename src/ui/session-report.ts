// /report: what a bug report needs of the session on the screen.
import type { AppProps } from "./app.tsx"
import type { SessionInfo } from "../session/types.ts"
import type { TerminalCapabilities } from "@opentui/core"
import { currentInfo } from "../session/lists.ts"
import {
  reportMarkdown,
  hostFacts,
  terminalFacts,
  settingsFacts,
  folderFact,
  fileRewindFact,
  sharedSessionFact,
  logTail,
} from "../report.ts"
import { settings } from "../settings/settings.ts"
import { modeLabel } from "../agent/modes.ts"
import { modelName } from "./format.ts"

type ReportProps = Pick<
  AppProps,
  "session" | "agent" | "agents" | "provider" | "lists" | "model" | "firstInfo" | "firstServers" | "shared" | "rewind"
>

const namesWithCount = (names: string[]) => (names.length > 0 ? `${names.join(", ")} (${names.length})` : null)

async function versionsOf(props: ReportProps, info: SessionInfo | null) {
  const installed = props.agents ? (props.agents.installed() ?? (await props.agents.detect())) : []
  return (props.agents?.known ?? [props.agent]).map(({ id, name }) => ({
    name,
    version:
      (id === props.agent.id ? info?.cliVersion : undefined) ??
      installed.find((choice) => choice.id === id)?.version ??
      null,
  }))
}

export async function sessionReport(
  props: ReportProps,
  { problem, terminal }: { problem: string | null; terminal: TerminalCapabilities | null },
): Promise<string> {
  const info = currentInfo(props.session, props.firstInfo ?? null)
  const servers = props.lists().mcp ?? props.firstServers ?? []
  // What the session loaded, where the provider says it; its own built-in ones are left out.
  const plugins = (info?.plugins ?? []).filter((plugin) => !plugin.source?.endsWith("@builtin"))
  const mode = props.session.permissionMode ?? props.firstInfo?.permissionMode ?? null
  return reportMarkdown({
    environment: [...hostFacts(await versionsOf(props, info)), ...terminalFacts(terminal)],
    settings: [
      ...settingsFacts(
        settings,
        { id: props.agent.id, name: props.agent.name, modes: props.provider.modes() },
        props.agents?.known ?? [props.agent],
        problem,
      ),
      folderFact(process.cwd()),
    ],
    session: [
      ["Model", modelName(settings.model ?? props.model() ?? "")],
      ["Effort", settings.effort],
      ["Permission mode", mode === null ? null : modeLabel(props.provider.modes(), mode)],
      ["Skills", String(props.provider.skills()?.length ?? 0)],
      ["Tools", info ? String(info.tools.length) : null],
      ["File rewind", fileRewindFact(props.rewind?.offReason?.())],
    ],
    extensions: [
      ["MCP", namesWithCount(servers.map((server) => server.name))],
      sharedSessionFact(props.shared?.()),
      ["Plugins", namesWithCount(plugins.map((plugin) => plugin.name))],
    ],
    log: logTail(50),
  })
}
