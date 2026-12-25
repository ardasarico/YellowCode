import { expect, test } from "bun:test"
import { modeOf, modeRows, modeSteps, optionsOf } from "./options.ts"
import { opened } from "./wire.ts"

const MODES = "https://agentclientprotocol.com/protocol/session-modes#"
const copilot = (mode: string, approval: string) =>
  optionsOf(
    opened.parse({
      configOptions: [
        {
          id: "mode",
          category: "mode",
          currentValue: MODES + mode,
          options: ["agent", "plan", "autopilot"].map((name) => ({ value: MODES + name, name })),
        },
        {
          id: "allow_all",
          category: "permissions",
          currentValue: approval,
          options: ["off", "auto", "on"].map((value) => ({ value, name: value })),
        },
      ],
    }),
  )

const shown = (mode: string, approval: string) => {
  const options = copilot(mode, approval)
  const id = modeOf(options, undefined)
  return [id, modeRows(options, undefined).find((row) => row.id === id)?.kind]
}

test("the mode told is the one that lets most through", () => {
  expect(shown("agent", "off")).toEqual(["agent", "default"])
  expect(shown("plan", "off")).toEqual(["plan", "plan"])
  expect(shown("agent", "on")).toEqual(["allow-all", "bypass"])
  expect(shown("plan", "on")).toEqual(["allow-all", "bypass"])
  expect(shown("agent", "auto")).toEqual(["assisted", "other"])
  expect(shown("agent", "something new")).toEqual(["allow-all", "bypass"])
  expect(shown("autopilot", "on")).toEqual(["autopilot", "bypass"])
})

const steps = (mode: string, approval: string, to: string) =>
  modeSteps(copilot(mode, approval), undefined, to)?.map(({ params }) => params)

test("leaving a mode that asks nothing turns the asks on again first", () => {
  const off = { configId: "allow_all", value: "off" }
  expect(steps("autopilot", "on", "agent")).toEqual([off, { modeId: `${MODES}agent` }])
  expect(steps("agent", "on", "plan")).toEqual([off, { modeId: `${MODES}plan` }])
  expect(steps("plan", "off", "allow-all")).toEqual([{ ...off, value: "on" }, { modeId: `${MODES}agent` }])
  expect(steps("agent", "off", "agent")).toEqual([])
  expect(steps("agent", "off", "no-such-mode")).toBeUndefined()
})

test("a setting that refuses what would be asked takes the place of the asking mode", () => {
  const held = { id: "dont-ask", label: "don't ask", description: "", kind: "other" as const }
  const options = copilot("agent", "off")
  expect(modeOf(options, held)).toBe("dont-ask")
  expect(modeRows(options, held).some(({ id }) => id === "agent")).toBe(false)
  expect(modeOf(copilot("plan", "off"), held)).toBe("plan")
})
