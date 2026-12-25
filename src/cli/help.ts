import { appVersion, compiled } from "../build-info.ts"
import { accent, bold, dim, say } from "../cli-style.ts"

const row = (name: string, what: string) => say(`  ${name.padEnd(24)}${dim(what)}`)

function group(name: string, rows: [string, string][]): void {
  say()
  say(name)
  for (const [left, what] of rows) row(left, what)
}

export function printHelp(): void {
  say()
  say(`${accent("●")} ${bold("YellowCode")}  ${dim(appVersion)}`)
  say()
  say(`yellowcode [options] ["message"]`)
  group("Start", [
    ["-c, --continue", "Open this project's last session"],
    ["-r, --resume [id]", "Open the session with that id, or the list"],
    ["--model <name>", "Start on a model, by a name /model finds"],
    ["--no-mods", "Load no mods"],
    ["--skip-terminal-check", "Skip the screen about your terminal"],
  ])
  group("Commands", [
    ["providers", "Add or remove providers"],
    ["update [<version>]", "Update, or switch to a version"],
    ["mod <command>", "Install and manage mods"],
    ["theme <command>", "Add themes"],
    ["mcp <command>", "Set up shared MCP servers"],
  ])
  group("Other", [
    ["--report", "Print a summary for a bug report"],
    ["-v, --version", "Print the versions"],
    ["-h, --help", "Print this"],
  ])
  if (!compiled)
    group("From the repo", [
      ["--replay <file.jsonl>", "Play a recording"],
      ["--speed <n|instant>", "How fast it plays"],
      ["--titles", "Make session titles while it plays"],
      ["--sessions <folder>", "Read the session list from there"],
    ])
  say()
  say(`Piped input goes with the message: ${dim(`bun test 2>&1 | yellowcode "fix this"`)}`)
  say(dim("yellowcode <command> --help says what a command takes."))
  say()
}
