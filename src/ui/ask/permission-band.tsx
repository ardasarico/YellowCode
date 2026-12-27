import { infoStringToFiletype, type InputRenderable, TextAttributes } from "@opentui/core"
import { useKeyboard } from "@opentui/solid"
import { basename, extname } from "node:path"
import { z } from "zod"
import { createMemo, createSignal, Index, Show, untrack } from "solid-js"
import type { AskOption } from "../../agent/ask.ts"
import { severe } from "../../session/ask.ts"
import type { Ask } from "../../session/types.ts"
import { type WorkflowPlan, workflowPlan } from "../../session/workflow-script.ts"
import { theme } from "../../theme/theme.ts"
import { folderOf } from "../../trust/ask.ts"
import { tildePath } from "../../files.ts"
import { PEER_SERVER } from "../../peers/tools.ts"
import { peerOf } from "../peer-send-row.tsx"
import { type DiffRow, diffRows, rowText } from "../diff.ts"
import { DiffView } from "../diff-view.tsx"
import { cutPath, plural } from "../format.ts"
import { cut, drawn, plain } from "../../text.ts"
import { barChars } from "../user-message.tsx"
import { AskScroll } from "./ask-scroll.tsx"
import { agentHint, fitKeyHints, wrapRows } from "./fit.ts"
import { askCovered, createAskKeys, isEnter } from "./typing.ts"
import type { AskViewProps } from "./ask-surface.tsx"

const NOTE_HINTS = "enter send · esc back"
const TARGET_ROWS = 6
const LINE_ROWS = 14
const TEXT_ROWS = 3
const PLAN_ROWS = 8
const DIFF_ROWS = 10
// The blank rows around the band's parts, left out in a short terminal.
const SPACING = 4
// A long command or change leaves the reason its first row once it has this many rows itself.
const MAIN_ROWS = 4
// Below this many cells beside the title, the description starts on the next row.
const INLINE_ROOM = 10
// Below this many cells for what a lasting yes covers, it goes on the next row.
const SUBJECT_ROOM = 16

type PlanRow = { lead: string; name: string; text: string }

function agentRows(agents: WorkflowPlan["loose"], lead: string): PlanRow[] {
  return agents.map((agent) => ({ lead, name: agent.label ? `${agent.label}  ` : "", text: agent.prompt }))
}

function planRows(plan: WorkflowPlan): PlanRow[] {
  return [
    ...plan.phases.flatMap((phase, index) => [
      { lead: `${index + 1}. `, name: phase.title, text: phase.detail ? `  ${phase.detail}` : "" },
      ...agentRows(phase.agents, "   · "),
    ]),
    ...agentRows(plan.loose, "· "),
  ]
}

type Choice = { id: string; before: string; subject: string; after: string }

// An MCP tool has no known fields, so every argument gets its own row.
function mcpArguments(input: unknown): string {
  if (typeof input !== "object" || input === null) return ""
  return Object.entries(input)
    .map(([key, value]) => `${key}: ${JSON.stringify(value)}`)
    .join("\n")
}

function target(ask: Ask): string {
  return ask.toolKind === "mcp" ? mcpArguments(ask.input) : ask.target
}

// What a cut leaves out, on one row that keeps the key that shows it.
function foldRow(hidden: string[], width: number, see = "v see all"): string {
  const text = `… ${hidden.join(", ")}`
  const key = Bun.stringWidth(`${text} · ${see}`) <= width ? see : (see.split(" ")[0] ?? see)
  return `${cut(text, width - Bun.stringWidth(key) - 3)} · ${key}`
}

// Splits text into rows of at most `width` cells, breaking at spaces; a word wider than a row is broken. Spaces inside a
// row are kept, so a command reads as typed.
function targetRows(text: string, width: number): string[] {
  const rows: string[] = []
  for (const line of drawn(text).split("\n")) {
    let row = ""
    // A path breaks after a "/" rather than inside a name.
    for (const word of line.split(/(?<=[ /])/)) {
      if (row.trim() !== "" && Bun.stringWidth((row + word).trimEnd()) > width) {
        rows.push(row.trimEnd())
        row = ""
      }
      for (const char of word) {
        if (row !== "" && char !== " " && Bun.stringWidth(row + char) > width) {
          rows.push(row)
          row = ""
        }
        row += char
      }
    }
    rows.push(row.trimEnd())
  }
  return rows
}

type ListRow = { text: string; warn: boolean; group?: number; name: boolean }

const PEER_INPUT = z.looseObject({ to: z.string() })

const diffName = (files: NonNullable<Ask["diff"]>) =>
  files.length === 1 && files[0] ? `${basename(files[0].path)}.diff` : "changes.diff"

// Wrapped rows keep their line's indent, colour and group.
function lineRows(lines: NonNullable<Ask["lines"]>, width: number): ListRow[] {
  return lines.flatMap(({ text, warn, group }) => {
    const indent = /^ */.exec(text)?.[0] ?? ""
    return targetRows(text.slice(indent.length), Math.max(1, width - indent.length)).map((row, index) => ({
      text: `${indent}${row}`,
      warn,
      group,
      name: index === 0 && group !== undefined && text !== "" && indent === "",
    }))
  })
}

// The rows that fit, and what the cut hides: whole groups as servers, and the rest of a server cut in the middle.
function listView(
  lines: NonNullable<Ask["lines"]>,
  width: number,
  space: number,
): { shown: ListRow[]; fold: string | null } {
  const all = lines.filter((line) => !line.whenCut)
  // Nothing is cut while it fits without its blank rows.
  for (const kept of [all, all.filter((line) => !line.whenWhole)]) {
    const whole = lineRows(kept, width)
    if (whole.length <= Math.min(LINE_ROWS + 1, space)) return { shown: whole, fold: null }
  }
  const rows = lineRows(
    lines.filter((line) => !line.whenWhole),
    width,
  )
  const most = Math.max(1, Math.min(LINE_ROWS, space - 1))
  const shown = rows.slice(0, most)
  const hidden = rows.slice(most)
  const more = [plural(hidden.length, "more line")]
  if (hidden.every((row) => row.group === undefined)) return { shown, fold: foldRow(more, width) }
  const named = new Map(shown.filter((row) => row.name).map((row) => [row.group, row.text]))
  const last = shown.findLast((row) => row.group !== undefined)?.group
  const rest = last !== undefined && named.has(last) ? hidden.filter((row) => row.group === last).length : 0
  const servers = new Set(hidden.flatMap((row) => (row.name ? [row.group] : []))).size
  const parts = [
    ...(rest > 0 ? [`${plural(rest, "more row")} of ${named.get(last)}`] : []),
    ...(servers > 0 ? [plural(servers, "more server")] : []),
  ]
  return { shown, fold: foldRow(parts.length > 0 ? parts : more, width) }
}

type FileRows = { path: string; rows: DiffRow[] }

// The rows a diff row takes when it wraps beside its number and sign.
const diffRoom = (width: number, rows: DiffRow[]) =>
  Math.max(1, width - 5 - String(Math.max(0, ...rows.map((row) => (row.kind === "gap" ? 0 : row.number)))).length)

// The files' rows that fit, the first files taking the room; `lines` counts the rows left out of the last file shown and
// `files` those with nothing shown. The first row of all always shows, cut when it is longer than the room.
function diffView(
  files: NonNullable<Ask["diff"]>,
  width: number,
  space: number,
  gap: number,
): { shown: FileRows[]; lines: number; files: number; height: number } {
  const shown: FileRows[] = []
  let left = DIFF_ROWS
  let height = 0
  for (const [index, file] of files.entries()) {
    const all = diffRows(file.hunks)
    if (all.length === 0 && files.length === 1) break
    const head = (index > 0 ? gap : 0) + (files.length > 1 ? 1 : 0)
    if (index > 0 && height + head + Math.min(1, all.length) > space) break
    if (index > 0 && left === 0) break
    const room = diffRoom(width, all)
    const rows: DiffRow[] = []
    let used = head
    for (const row of all) {
      const takes = Math.max(1, Math.ceil(Bun.stringWidth(rowText(row)) / room))
      if (rows.length === left || height + used + takes > space) break
      rows.push(row)
      used += takes
    }
    let lines = all.length - rows.length
    const [first] = all
    if (rows.length === 0 && first) {
      if (index > 0) break
      const rest = Math.max(1, space - used)
      rows.push(first.kind === "gap" ? first : { ...first, text: cut(rowText(first), room * rest) })
      used += rest
      if (rest * room >= Bun.stringWidth(rowText(first))) lines--
    }
    shown.push({ path: file.path, rows })
    height += used
    left -= rows.length
    if (lines > 0) return { shown, lines, files: files.length - shown.length, height }
  }
  const rest = files.length - shown.length
  return { shown, lines: 0, files: shown.length > 0 ? rest : 0, height }
}

type MainRows = {
  target: string[]
  list: ListRow[]
  files: FileRows[]
  plans: PlanRow[]
  fold: string | null
  cutTarget: boolean
  cutDiff: boolean
  height: number
}

// The command, change or plan the ask is about, in at most `space` rows: its first row always shows, and a cut always
// leaves a row that says so. `gap` is the blank rows between two parts.
function mainRows(ask: Ask, plans: PlanRow[], width: number, space: number, gap: number): MainRows {
  const none: MainRows = {
    target: [],
    list: [],
    files: [],
    plans: [],
    fold: null,
    cutTarget: false,
    cutDiff: false,
    height: 0,
  }
  if (ask.lines) {
    const { shown, fold } = listView(ask.lines, width, space)
    return { ...none, list: shown, fold, height: shown.length + (fold ? 1 : 0) }
  }
  const text = target(ask)
  const all = text ? targetRows(text.replaceAll("\t", "    "), width) : []
  const fit = (room: number): MainRows => {
    const most = all.length <= TARGET_ROWS + 1 ? all.length : TARGET_ROWS
    const own = all.slice(0, Math.max(1, Math.min(most, room)))
    const above = own.length > 0 ? own.length + gap : 0
    const rest = room - above
    const diff = ask.diff && rest > 0 ? diffView(ask.diff, width + 2, rest, gap) : null
    const changed = ask.diff?.some((file) => file.hunks.length > 0) ?? false
    const plan = plans.slice(0, Math.max(0, Math.min(PLAN_ROWS, rest)))
    const below = diff ? diff.height : plan.length
    const hiddenRows = all.length - own.length + (diff?.lines ?? 0)
    const hiddenFiles = diff ? diff.files : changed ? (ask.diff?.length ?? 0) : 0
    const hiddenPlans = plans.length - plan.length
    const parts = [
      ...(hiddenRows > 0 ? [plural(hiddenRows, "more line")] : []),
      ...(hiddenFiles > 0 ? [plural(hiddenFiles, diff ? "more file" : "changed file")] : []),
      ...(hiddenPlans > 0 ? [`${hiddenPlans} more`] : []),
    ]
    const fold = parts.length > 0 ? foldRow(parts, width, plans.length > 0 ? "v script" : undefined) : null
    return {
      ...none,
      target: own,
      files: diff?.shown ?? [],
      plans: plan,
      fold,
      cutTarget: own.length < all.length,
      cutDiff: hiddenFiles > 0 || (diff?.lines ?? 0) > 0,
      height: (below > 0 ? above + below : own.length) + (fold ? 1 : 0),
    }
  }
  const whole = fit(space)
  return whole.fold && whole.height > space ? fit(space - 1) : whole
}

// The whole change as a patch, for the viewer.
function patchText(files: NonNullable<Ask["diff"]>): string {
  return files
    .flatMap((file) => [
      `--- ${file.path}`,
      ...file.hunks.flatMap((hunk) => [
        `@@ -${hunk.oldStart},${hunk.oldLines} +${hunk.newStart},${hunk.newLines} @@`,
        ...hunk.lines.map(drawn),
      ]),
      "",
    ])
    .join("\n")
}

function wholeTarget(ask: Ask): { path: string; text: string; title?: string } {
  if (ask.toolKind === "mcp") return { path: "arguments.json", text: JSON.stringify(ask.input, null, 2) }
  if (ask.toolKind === "shell") return { path: "command.sh", text: ask.target }
  return { path: "ask.txt", title: ask.displayName, text: ask.target }
}

function oneLine(text: string): string {
  const [first = "", ...rest] = text.trim().split("\n")
  return rest.length > 0 ? `${first}…` : first
}

// The agent's own label, else "Yes" or "No", and for a lasting one what it covers and for how long.
export function choiceOf(option: AskOption): Choice {
  const { id } = option
  if (option.label !== null) return { id, before: option.label, subject: "", after: "" }
  const yes = option.effect === "allow"
  if (option.lasts === "once") return { id, before: yes ? "Yes" : "No", subject: "", after: "" }
  const subject = oneLine(drawn(option.subject ?? ""))
  const verb = yes ? "allow " : "deny "
  const lead = yes ? "Yes, and " : "No, and "
  if (option.lasts === "session") return { id, before: `${lead}${verb}`, subject, after: " for this session" }
  if (option.lasts === "turn") return { id, before: `${lead}${verb}`, subject, after: " for this turn" }
  const after = option.lasts === "everywhere" ? " in every project" : " here"
  return { id, before: `${lead}always ${verb}`, subject, after }
}

// An option's words in full, as the viewer shows them.
function optionText(option: AskOption): string {
  const { before, after } = choiceOf(option)
  return `${before}${option.label === null && option.lasts !== "once" ? (option.subject ?? "") : ""}${after}`
}

function bandColors(ask: Ask) {
  const tone = severe(ask) ? theme.error : theme.warning
  if (!theme.rgb) return { tone, fill: undefined, line: undefined }
  return severe(ask)
    ? { tone, fill: theme.errorBand ?? undefined, line: theme.errorLine ?? undefined }
    : { tone, fill: theme.warningBand ?? undefined, line: theme.warningLine ?? undefined }
}

const onceNo = (option: AskOption) => option.effect === "deny" && option.lasts === "once"

// `note`: the agent takes a note with a no.
export function PermissionBand(props: AskViewProps & { note: boolean }) {
  const [noting, setNoting] = createSignal(false)
  const choices = () => props.ask.options.map(choiceOf)
  // Esc is a no that lasts once; `n` sends the note with the option that takes one.
  const refusal = () => props.ask.options.find(onceNo)
  // An MCP server's question keeps "no" and leaving it apart.
  const cancels = () => props.ask.questions !== null && "form" in props.ask.questions
  const noted = () => (props.note ? props.ask.options.find((option) => option.note) : undefined)
  const colors = () => bandColors(props.ask)
  const plan = createMemo(() => (props.ask.toolKind === "workflow" ? workflowPlan(props.ask.input) : null))
  const plans = createMemo(() => {
    const shown = plan()
    return shown ? planRows(shown) : []
  })
  const inner = () => Math.max(1, props.width - 4)
  const title = () => cut(`! ${props.ask.displayName}`, inner())
  const from = () => (props.ask.agent ? cut(`  from ${props.ask.agent}`, inner() - Bun.stringWidth(title())) : "")
  // The server's name always shows, on a row of its own when the title's has no room for it.
  const server = () => {
    if (props.ask.server === null) return ""
    const label = `${props.ask.server} MCP server`
    const fits = Bun.stringWidth(`${title()}${from()}  ${label}`) <= inner()
    return fits ? `  ${label}` : `\n${cut(label, inner())}`
  }
  const serverRows = () => (server().startsWith("\n") ? 1 : 0)
  // A message to another session is asked about by the session's title, not only its id.
  const receiver = () => {
    const to = props.ask.server === PEER_SERVER ? PEER_INPUT.safeParse(props.ask.input).data?.to : undefined
    const peer = to === undefined ? undefined : peerOf(to)
    return peer ? plain(drawn(`to ${peer.title} · ${peer.agent} · in ${tildePath(peer.cwd)}`)) : ""
  }
  // Where the command runs, when that is not the session's folder; it wraps and is never cut.
  const folder = createMemo(() => {
    const text = props.ask.folder ? `in ${plain(drawn(props.ask.folder))}` : receiver()
    return text ? targetRows(text, Math.max(1, inner() - 4)) : []
  })
  // The description starts beside the title, or the server's name, when there is room.
  const lead = () => Bun.stringWidth(`${title()}${from()}${server()}`.split("\n").at(-1) ?? "") + 2
  const inline = () => inner() - lead() >= INLINE_ROOM
  const described = (max: number) =>
    props.ask.description && max > 0 ? wrapRows(props.ask.description, inner(), max, inline() ? lead() : 0) : []
  const reasoned = (max: number) => (props.ask.reason && max > 0 ? wrapRows(props.ask.reason, inner(), max) : [])
  // A path keeps its end in view. With too little room on the option's row, what it covers wraps to the next.
  const subject = (choice: Choice) => {
    const row = inner() - 5
    const after = row - Bun.stringWidth(choice.after)
    const beside = after - Bun.stringWidth(choice.before)
    const room = beside < SUBJECT_ROOM ? Math.max(SUBJECT_ROOM, after) : beside
    return (choice.subject.startsWith("/") ? cutPath : cut)(choice.subject, room)
  }
  const words = (choice: Choice) => `${choice.before}${subject(choice)}${choice.after}`
  const optionRows = createMemo(() => {
    const width = Math.max(1, inner() - 5)
    let rows = 0
    for (const choice of choices()) rows += wrapRows(words(choice), width).length
    return rows
  })
  // Who gets the rows. The title, the options, the hints and the first row of the command or change always show, and so
  // does the row that tells of a cut. The description and the reason give way before the command does.
  const layout = createMemo(() => {
    const total = props.rows ?? Infinity
    const width = Math.max(1, inner() - 4)
    const wanted = mainRows(props.ask, plans(), width, Infinity, 1).height
    const free = total - 2 - serverRows() - folder().length - (noting() ? 1 : 0)
    const options = Math.max(1, Math.min(optionRows(), free - Math.min(2, wanted)))
    const airy = free - options - SPACING >= Math.min(MAIN_ROWS, wanted)
    const room = free - options - (airy ? SPACING : 0)
    const kept = props.ask.reason && room > MAIN_ROWS ? 1 : 0
    const shown = mainRows(props.ask, plans(), width, Math.max(1, room - kept), airy ? 1 : 0)
    const left = Math.max(0, room - shown.height)
    const reason = reasoned(Math.min(TEXT_ROWS, left))
    const beside = inline() ? 1 : 0
    const description = described(Math.min(TEXT_ROWS, left - reason.length + beside))
    return { airy, options, main: shown, reason, description }
  })
  // The description, the reason and what a lasting yes covers, when the band cannot show them whole.
  const about = () => {
    const { reason, description } = layout()
    const cutChoice = props.ask.options.some((option) => words(choiceOf(option)) !== optionText(option))
    const parts = [
      described(Infinity).length > description.length ? props.ask.description : "",
      reasoned(Infinity).length > reason.length ? props.ask.reason : "",
      ...(cutChoice ? props.ask.options.map(optionText) : []),
    ]
    return parts.filter(Boolean).join("\n\n")
  }
  // What `v` opens: whatever the band could not show whole.
  const wholes = createMemo(() => {
    const { ask } = props
    const { main } = layout()
    const script = plan()
    const rest = about()
    return [
      ...(script ? [{ path: `${script.name || "workflow"}.js`, text: script.script }] : []),
      ...(ask.lines && main.fold
        ? [{ path: "ask.txt", title: ask.displayName, text: ask.lines.map((line) => line.text).join("\n") }]
        : []),
      ...(main.cutTarget ? [wholeTarget(ask)] : []),
      ...(main.cutDiff && ask.diff ? [{ path: diffName(ask.diff), text: patchText(ask.diff) }] : []),
      ...(rest ? [{ path: "about.txt", title: ask.displayName, text: rest }] : []),
    ]
  })
  const hints = () => {
    const parts = [
      "↑↓ choose",
      "enter confirm",
      ...(wholes().length > 0 ? [plan() ? "v script" : "v see all"] : []),
      ...agentHint(props.ask),
      ...(noted() && !plan() ? [`n tell ${props.agent} instead`] : []),
      cancels() ? "esc cancel" : props.ask.escCloses ? "esc later" : "esc no",
    ]
    return fitKeyHints(parts.join(" · "), parts.map((hint) => hint.split(" ")[0]).join(" · "), inner())
  }
  // A severe ask starts on that no.
  const start = () => (severe(props.ask) ? Math.max(0, props.ask.options.findIndex(onceNo)) : 0)
  const [cursor, setCursor] = createSignal(untrack(start))

  const respond = (choice: Choice) => props.onAnswer({ type: "option", option: choice.id, note: null })

  const main = () => layout().main
  const gap = () => (layout().airy ? 1 : 0)
  const description = () => {
    const lines = layout().description
    return lines.length > 0 ? (inline() ? "  " : "\n") + lines.join("\n") : ""
  }

  let field: InputRenderable | undefined
  const sendNote = (note: string) => {
    const text = note.trim()
    const option = noted()
    if (text && option) props.onAnswer({ type: "option", option: option.id, note: text })
  }

  const keys = createAskKeys({ writing: noting })
  useKeyboard((key) => {
    if (props.answered || askCovered()) return
    if (keys.typing(key)) return key.preventDefault()
    if (isEnter(key) && !keys.mayAnswer(key)) return key.preventDefault()
    if (noting()) {
      if (key.name === "escape") setNoting(false)
      return
    }
    const last = choices().length - 1
    if (key.name === "up") setCursor((index) => Math.max(0, index - 1))
    else if (key.name === "down") setCursor((index) => Math.min(last, index + 1))
    else if (key.name === "return") {
      const choice = choices()[cursor()]
      if (choice) respond(choice)
    } else if (key.name === "escape") {
      const option = cancels() ? undefined : refusal()
      if (option) props.onAnswer({ type: "option", option: option.id, note: null })
      else if (props.ask.escCloses || cancels()) props.onAnswer({ type: "declined", chat: false })
    } else if (key.ctrl || key.meta) return
    else if (key.name === "v" && !key.shift && wholes().length > 0) {
      key.preventDefault()
      props.onOpenText?.(wholes())
    } else if (key.name === "n" && !key.shift && noted() && !plan()) {
      key.preventDefault()
      setNoting(true)
    } else if (!severe(props.ask) && /^[1-9]$/.test(key.name) && Number(key.name) <= choices().length) {
      const index = Number(key.name) - 1
      const choice = choices()[index]
      if (!choice || !keys.mayAnswer(key)) return
      const before = cursor()
      setCursor(index)
      // Trust in a folder takes an Enter, after a pause.
      if (folderOf(props.ask.requestId) !== null) keys.moved(key)
      else keys.alone(key, { run: () => respond(choice), undo: () => setCursor(before) })
    } else keys.stray(key)
  })

  return (
    <box
      flexDirection="column"
      flexShrink={1}
      marginBottom={layout().airy ? 1 : 0}
      paddingTop={layout().airy ? 1 : 0}
      paddingLeft={1}
      paddingRight={2}
      backgroundColor={colors().fill}
      border={["left"]}
      borderColor={colors().tone}
      customBorderChars={barChars}
      overflow="hidden"
    >
      <text wrapMode="none" flexShrink={0}>
        <span style={{ fg: colors().tone, bold: true }}>{title()}</span>
        <span style={{ fg: theme.muted }}>{from()}</span>
        <span style={{ fg: theme.muted }}>{server()}</span>
        <span style={{ fg: theme.text, bold: true }}>{description()}</span>
      </text>
      <Show when={layout().reason.length > 0}>
        <text fg={theme.muted} wrapMode="none" flexShrink={0}>
          {layout().reason.join("\n")}
        </text>
      </Show>
      <Show when={folder().length > 0}>
        <box marginTop={gap()} flexShrink={0} paddingLeft={2} paddingRight={2} backgroundColor={colors().line}>
          <text fg={colors().tone} wrapMode="none">
            {folder().join("\n")}
          </text>
        </box>
      </Show>
      <Show when={main().height > 0}>
        <box
          flexDirection="column"
          marginTop={folder().length > 0 ? 0 : gap()}
          flexShrink={1}
          minHeight={1}
          overflow="hidden"
        >
          <Show when={main().list.length > 0}>
            <box flexDirection="column" paddingLeft={2} paddingRight={2} backgroundColor={colors().line}>
              <Index each={main().list}>
                {(row) => (
                  <text fg={row().warn ? colors().tone : theme.text} wrapMode="none">
                    {row().text}
                  </text>
                )}
              </Index>
            </box>
          </Show>
          <Show when={main().target.length > 0}>
            <box flexDirection="column" paddingLeft={2} paddingRight={2} backgroundColor={colors().line}>
              <text fg={theme.text} wrapMode="none">
                {main().target.join("\n")}
              </text>
            </box>
          </Show>
          <Index each={main().files}>
            {(file, index) => (
              <box flexDirection="column" marginTop={index > 0 || main().target.length > 0 ? gap() : 0}>
                <Show when={(props.ask.diff?.length ?? 0) > 1}>
                  <text fg={theme.muted} wrapMode="none">
                    {cutPath(drawn(file().path), inner() - 2)}
                  </text>
                </Show>
                <Show when={file().rows.length > 0}>
                  <DiffView
                    rows={file().rows}
                    tail={false}
                    expanded={false}
                    filetype={infoStringToFiletype(extname(file().path).slice(1))}
                  />
                </Show>
              </box>
            )}
          </Index>
          <Show when={main().plans.length > 0}>
            <box
              flexDirection="column"
              marginTop={main().target.length > 0 ? gap() : 0}
              paddingLeft={2}
              paddingRight={2}
              backgroundColor={colors().line}
            >
              <Index each={main().plans}>
                {(row) => (
                  <text wrapMode="none">
                    <span style={{ fg: theme.faint }}>{row().lead}</span>
                    <span style={{ fg: theme.text }}>{row().name}</span>
                    <span style={{ fg: theme.muted }}>
                      {cut(row().text, inner() - 4 - Bun.stringWidth(row().lead + row().name))}
                    </span>
                  </text>
                )}
              </Index>
            </box>
          </Show>
        </box>
      </Show>
      <Show when={main().fold}>
        {(fold) => (
          <box paddingLeft={2} flexShrink={0} backgroundColor={main().files.length > 0 ? undefined : colors().line}>
            <text fg={theme.muted} wrapMode="none">
              {fold()}
            </text>
          </box>
        )}
      </Show>
      <box flexDirection="column" marginTop={gap()} flexShrink={0} maxHeight={layout().options}>
        <AskScroll focus={`choice-${cursor()}`}>
          <Index each={choices()}>
            {(choice, index) => {
              const focused = () => !noting() && index === cursor()
              const color = () => (focused() ? colors().tone : theme.text)
              const attributes = () => (focused() ? TextAttributes.BOLD : TextAttributes.NONE)
              return (
                <box id={`choice-${index}`} flexDirection="row">
                  <text flexShrink={0} attributes={attributes()}>
                    <span style={{ fg: colors().tone }}>{focused() ? "❯ " : "  "}</span>
                    <span style={{ fg: color() }}>{`${index + 1}. `}</span>
                  </text>
                  <text wrapMode="word" attributes={attributes()}>
                    <span style={{ fg: color() }}>{choice().before}</span>
                    <span style={{ fg: theme.accent }}>{subject(choice())}</span>
                    <span style={{ fg: color() }}>{choice().after}</span>
                  </text>
                </box>
              )
            }}
          </Index>
        </AskScroll>
      </box>
      <Show when={noting()}>
        <box flexDirection="row" flexShrink={0}>
          <text fg={theme.accent} flexShrink={0}>
            {"  › "}
          </text>
          <input
            focused
            flexGrow={1}
            placeholder={`tell ${props.agent} what to do instead`}
            placeholderColor={theme.muted}
            textColor={theme.text}
            focusedTextColor={theme.text}
            ref={(element: InputRenderable) => (field = element)}
            onSubmit={() => sendNote(field?.value ?? "")}
          />
        </box>
      </Show>
      <box flexDirection="row" justifyContent="flex-end" flexShrink={0}>
        <text fg={theme.muted} flexShrink={1}>
          {noting() ? NOTE_HINTS : hints()}
        </text>
      </box>
    </box>
  )
}
