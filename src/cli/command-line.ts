// Reads the command line once. A command that prints or manages something runs here and ends the process, loading no
// more than it needs; what is left is how the app starts.
import { isatty } from "node:tty"
import { note, problem, usage } from "../cli-style.ts"
import type { Draft } from "../input/draft.ts"
import { guardPath } from "../trust/outside.ts"
import type { Submission } from "../ui/completion.ts"
import { type AppArgs, type CommandName, parseCommandLine } from "./args.ts"

// `send` goes out once the start's questions are answered; `draft` waits in the prompt.
export type AppStart = { args: AppArgs; send: Submission | null; draft: Draft | undefined }

// A pipe still open after this long is named.
const SLOW_MS = 1000

let read: Promise<AppStart> | undefined
export const commandLine = (): Promise<AppStart> => (read ??= readCommandLine(process.argv.slice(2)))

function stop(said: string): never {
  problem(said)
  note("See yellowcode --help.")
  process.exit(1)
}

async function readCommandLine(argv: string[]): Promise<AppStart> {
  guardPath(process.cwd())
  const line = parseCommandLine(argv)
  if (line.kind === "wrong") stop(line.problem)
  if (line.kind === "help") {
    const { printHelp } = await import("./help.ts")
    printHelp()
    process.exit(0)
  }
  if (line.kind === "command") process.exit(await runCommand(line.name, line.args))
  if (line.kind === "version") process.exit(await printVersions())
  if (line.kind === "report") process.exit(await printReport())

  const { args } = line
  const { firstMessage, readPiped, takeTerminal } = await import("./piped.ts")
  let piped: string | null = null
  // Without a terminal to draw on the app does not start, so the input is left alone.
  if (args.replay === undefined && !isatty(0) && isatty(1)) {
    const slow = setTimeout(() => note("Waiting for the piped input to end · Ctrl+C stops"), SLOW_MS)
    const input = await readPiped(Bun.stdin.stream())
    clearTimeout(slow)
    if (!input.text) stop("The piped input is not text.")
    piped = input.block
    if (!takeTerminal()) stop("yellowcode needs a terminal to take your keys from.")
    if (piped !== null && args.resume?.id === null)
      stop("--resume without an id opens the list, so it takes no piped input. Give the session's id with it.")
  }
  const first = firstMessage(args.message, piped)
  return {
    args,
    send: first && "send" in first ? first.send : null,
    draft: first && "draft" in first ? first.draft : undefined,
  }
}

async function runCommand(name: CommandName, args: string[]): Promise<number> {
  const dash = args.indexOf("--")
  // What follows "--" is the command of an MCP server, with a --help of its own.
  const asked = (dash === -1 ? args : args.slice(0, dash)).some((arg) => arg === "--help" || arg === "-h")
  switch (name) {
    case "memory-server": {
      const { runMemoryServer } = await import("../memory/server.ts")
      return runMemoryServer(args[0])
    }
    case "mcp": {
      const { MCP_USAGE, runMcpCommand } = await import("../mcp/cli.ts")
      return asked ? usage(MCP_USAGE, true) : runMcpCommand(args)
    }
    case "theme": {
      const { THEME_USAGE, runThemeCommand } = await import("../theme/cli.ts")
      return asked ? usage(THEME_USAGE, true) : runThemeCommand(args)
    }
    case "update": {
      const { UPDATE_USAGE, runUpdateCommand } = await import("../update/cli.ts")
      return asked ? usage(UPDATE_USAGE, true) : runUpdateCommand(args)
    }
    case "mod": {
      const { MOD_USAGE, runModCommand } = await import("../mods/install/cli.ts")
      if (asked) return usage(MOD_USAGE, true)
      const { KNOWN_AGENTS, openingAgent } = await import("./known-agents.ts")
      const { loadSettings } = await import("../settings/settings-file.ts")
      return runModCommand(args, {
        opening: () => openingAgent(loadSettings(undefined, false).settings),
        name: (id) => KNOWN_AGENTS.find((agent) => agent.id === id)?.name ?? id,
      })
    }
    case "providers":
      break
  }
  return providers(args, asked)
}

async function providers(args: string[], asked: boolean): Promise<number> {
  if (asked || args.length > 0) return usage(["yellowcode providers"], asked)
  const [{ KNOWN_AGENTS }, { runProvidersCommand }] = await Promise.all([
    import("./known-agents.ts"),
    import("../setup/providers.ts"),
  ])
  return runProvidersCommand(KNOWN_AGENTS)
}

async function printVersions(): Promise<number> {
  const [{ KNOWN_AGENTS }, { agentVersions }, { appVersion }, { apiVersion }] = await Promise.all([
    import("./known-agents.ts"),
    import("../report.ts"),
    import("../build-info.ts"),
    import("../mods/version.ts"),
  ])
  const agents = (await agentVersions(KNOWN_AGENTS)).map(({ name, version }) => `${name} ${version ?? "not found"}`)
  process.stdout.write(`yellowcode ${appVersion} (mod API ${apiVersion})\n${agents.join("\n")}\n`)
  return 0
}

async function printReport(): Promise<number> {
  const [{ KNOWN_AGENTS, openingAgent }, facts, { loadSettings }, { CLAUDE, CLAUDE_NAME }, { CLAUDE_MODES }, trust] =
    await Promise.all([
      import("./known-agents.ts"),
      import("../report.ts"),
      import("../settings/settings-file.ts"),
      import("../agents/claude/caps.ts"),
      import("../agents/claude/lists.ts"),
      import("../mcp/trust.ts"),
    ])
  const loaded = loadSettings(undefined, false)
  const running = await openingAgent(loaded.settings)
  process.stdout.write(
    facts.reportMarkdown({
      environment: [...facts.hostFacts(await facts.agentVersions(KNOWN_AGENTS)), ...facts.terminalFacts(null)],
      settings: [
        ...facts.settingsFacts(
          loaded.settings,
          {
            id: running ?? CLAUDE,
            name: KNOWN_AGENTS.find((agent) => agent.id === running)?.name ?? CLAUDE_NAME,
            modes: running === undefined || running === CLAUDE ? CLAUDE_MODES : [],
          },
          KNOWN_AGENTS.map(({ id, name }) => ({ id, name })),
          loaded.problem,
        ),
        facts.folderFact(process.cwd()),
        facts.sharedListFact(trust.loadShared(process.cwd())),
      ],
      log: facts.logTail(50),
    }),
  )
  return 0
}
