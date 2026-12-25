import { expect, test } from "bun:test"
import { MEMORY_COMMAND } from "../memory/server.ts"
import { COMMANDS, parseCommandLine } from "./args.ts"

const app = (words: string) => {
  const line = parseCommandLine(words === "" ? [] : words.split(" "))
  return line.kind === "app" ? line.args : line
}
const wrong = (...argv: string[]) => {
  const line = parseCommandLine(argv)
  return line.kind === "wrong" ? line.problem : null
}

test("options and the message are read, and they combine", () => {
  expect(app("-c hello")).toMatchObject({ continue: true, message: "hello", resume: null })
  expect(app("-r abc hello --model opus")).toMatchObject({ resume: { id: "abc" }, message: "hello", model: "opus" })
  expect(app("--resume --no-mods")).toMatchObject({ resume: { id: null }, "no-mods": true })
  expect(app("--resume=abc --model=a/b")).toMatchObject({ resume: { id: "abc" }, model: "a/b" })
  expect(app("-- --help")).toMatchObject({ message: "--help" })
  expect(parseCommandLine(["fix this bug"])).toMatchObject({ args: { message: "fix this bug" } })
  expect(parseCommandLine(["-v"])).toEqual({ kind: "version" })
  expect(parseCommandLine(["mod", "add", "x"])).toEqual({ kind: "command", name: "mod", args: ["add", "x"] })
  expect(COMMANDS).toContain(MEMORY_COMMAND)
})

// What would otherwise open the app, or send a typo to a model.
test("a typo and words that do not go together are refused", () => {
  expect(wrong("--hlep")).toBe("Unknown option --hlep. Did you mean --help?")
  expect(wrong("--contniue")).toContain("--continue")
  expect(wrong("--zzz")).toBe("Unknown option --zzz.")
  expect(wrong("provider")).toBe("Unknown command provider. Did you mean yellowcode providers?")
  expect(wrong("help")).toContain("--help")
  expect(wrong("fix", "this")).toContain("quotes")
  expect(wrong("--no-mods", "update")).toContain("goes first")
  expect(wrong("--model")).toContain("takes a value")
  expect(wrong("-c", "-r", "x")).toContain("not both")
  expect(wrong("--resume", "--model", "x", "--", "hi")).toContain("takes no message")
  expect(wrong("--resume", "--model", "x")).toContain("takes no --model")
  expect(wrong("--version", "hi")).toContain("only prints")
  expect(wrong("--replay", "a.jsonl", "-c")).toContain("takes no --continue")
  expect(wrong("--speed", "2")).toContain("--replay")
})
