import { expect, test } from "bun:test"
import { modelNamed } from "../live/first.ts"
import { pickerModel } from "../ui/model-picker.tsx"
import { modelChoices } from "./choices.ts"
import { rowNamed } from "./named.ts"
import type { PickerGroup } from "./picker.ts"

const row = (id: string, resolves: string | null = null) => ({
  ref: { provider: null, id },
  label: id,
  note: "",
  resolves,
  efforts: [],
  images: true,
  window: null,
})
const claude = [row("sonnet", "claude-sonnet-5-6"), row("opus", "claude-opus-5-6[1m]")]
const group = (provider: string, rows: ReturnType<typeof row>[]): PickerGroup => ({
  provider,
  name: provider,
  models: modelChoices(rows).map((one) => pickerModel(provider, one.id, one.ref, rows)),
})

test("a full id names the alias row that resolves to it", () => {
  expect(rowNamed(claude, "claude-sonnet-5-6")?.ref.id).toBe("sonnet")
  expect(rowNamed(claude, "claude-opus-5-6")?.ref.id).toBe("opus")
  expect(rowNamed(claude, "Opus 5.6")?.ref.id).toBe("opus")

  const groups = [group("claude", claude), group("grok", [row("claude-sonnet-5-6")])]
  const found = (name: string, preferred: string) => {
    const model = modelNamed(groups, name, preferred)
    return "problem" in model ? model.problem : `${model.provider} ${model.ref.id}`
  }
  expect(found("claude-sonnet-5-6", "claude")).toBe("claude sonnet")
  expect(found("claude-sonnet-5-6", "grok")).toBe("grok claude-sonnet-5-6")
  expect(found("claude/claude-sonnet-5-6", "grok")).toBe("claude sonnet")
})
