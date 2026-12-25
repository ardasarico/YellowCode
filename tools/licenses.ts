// The licences of the packages and tree-sitter parsers a release binary carries, gathered from a build's stage.
import { existsSync, readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { z } from "zod"
import { parseJson } from "../src/json.ts"

const Manifest = z.object({ name: z.string(), version: z.string(), license: z.unknown().optional() })
const LICENSE_FILE = /^(?:licen[cs]e|copying|notice|authors|patents|ffmpeg-source)(?:[-_.].*)?$/i

const PARSERS = "src/ui/markdown/parsers"
// OpenTUI ships its own parsers without licence files. These are the projects their grammars and queries come from,
// with their licences in parser-licenses/.
const OPENTUI_PARSERS: Record<string, string[]> = {
  javascript: ["tree-sitter-javascript"],
  markdown: ["tree-sitter-markdown", "nvim-treesitter"],
  markdown_inline: ["tree-sitter-markdown", "nvim-treesitter"],
  typescript: ["tree-sitter-typescript", "nvim-treesitter"],
  typescriptreact: ["tree-sitter-typescript", "nvim-treesitter"],
  zig: ["tree-sitter-zig", "nvim-treesitter"],
}

type Found = { name: string; version: string; license: string; texts: string[] }

function packageFolders(nodeModules: string, into: string[] = []): string[] {
  if (!existsSync(nodeModules)) return into
  for (const name of readdirSync(nodeModules)) {
    if (name.startsWith(".")) continue
    const folder = join(nodeModules, name)
    const folders = name.startsWith("@") ? readdirSync(folder).map((inner) => join(folder, inner)) : [folder]
    for (const found of folders) {
      into.push(found)
      packageFolders(join(found, "node_modules"), into)
    }
  }
  return into
}

function licenseTexts(folder: string): string[] {
  return readdirSync(folder)
    .filter((name) => LICENSE_FILE.test(name))
    .toSorted()
    .map((name) => `--- ${name}\n${readFileSync(join(folder, name), "utf8").trim()}`)
}

// Throws for a parser with no licence, so a build cannot ship one.
function parserSections(stage: string): string[] {
  const own = readdirSync(join(stage, PARSERS), { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .toSorted()
    .map((name) => {
      const texts = licenseTexts(join(stage, PARSERS, name))
      if (texts.length === 0) throw new Error(`${PARSERS}/${name} has no licence file`)
      return [`==== tree-sitter parser for ${name}`, ...texts].join("\n\n")
    })
  const shipped = readdirSync(join(stage, "node_modules/@opentui/core/assets")).toSorted()
  const sources = shipped.flatMap((name) => {
    const found = OPENTUI_PARSERS[name]
    if (!found) throw new Error(`OpenTUI ships a ${name} parser with no licence in tools/licenses.ts`)
    return found
  })
  const bundled = [...new Set(sources)].toSorted().map((source) => {
    const text = readFileSync(join(import.meta.dir, "parser-licenses", `${source}.txt`), "utf8").trim()
    return `==== ${source}, in the parsers OpenTUI ships\n\n${text}`
  })
  return [...own, ...bundled]
}

function read(folder: string): Found | null {
  let text: string
  try {
    text = readFileSync(join(folder, "package.json"), "utf8")
  } catch {
    return null
  }
  const json = parseJson(text)
  const manifest = json.ok ? Manifest.safeParse(json.value).data : undefined
  if (!manifest) return null
  return {
    name: manifest.name,
    version: manifest.version,
    license: typeof manifest.license === "string" ? manifest.license : "see the files below",
    texts: licenseTexts(folder),
  }
}

const HEADER = `YellowCode binaries include the third-party software listed below, each under its own licence.

The binary is built with Bun (MIT), which carries its own runtime and the libraries it links, among them
JavaScriptCore (LGPL-2). Their licences are listed at https://bun.com/docs/project/licensing.

YellowCode changes dist/layout.js of grok-mermaid 0.2.3 (Apache-2.0). The change is
patches/grok-mermaid@0.2.3.patch in https://github.com/ardasarico/YellowCode.
`

export function thirdPartyLicenses(stage: string): string {
  const seen = new Set<string>()
  const found = packageFolders(join(stage, "node_modules"))
    .map(read)
    .filter((entry): entry is Found => {
      if (!entry || seen.has(`${entry.name}@${entry.version}`)) return false
      seen.add(`${entry.name}@${entry.version}`)
      return true
    })
    .toSorted((a, b) => a.name.localeCompare(b.name))
  const sections = found.map(({ name, version, license, texts }) =>
    [
      `==== ${name} ${version} (${license})`,
      ...(texts.length > 0 ? texts : [`The package has no licence file; see https://www.npmjs.com/package/${name}`]),
    ].join("\n\n"),
  )
  return `${HEADER}\n${[...sections, ...parserSections(stage)].join("\n\n")}\n`
}
