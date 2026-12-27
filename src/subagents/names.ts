// The names of the running session's subagents by id, for a question that has only the id (Claude Code asks about our
// tools itself). A session's ids start over, so the newest name stands.
const names = new Map<string, string>()

export const nameSubagent = (id: string, name: string): void => void names.set(id, name)

export function subagentLabel(id: string): string {
  const name = names.get(id)
  return name === undefined ? id : `${name} (${id})`
}
