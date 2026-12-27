// The theme list, themes.json in this repo, and the themes it names. A theme is colors and no code, so the files are
// read from main and checked with the theme format instead of being pinned to a commit like a mod.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { z } from "zod"
import { parseJson } from "../json.ts"
import { homePath } from "../paths.ts"
import { BUILT_IN_THEMES } from "./built-in.ts"
import { themeEntry } from "./theme-file.ts"
import { errorText } from "../errors.ts"

const REPO = "ardasarico/YellowCode/main"

const ListedTheme = z.object({
  id: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, "must be lowercase words joined by -"),
  name: z.string().min(1),
  author: z.string().min(1),
  file: z.string().regex(/^(?!.*\.\.)[\w./-]+\.json$/, "must be a path to a .json file in the repo"),
})
export const ThemeList = z.object({ themes: z.array(ListedTheme) })

export type ListedTheme = z.output<typeof ListedTheme>
type Fetched<T> = { ok: true; value: T } | { ok: false; problem: string }

async function fetchJson(url: string, what: string): Promise<Fetched<{ text: string; value: unknown }>> {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(15_000) })
    if (!response.ok) return { ok: false, problem: `${what}: HTTP ${response.status}` }
    const text = await response.text()
    const json = parseJson(text)
    return json.ok
      ? { ok: true, value: { text, value: json.value } }
      : { ok: false, problem: `${what} is not valid JSON` }
  } catch (error) {
    return { ok: false, problem: `${what}: ${errorText(error)}` }
  }
}

const raw = (file: string) => `${process.env["YELLOWCODE_RAW"] ?? "https://raw.githubusercontent.com"}/${REPO}/${file}`

export async function fetchThemeList(): Promise<Fetched<ListedTheme[]>> {
  const fetched = await fetchJson(process.env["YELLOWCODE_THEME_LIST"] ?? raw("themes.json"), "theme list")
  if (!fetched.ok) return fetched
  const parsed = ThemeList.safeParse(fetched.value.value)
  if (parsed.success) return { ok: true, value: parsed.data.themes }
  const issue = parsed.error.issues[0]
  return { ok: false, problem: `themes.json: ${issue?.path.join(".") || "list"}: ${issue?.message ?? "invalid"}` }
}

// Saves a listed theme in the themes folder, once its file reads as a theme the user can pick. A file of that name may be
// the user's own, so one with other contents is replaced only when `replace` says so.
export async function addTheme(
  theme: ListedTheme,
  folder = homePath("themes"),
  replace: () => Promise<boolean> = () => Promise.resolve(false),
): Promise<Fetched<"added" | "updated">> {
  if (theme.id === "terminal" || BUILT_IN_THEMES.some(({ id }) => id === theme.id))
    return { ok: false, problem: `${theme.id} is a built-in theme` }
  const fetched = await fetchJson(raw(theme.file), theme.id)
  if (!fetched.ok) return fetched
  const { problem } = themeEntry(theme.id, fetched.value.value, "user")
  if (problem !== null) return { ok: false, problem: `${theme.id}: ${problem}` }
  const path = join(folder, `${theme.id}.json`)
  const had = existsSync(path)
  try {
    if (had && readFileSync(path, "utf8") !== fetched.value.text && !(await replace()))
      return { ok: false, problem: `${theme.id}.json was not replaced` }
    mkdirSync(folder, { recursive: true, mode: 0o700 })
    writeFileSync(path, fetched.value.text)
  } catch (error) {
    return { ok: false, problem: `${theme.id}: ${errorText(error)}` }
  }
  return { ok: true, value: had ? "updated" : "added" }
}
