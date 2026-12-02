import { existsSync } from "node:fs"
import { join } from "node:path"
import { bold, dim, done, problem, say } from "../cli-style.ts"
import { homePath } from "../paths.ts"
import { addTheme, fetchThemeList } from "./list.ts"

export const THEME_USAGE = ["       yellowcode theme add <id>", "       yellowcode theme list"].join("\n")

function fail(line: string): number {
  problem(line)
  return 1
}

async function add(id: string, folder: string): Promise<number> {
  const themes = await fetchThemeList()
  if (!themes.ok) return fail(themes.problem)
  const theme = themes.value.find((entry) => entry.id === id)
  if (!theme) return fail(`${id} is not on the theme list; see yellowcode theme list`)
  const added = await addTheme(theme, folder)
  if (!added.ok) return fail(added.problem)
  done(`${added.value === "updated" ? "Updated" : "Added"} ${bold(theme.name)}; pick it with /theme`)
  return 0
}

async function list(folder: string): Promise<number> {
  const themes = await fetchThemeList()
  if (!themes.ok) return fail(themes.problem)
  for (const { id, name, author } of themes.value)
    say(`${bold(id)}  ${name} ${dim(`by ${author}${existsSync(join(folder, `${id}.json`)) ? " · added" : ""}`)}`)
  return 0
}

export async function runThemeCommand(args: string[]): Promise<number> {
  const [command, target, ...rest] = args
  const folder = homePath("themes")
  const run =
    rest.length > 0
      ? null
      : command === "add" && target
        ? () => add(target, folder)
        : command === "list" && !target
          ? () => list(folder)
          : null
  if (!run) {
    process.stderr.write(`Usage:\n${THEME_USAGE.replaceAll("       ", "  ")}\n`)
    return 1
  }
  say()
  const code = await run()
  say()
  return code
}
