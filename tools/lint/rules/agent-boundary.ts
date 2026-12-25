import type { ESTree, Rule } from "@oxlint/plugins"
import { dirname, relative, resolve, sep } from "node:path"

// Each folder in src/agents/ is one agent's adapter, for nobody else; shared/ is for all of them. The rest of the app
// reaches an agent through src/agent/.
const ADAPTERS = "src/agents/"
const SHARED = "shared"

// The adapter a file is part of: undefined outside of src/agents/, "" for a file right in it.
function adapterOf(file: string): string | undefined {
  if (!file.startsWith(ADAPTERS)) return undefined
  const [folder = "", ...inside] = file.slice(ADAPTERS.length).split("/")
  return inside.length > 0 ? folder : ""
}

function allowedFiles(options: readonly unknown[]): string[] {
  const first: unknown = options[0]
  if (typeof first !== "object" || first === null || !("allow" in first) || !Array.isArray(first.allow)) return []
  return first.allow.filter((file): file is string => typeof file === "string")
}

export const agentBoundary: Rule = {
  meta: {
    type: "problem",
    messages: {
      adapter: "{{module}} belongs to an agent's adapter; reach the agent through src/agent/ instead.",
      sibling: "{{module}} belongs to another agent's adapter; what several adapters use goes in src/agents/shared/.",
    },
    schema: [
      {
        type: "object",
        properties: { allow: { type: "array", items: { type: "string" } } },
        additionalProperties: false,
      },
    ],
  },
  create(context) {
    const allow = allowedFiles(context.options)
    const inRepo = (path: string) => relative(context.cwd, path).split(sep).join("/")
    const own = adapterOf(inRepo(context.filename))
    function check(source: ESTree.StringLiteral): void {
      if (!source.value.startsWith(".")) return
      const module = inRepo(resolve(dirname(context.filename), source.value))
      const adapter = adapterOf(module)
      if (adapter === undefined || allow.includes(module)) return
      if (own === undefined) context.report({ node: source, messageId: "adapter", data: { module } })
      else if (adapter !== own && adapter !== SHARED)
        context.report({ node: source, messageId: "sibling", data: { module } })
    }

    return {
      ImportDeclaration: (node) => check(node.source),
      ExportAllDeclaration: (node) => check(node.source),
      ExportNamedDeclaration: (node) => {
        if (node.source) check(node.source)
      },
      ImportExpression: (node) => {
        if (node.source.type === "Literal" && typeof node.source.value === "string") check(node.source)
      },
      TSImportType: (node) => check(node.source),
    }
  },
}
