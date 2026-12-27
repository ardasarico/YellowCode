import { expect, test } from "bun:test"
import { createSession } from "../../session/session.ts"
import { opensFor, patternOf } from "./matches.ts"

test("İ, I, ı and i find each other, and a hyphen is no broken pattern", () => {
  expect("Acı, İçli, KISA".match(patternOf("ACI"))).toEqual(["Acı"])
  expect("Acı, İçli, KISA".match(patternOf("içli"))).toEqual(["İçli"])
  expect("Acı, İçli, KISA".match(patternOf("kısa"))).toEqual(["KISA"])
  expect("an e-mail".match(patternOf("e-mail"))).toEqual(["e-mail"])
})

const diagram = (word: string) => `\`\`\`mermaid\nflowchart TD\n  A[${word}] --> B[tea]\n\`\`\``

test("only the fold that holds the match opens", () => {
  const session = createSession({ starting: true })
  const markdown = `coffee\n\n${diagram("coffee")}\n\n${diagram("coffee")}`
  session.event({ type: "text.start", part: "p", parent: null, text: markdown, local: false, quiet: false, at: 0 })
  const id = session.state.items[0] ?? ""
  const found = { id, row: id, opens: [], count: 3 }
  const open = (nth: number) => opensFor(session.state, found, patternOf("coffee"), nth).opens
  expect(open(0)).toEqual([])
  expect(open(1)).toEqual([`${id}/fold/0`])
  expect(open(2)).toEqual([`${id}/fold/1`])
})
