import { createMemo, untrack } from "solid-js"
import type { StartAsk } from "../../live/start-asks.ts"
import type { Deleted } from "../../rewind/backups.ts"
import { settings } from "../../session/settings.ts"
import { Dialog } from "../dialog/dialog.tsx"
import type { DialogItem } from "../dialog/list.ts"
import { cutPath, formatClock } from "../format.ts"
import { blank, enterGuard, fileLines, muted, plural } from "./parts.ts"

const WIDTH = 72
const INNER = WIDTH - 6
const MAX_FILES = 6

const GB = 1024 ** 3
const gigabytes = (bytes: number) => `${(bytes / GB).toFixed(1).replace(".0", "")} GB`

// What came of "Delete the oldest"; null when another window was at it.
export function deletedText(result: Deleted | null): string {
  if (result === null) return "Another window is deleting backups"
  const size = gigabytes(result.total)
  if (result.fits) return `Rewind backups now take ${size}`
  return `${result.deleted ? "Rewind backups still take" : "Nothing deleted: rewind backups take"} ${size}, most of it for open sessions`
}

// "14:32", with the day when it was not today.
function when(at: number): string {
  const day = new Date(at)
  const today = day.toDateString() === new Date().toDateString()
  return today
    ? `at ${formatClock(at)}`
    : `on ${day.toLocaleDateString("en-US", { month: "short", day: "numeric" })} at ${formatClock(at)}`
}

function cutOffRows({ found }: Extract<StartAsk, { kind: "cut off" }>): DialogItem[] {
  const redo = found.what === "redo"
  const files = plural(found.paths.length, "file")
  return [
    muted("when", `YellowCode closed ${when(found.at)} while ${redo ? "/redo" : "it"} put`),
    muted("some", `${files} back. Some are back, some are not:`),
    ...fileLines(found.paths, MAX_FILES, INNER),
    blank("gap"),
    { id: "put back", label: redo ? "Finish the /redo" : "Put them back as they were before the rewind" },
    { id: "forget", label: "Leave them as they are" },
  ]
}

function backupRows({ found }: Extract<StartAsk, { kind: "backups" }>): DialogItem[] {
  return [
    muted("what", "Copies of your files for /rewind, in all your projects. Largest:"),
    ...found.largest.map(({ name, size }) =>
      muted(`store-${name}`, `  ${gigabytes(size).padStart(8)}  ${cutPath(name, INNER - 12)}`),
    ),
    blank("gap"),
    { id: "keep", label: "Keep them", value: `asks again at ${gigabytes(found.again)}` },
    {
      id: "delete",
      label: `Delete the oldest until ${gigabytes(found.limit)}`,
      value: "open sessions keep theirs",
    },
    blank("gap-2"),
    muted("days", `Kept for ${plural(settings.rewindDays, "day")}; change it in /settings.`),
  ]
}

// A question of the start (start-asks.ts). Esc leaves it for the next one.
export function StartAskDialog(props: { ask: StartAsk }) {
  const ask = untrack(() => props.ask)
  const early = enterGuard()
  const rows = createMemo(() => (ask.kind === "cut off" ? cutOffRows(ask) : backupRows(ask)))
  const title = () => {
    if (ask.kind === "backups") return `Rewind backups take ${gigabytes(ask.found.total)}`
    return ask.found.what === "redo" ? "A /redo was cut off" : "A rewind was cut off"
  }
  return (
    <Dialog
      title={title()}
      width={WIDTH}
      sections={[{ title: "", rows: rows() }]}
      footer={[
        { action: "select", key: "↑↓" },
        { action: "run", key: "enter", needsRow: true },
        { action: "later", key: "esc" },
      ]}
      footerStyle="keys"
      view="ask"
      search={false}
      onEnter={({ id }) => {
        if (ask.kind === "cut off") ask.answer(id === "put back" ? "put back" : "forget")
        else ask.answer(id === "delete" ? "delete" : "keep")
      }}
      onKey={early}
      onEscape={() => ask.answer("later")}
    />
  )
}
