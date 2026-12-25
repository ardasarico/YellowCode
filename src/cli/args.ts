// The words after `yellowcode`.
export const COMMANDS = ["providers", "update", "mod", "theme", "mcp", "memory-server"] as const
export type CommandName = (typeof COMMANDS)[number]

export type AppArgs = {
  continue: boolean
  // The session to open; `id` null opens the list.
  resume: { id: string | null } | null
  model: string | null
  message: string | null
  replay: string | undefined
  speed: string | undefined
  titles: boolean | undefined
  sessions: string | undefined
  "skip-terminal-check": boolean
  "no-mods": boolean
}

export type CommandLine =
  | { kind: "app"; args: AppArgs }
  | { kind: "help" }
  | { kind: "version" }
  | { kind: "report" }
  | { kind: "command"; name: CommandName; args: string[] }
  | { kind: "wrong"; problem: string }

const FLAGS = new Map([
  ["--continue", "continue"],
  ["-c", "continue"],
  ["--help", "help"],
  ["-h", "help"],
  ["--version", "version"],
  ["-v", "version"],
  ["--report", "report"],
  ["--skip-terminal-check", "skip-terminal-check"],
  ["--no-mods", "no-mods"],
  ["--titles", "titles"],
])
const VALUES = ["--model", "--replay", "--speed", "--sessions"]
const RESUME = new Set(["--resume", "-r"])

// Words someone may type for something that is written another way.
const MEANT = new Map([
  ["providers", "yellowcode providers"],
  ["update", "yellowcode update"],
  ["mod", "yellowcode mod"],
  ["theme", "yellowcode theme"],
  ["mcp", "yellowcode mcp"],
  ["help", "--help"],
  ["version", "--version"],
  ["report", "--report"],
  ["continue", "--continue"],
  ["resume", "--resume"],
])

// How many edits turn one word into the other; two letters swapped count as one.
export function distance(a: string, b: string): number {
  let before: number[] = []
  let row = Array.from({ length: b.length + 1 }, (_, j) => j)
  for (let i = 1; i <= a.length; i++) {
    const next = [i]
    for (let j = 1; j <= b.length; j++) {
      const same = a[i - 1] === b[j - 1] ? 0 : 1
      let cost = Math.min((row[j] ?? 0) + 1, (next[j - 1] ?? 0) + 1, (row[j - 1] ?? 0) + same)
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1])
        cost = Math.min(cost, (before[j - 2] ?? 0) + 1)
      next.push(cost)
    }
    before = row
    row = next
  }
  return row[b.length] ?? 0
}

// The candidate a typo of which `word` could be, or null.
function meant(word: string, candidates: Iterable<string>): string | null {
  const typed = word.toLowerCase()
  if (typed.length < 3) return null
  // Two edits only in a long word: "hello" is a message, not a mistyped "help".
  const most = typed.length < 8 ? 1 : 2
  let best: { candidate: string; edits: number } | null = null
  for (const candidate of candidates) {
    const edits = distance(typed, candidate)
    if (edits <= most && (!best || edits < best.edits)) best = { candidate, edits }
  }
  return best?.candidate ?? null
}

function unknownOption(name: string): string {
  const long = [...FLAGS.keys(), ...VALUES, "--resume"].filter((option) => option.startsWith("--"))
  const lower = name.toLowerCase()
  const near = FLAGS.has(lower)
    ? lower
    : meant(
        name.replace(/^-+/, ""),
        long.map((option) => option.slice(2)),
      )
  const said = near === null ? "" : ` Did you mean ${near.startsWith("-") ? near : `--${near}`}?`
  return `Unknown option ${name}.${said}`
}

const wrong = (problem: string): CommandLine => ({ kind: "wrong", problem })

export function parseCommandLine(argv: string[]): CommandLine {
  const command = COMMANDS.find((name) => name === argv[0])
  if (command) return { kind: "command", name: command, args: argv.slice(1) }

  const flags = new Set<string>()
  const values = new Map<string, string>()
  const words: string[] = []
  let after: string[] = []
  let resume: AppArgs["resume"] = null
  for (let at = 0; at < argv.length; at++) {
    const word = argv[at] ?? ""
    if (word === "--") {
      after = argv.slice(at + 1)
      break
    }
    if (!word.startsWith("-") || word === "-") {
      words.push(word)
      continue
    }
    const equals = word.startsWith("--") ? word.indexOf("=") : -1
    const name = equals === -1 ? word : word.slice(0, equals)
    const given = equals === -1 ? null : word.slice(equals + 1)
    const next = argv[at + 1]
    const follows = next !== undefined && !next.startsWith("-") ? next : null
    if (RESUME.has(name)) {
      resume = { id: (given ?? follows) || null }
      if (given === null && follows !== null) at++
    } else if (VALUES.includes(name)) {
      const value = given ?? follows
      if (!value) return wrong(`${name} takes a value.`)
      values.set(name, value)
      if (given === null) at++
    } else {
      const flag = FLAGS.get(name)
      if (flag === undefined || given !== null) return wrong(unknownOption(word))
      flags.add(flag)
    }
  }
  if (flags.has("help")) return { kind: "help" }

  const [first] = words
  if (first !== undefined) {
    if (COMMANDS.some((name) => name === first))
      return wrong(`${first} is a command and goes first: yellowcode ${first}`)
    const near = /\s/.test(first) ? null : meant(first, MEANT.keys())
    if (near !== null) return wrong(`Unknown command ${first}. Did you mean ${MEANT.get(near)}?`)
  }
  const texts = [...words, ...after]
  if (texts.length > 1) return wrong("A message is one argument; put it in quotes.")
  const message = texts[0]?.trim() ? (texts[0] ?? null) : null

  const args: AppArgs = {
    continue: flags.has("continue"),
    resume,
    model: values.get("--model") ?? null,
    message,
    replay: values.get("--replay"),
    speed: values.get("--speed"),
    titles: flags.has("titles") || undefined,
    sessions: values.get("--sessions"),
    "skip-terminal-check": flags.has("skip-terminal-check"),
    "no-mods": flags.has("no-mods"),
  }
  const opens = [
    args.continue && "--continue",
    args.resume && "--resume",
    args.model !== null && "--model",
    args.message !== null && "message",
  ].filter((one) => typeof one === "string")

  for (const kind of ["version", "report"] as const) {
    if (!flags.has(kind)) continue
    if (opens.length > 0 || args.replay !== undefined)
      return wrong(`--${kind} only prints, so it takes no message and opens nothing.`)
    return { kind }
  }
  if (args.replay !== undefined && opens.length > 0)
    return wrong(`--replay plays a recording, so it takes no ${opens[0]}.`)
  if (args.replay === undefined) {
    const lone = (["speed", "titles", "sessions"] as const).find((name) => args[name] !== undefined)
    if (lone) return wrong(`--${lone} only works with --replay.`)
  }
  if (args.continue && args.resume) return wrong("Use --continue or --resume, not both.")
  if (args.resume?.id === null && (message !== null || args.model !== null)) {
    const what = message !== null ? "message" : "--model"
    return wrong(`--resume without an id opens the list, so it takes no ${what}. Give the session's id with it.`)
  }
  return { kind: "app", args }
}
