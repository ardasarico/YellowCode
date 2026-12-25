// The folder an agent's shell stands in, for an agent whose asks leave it out: the shell goes on from one command to the
// next, and only a command that started says where that was. Null when it is not sure.

// Whether a command may leave the shell elsewhere: it has a word that does, or its own name is one that runs other text
// or is made up as it runs. Quotes and backslashes can stand inside a word. One too many costs a folder the next ask
// does not know, one too few would show a wrong one.
const MOVES = /(?:^|[^\w./-])(?:cd|chdir|pushd|popd)(?![\w-])/
const NAME = /(?:^|[\n;&|(){}!]|\b(?:then|do|else|if|while|until|time|builtin|command|noglob)\s)\s*(?:\w+=\S*\s+)*/
const RUNS = /(?:[$`]|\.\s|(?:eval|source|exec|alias|function|trap|setopt|shopt|z|zi|j)\s)/
const HIDES = new RegExp(NAME.source + RUNS.source)
export function mayMove(command: string): boolean {
  // A word can go on after a line's last backslash; in a comment it does not, so the lines count both ways.
  return [command, command.replace(/\\\r?\n/g, "")].some((text) => {
    const plain = text.replace(/["'\\]/g, "")
    return MOVES.test(plain) || HIDES.test(plain) || plain.includes("()")
  })
}

// `at`: where it ran, once it started. `mixed`: another one was open beside it.
type Run = { command: string; at: string | null; mixed: boolean }

export type ShellFolder = ReturnType<typeof shellFolder>

export function shellFolder(start: string | null) {
  let stands = start
  // The commands that did not end yet, oldest first.
  const open = new Map<string, Run>()
  return {
    // A command is there, and `at` once it started.
    saw(id: string, command: string, at: string | null): void {
      const known = open.get(id)
      if (!known) {
        for (const run of open.values()) run.mixed = true
        open.set(id, { command, at, mixed: open.size > 0 })
      } else Object.assign(known, { command, at: at ?? known.at })
    },
    // `done`: it ran to its end, whatever the exit code.
    ended(id: string, done: boolean): void {
      const run = open.get(id)
      open.delete(id)
      // One that was refused or failed ahead of its start.
      if (!run || (!done && run.at === null)) return
      const next = done && !mayMove(run.command) ? run.at : null
      stands = run.mixed && next !== stands ? null : next
    },
    // Where the command would run now if it names no folder. Those asked about after it wait for its answer.
    before(id: string): string | null {
      for (const [other, run] of open) {
        if (other === id) break
        if (run.at !== stands || mayMove(run.command)) return null
      }
      return stands
    },
    // A new process has a new shell.
    restart(at: string): void {
      stands = at
      open.clear()
    },
  }
}
