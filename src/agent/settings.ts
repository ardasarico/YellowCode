export type SettingValue = boolean | number | string | null

export type SettingControl =
  | { type: "toggle" }
  | { type: "choice"; options: { value: string; label: string }[] }
  | { type: "number"; min: number | null; max: number | null; step: number; unit: string | null }
  | { type: "text" }

// One of the agent's own settings in /settings, read through the adapter's allowlist.
export type SettingRow = {
  // A setting several agents have goes by the same id in each: compaction.auto, compaction.threshold, web-search.
  id: string
  label: string
  // Rows with the same section sit under one heading inside the agent's group; "" puts the row right under the
  // agent's own heading.
  section: string
  note: string | null
  control: SettingControl
  value: SettingValue
  // False: shown read-only, with the file to open in the editor.
  writable: boolean
  applies: "now" | "new-session"
  // The file the value comes from and its layer (user, project, managed, …).
  origin: { file: string; layer: string } | null
  // The layer whose value wins over a write, such as the project file.
  overriddenBy: string | null
}

// A message that only changes one of the agent's settings, shown in the chat as the row's label and the value's.
export type SettingChange = { label: string; value: string }
