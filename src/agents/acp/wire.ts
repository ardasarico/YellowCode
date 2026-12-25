// What YellowCode reads of ACP (JSON-RPC 2.0, protocol version 1) and of the two agents' own additions to it. Loose:
// a field that is missing or of another type reads as absent, so an agent that changes one loses that part only.
import { z } from "zod"

const text = z.string().optional().catch(undefined)
const count = z.number().optional().catch(undefined)
const record = z.record(z.string(), z.unknown())
const extra = record.optional().catch(undefined)

// The rows of a list that read; the rest is left out.
const rowsOf = <T extends z.ZodType>(row: T) =>
  z
    .array(z.unknown())
    .transform((rows) =>
      rows.flatMap((one) => {
        const read = row.safeParse(one)
        return read.success ? [read.data] : []
      }),
    )
    .optional()
    .catch(undefined)

const block = z.looseObject({ type: z.string(), text, data: text, mimeType: text })
export type Block = z.output<typeof block>

// A part of what a tool call shows: a block, or a file's old and new text.
const toolContent = z.union([
  z.looseObject({ type: z.literal("content"), content: block }),
  z.looseObject({
    type: z.literal("diff"),
    path: z.string(),
    oldText: z.string().nullish().catch(null),
    newText: z.string(),
    _meta: extra,
  }),
])
export type ToolContent = z.output<typeof toolContent>

const toolCall = z.looseObject({
  toolCallId: z.string(),
  title: text,
  kind: text,
  status: text,
  content: rowsOf(toolContent),
  locations: rowsOf(z.looseObject({ path: z.string() })),
  rawInput: z.unknown().optional(),
  rawOutput: z.unknown().optional(),
  _meta: extra,
})
export type ToolUpdate = z.output<typeof toolCall>

const chunk = z.looseObject({ content: block, messageId: text })

const selectOption = z.looseObject({
  id: z.string(),
  category: text,
  currentValue: z.unknown().optional(),
  options: rowsOf(z.looseObject({ value: z.string(), name: text, description: text.nullable() })),
})
export type ConfigOption = z.output<typeof selectOption>
const configOptions = rowsOf(selectOption)

const command = z.looseObject({
  name: z.string(),
  description: text,
  input: z.looseObject({ hint: text }).nullish().catch(null),
})
const planEntry = z.looseObject({ content: z.string(), status: text })

const update = z.discriminatedUnion("sessionUpdate", [
  chunk.extend({ sessionUpdate: z.literal("agent_message_chunk") }),
  chunk.extend({ sessionUpdate: z.literal("agent_thought_chunk") }),
  // A prompt given back as its session opens again.
  chunk.extend({ sessionUpdate: z.literal("user_message_chunk"), _meta: extra }),
  toolCall.extend({ sessionUpdate: z.literal("tool_call") }),
  toolCall.extend({ sessionUpdate: z.literal("tool_call_update") }),
  z.looseObject({ sessionUpdate: z.literal("plan"), entries: rowsOf(planEntry) }),
  z.looseObject({ sessionUpdate: z.literal("available_commands_update"), availableCommands: rowsOf(command) }),
  z.looseObject({ sessionUpdate: z.literal("current_mode_update"), currentModeId: z.string() }),
  z.looseObject({ sessionUpdate: z.literal("config_option_update"), configOptions }),
  z.looseObject({ sessionUpdate: z.literal("session_info_update"), title: text.nullable() }),
  z.looseObject({ sessionUpdate: z.literal("usage_update"), used: z.number(), size: count }),
])
export type Update = z.output<typeof update>

const envelope = z.looseObject({ sessionId: z.string(), update: z.looseObject({ _meta: extra }), _meta: extra })

export type SessionUpdate = {
  session: string
  // Null for a kind that is not read here; `kind` still names it.
  update: Update | null
  kind: string
  // What the agent adds to the update or around it.
  meta: Record<string, unknown>
}

export function sessionUpdate(params: unknown): SessionUpdate | null {
  const outer = envelope.safeParse(params)
  if (!outer.success) return null
  const { sessionId, update: raw } = outer.data
  const read = update.safeParse(raw)
  return {
    session: sessionId,
    update: read.success ? read.data : null,
    kind: typeof raw["sessionUpdate"] === "string" ? raw["sessionUpdate"] : "unknown",
    meta: { ...metaOf(raw), ...metaOf(outer.data) },
  }
}

const permissionOption = z.looseObject({ optionId: z.string(), name: text, kind: text })
export type PermissionOption = z.output<typeof permissionOption>

export const permissionRequest = z.looseObject({
  sessionId: z.string(),
  toolCall,
  options: rowsOf(permissionOption),
  _meta: extra,
})
export type PermissionRequest = z.output<typeof permissionRequest>

const modelRow = z.looseObject({ modelId: z.string(), name: text, description: text, _meta: extra })
const models = z.looseObject({ currentModelId: text, availableModels: rowsOf(modelRow) })
export type Models = z.output<typeof models>

const modeRow = z.looseObject({ id: z.string(), name: text, description: text.nullable() })
const modes = z.looseObject({ currentModeId: text, availableModes: rowsOf(modeRow) })
export type Modes = z.output<typeof modes>

export const initialized = z.looseObject({
  protocolVersion: z.number(),
  agentInfo: z.looseObject({ version: text }).optional().catch(undefined),
  _meta: extra,
})
// What a session opens with, and what a changed option answers.
export const opened = z.looseObject({
  sessionId: text,
  models: models.optional().catch(undefined),
  modes: modes.optional().catch(undefined),
  configOptions,
})
export type Opened = z.output<typeof opened>
export const modelState = (value: unknown): Models | null => models.safeParse(value).data ?? null

export const sessionList = z.looseObject({
  sessions: rowsOf(
    z.looseObject({ sessionId: z.string(), cwd: text, title: text.nullable(), updatedAt: text, _meta: extra }),
  ),
  nextCursor: text.nullable(),
})

const usage = z.looseObject({ inputTokens: count, outputTokens: count, totalTokens: count })
export const promptEnd = z.looseObject({
  stopReason: text,
  usage: usage.optional().catch(undefined),
  _meta: extra,
})
export type PromptEnd = z.output<typeof promptEnd>
// Grok counts there; ACP has a place for it by now, which Copilot uses.
export const replyUsage = (end: PromptEnd) => usage.safeParse(at(end, "_meta", "usage")).data

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

// The value under the keys, or undefined.
export const at = (value: unknown, ...keys: string[]): unknown =>
  keys.reduce<unknown>((inner, key) => (isRecord(inner) ? inner[key] : undefined), value)

// What an agent adds of its own beside what ACP names.
export function metaOf(value: unknown): Record<string, unknown> {
  const meta = at(value, "_meta")
  return isRecord(meta) ? meta : {}
}

// The rows of a list under the keys; none when there is no list.
export function listAt(value: unknown, ...keys: string[]): unknown[] {
  const found = at(value, ...keys)
  return Array.isArray(found) ? found : []
}

export function stringAt(value: unknown, ...keys: string[]): string | null {
  const found = at(value, ...keys)
  return typeof found === "string" ? found : null
}

export function numberAt(value: unknown, ...keys: string[]): number | null {
  const found = at(value, ...keys)
  return typeof found === "number" ? found : null
}
