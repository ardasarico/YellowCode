// opencode's permission requests and forms as neutral asks, and the replies YellowCode sends for them.
import type {
  Ask,
  AskOption,
  AskOutcome,
  AskPreview,
  AskReply,
  FieldValue,
  FormField as NeutralField,
  QuestionPage,
} from "../../agent/ask.ts"
import type { TaskId, ToolId } from "../../agent/ids.ts"
import { otherFolder } from "../shared/folder.ts"
import { absolute, editFiles, kindOf } from "./tools.ts"
import type { Form, FormField, PermissionRequest } from "./wire/asks.ts"

const blankAsk = () => ({
  preview: null,
  writes: [],
  detail: "",
  reason: "",
  questions: null,
  plan: null,
  defaultNo: false,
  safety: false,
  by: null,
  own: null,
})

const DECISIONS = ["once", "always", "reject"] as const
type Decision = (typeof DECISIONS)[number]

// What a permission ask knows beyond the request: its call, the call's tool and input, if the stream told them, and
// the subagent that asks. `lasting: false` leaves out the always: opencode saves it for every session of the project,
// wider than a session YellowCode does not keep.
export type AskFrom = {
  call: ToolId | null
  tool: string | null
  input?: Record<string, unknown> | null
  by: TaskId | null
  directory: string
  lasting?: boolean
}

// The option ids are opencode's own decisions. A no takes a note, which opencode gives the model; without one it
// stops the turn.
export function permissionAsk(request: PermissionRequest, from: AskFrom): Ask {
  const save = from.lasting === false ? [] : (request.save ?? [])
  const name = from.tool ?? request.action
  const folder = otherFolder(from.input?.["workdir"], from.directory)
  const kind = kindOf(name)
  const writes = [kind, kindOf(request.action)].some((known) => known === "edit" || known === "write")
  // opencode saves "*" for an edit's or a write's always, which allows every edit and write in the project.
  const subject = writes && save.includes("*") ? "edits" : save.join(", ")
  const option = (id: Decision, effect: "allow" | "deny", lasts: "once" | "project") => ({
    id,
    effect,
    lasts,
    label: null,
    subject: id === "always" ? subject : null,
    note: id === "reject",
    endsTurn: false,
    mode: null,
    ...(id === "always" ? { grant: save } : {}),
  })
  return {
    ...blankAsk(),
    id: request.id,
    kind: "permission",
    call: from.call,
    tool: { name, kind, mcp: null },
    title: name,
    input: { resources: request.resources },
    target: request.resources.join("\n"),
    ...(folder ? { folder } : {}),
    preview: diffOf(request.metadata, from.directory),
    writes: writes ? request.resources.map((path) => absolute(path, from.directory)) : [],
    by: from.by,
    options: [
      option("once", "allow", "once"),
      ...(save.length > 0 ? [option("always", "allow", "project")] : []),
      option("reject", "deny", "once"),
    ],
  }
}

// An edit's ask carries its patch in the same metadata as the finished call.
function diffOf(metadata: unknown, directory: string): AskPreview | null {
  const files = editFiles(metadata, directory).flatMap((file) =>
    file.patch && file.patch.length > 0 ? [{ path: file.path, hunks: file.patch }] : [],
  )
  return files.length > 0 ? { type: "diff", files } : null
}

// The body of `POST .../permission/{id}/reply`; null for a reply a permission does not take.
export function permissionReply(reply: AskReply): { decision: Decision; message?: string } | null {
  if (reply.type === "declined") return { decision: "reject" }
  if (reply.type !== "option") return null
  const decision = DECISIONS.find((known) => known === reply.option)
  if (!decision) return null
  const note = reply.note?.trim() ?? ""
  return decision === "reject" && note ? { decision, message: note } : { decision }
}

// `note`: what the user said with a no, when YellowCode sent it.
export function permissionOutcome(reply: string, note = ""): AskOutcome {
  return reply === "reject" ? { status: "denied", said: note, why: "declined", note } : { status: "allowed" }
}

const limit = (value: number | string | undefined) => (typeof value === "number" ? value : null)

const choices = (options: { value: string; label?: string; description?: string }[]) =>
  options.map(({ value, label, description }) => ({ value, label: label ?? value, description: description ?? null }))

function control(field: FormField): NeutralField["control"] {
  if (field.type === "string")
    return field.options
      ? {
          type: "choice",
          multi: false,
          options: choices(field.options),
          custom: field.custom ?? false,
          min: null,
          max: null,
        }
      : {
          type: "text",
          format: field.format ?? null,
          minLength: field.minLength ?? null,
          maxLength: field.maxLength ?? null,
          placeholder: field.placeholder ?? null,
        }
  if (field.type === "number" || field.type === "integer")
    return { type: "number", integer: field.type === "integer", min: limit(field.minimum), max: limit(field.maximum) }
  if (field.type === "boolean") return { type: "toggle" }
  if (field.type === "multiselect")
    return {
      type: "choice",
      multi: true,
      options: choices(field.options),
      custom: field.custom ?? false,
      min: field.minItems ?? null,
      max: field.maxItems ?? null,
    }
  return { type: "link", url: field.url }
}

function defaultOf(field: FormField): NeutralField["default"] {
  if (field.type === "external" || field.default === undefined) return null
  return field.type === "number" || field.type === "integer" ? limit(field.default) : field.default
}

// A string with options is one choice and a multiselect several, each on a page filed under its field key. Fields that
// fit no page (text, number, toggle, link) are left out: the band cannot show them yet.
export function formPages(form: Form): QuestionPage[] {
  return form.fields.flatMap((field) => {
    if (field.hidden || (field.type !== "string" && field.type !== "multiselect")) return []
    const options = field.options
    if (!options) return []
    const title = field.title ?? field.key
    return [
      {
        key: field.key,
        header: title,
        question: field.description ?? title,
        multi: field.type === "multiselect",
        gallery: false,
        custom: field.custom ?? false,
        options: options.map((option) => ({
          label: option.label ?? option.value,
          description: option.description ?? null,
          preview: null,
          image: null,
        })),
      },
    ]
  })
}

// A form of choices only is question pages, as opencode's own question tool sends; any other is a form.
const paged = (form: Form) =>
  form.fields.every(
    (field) => field.hidden || ((field.type === "string" || field.type === "multiselect") && Boolean(field.options)),
  )

// opencode has no "decline": leaving a form dismisses it.
const DISMISS: AskOption = {
  id: "dismiss",
  effect: "deny",
  lasts: "once",
  label: null,
  subject: null,
  note: false,
  endsTurn: true,
  mode: null,
}

export function formAsk(form: Form): Ask {
  const pages = paged(form) ? formPages(form) : []
  const fields = form.fields
    .filter((field) => !field.hidden)
    .map((field): NeutralField => ({
      key: field.key,
      title: field.title ?? field.key,
      description: field.description ?? null,
      control: control(field),
      required: field.type !== "external" && (field.required ?? false),
      default: defaultOf(field),
      when: field.type === "external" ? [] : (field.when ?? []),
    }))
  // With nothing to fill in, the band's own no is what ends it.
  const empty = fields.every((field) => field.control.type === "link")
  return {
    ...blankAsk(),
    id: form.id,
    kind: "question",
    call: form.metadata?.tool?.id ?? null,
    tool: { name: "question", kind: "question", mcp: null },
    title: form.title,
    input: { fields: form.fields },
    target: form.title,
    options: pages.length === 0 && empty ? [DISMISS] : [],
    questions: pages.length > 0 ? { pages } : { form: { title: form.title, fields } },
  }
}

// The body of `POST .../form/{id}/reply`, keyed by field key with each option's value; "dismiss" for a reply that
// leaves the form, which opencode takes as the end of the turn. A typed answer goes as typed. Notes have no place in a
// form and are not sent.
export function formReply(form: Form, reply: AskReply): { answer: Record<string, FieldValue> } | "dismiss" {
  if (reply.type !== "answers") return "dismiss"
  // A form's values come by key, typed as its fields are.
  if (!paged(form)) return { answer: reply.answers.fields }
  const answer: Record<string, string | string[]> = {}
  for (const field of form.fields) {
    const chosen = reply.answers.values[field.key]
    if (!chosen || (field.type !== "string" && field.type !== "multiselect")) continue
    const valueOf = (label: string) =>
      field.options?.find((option) => (option.label ?? option.value) === label)?.value ?? label
    if (field.type === "multiselect") answer[field.key] = chosen.map(valueOf)
    else if (chosen[0] !== undefined) answer[field.key] = valueOf(chosen[0])
  }
  return { answer }
}
