// What the mock model answers Grok in each scenario, by a piece of the prompt, with Grok's own tool names.
import type { Output, Script } from "../pi/mock.ts"

const call = (name: string, args: Record<string, unknown>): Output => ({ type: "call", name, arguments: args })
const text = (value: string): Output => ({ type: "text", text: value })
const shell = (command: string, description: string) => call("Shell", { command, description })
const echo = (server: string, value: string) =>
  call("CallMcpTool", { server, toolName: "echo", arguments: { text: value } })

export const grokScript: Script = {
  threads: [
    {
      match: "Read hello.txt",
      steps: [
        [{ type: "reasoning", text: "I should read the file first." }, call("Read", { path: "hello.txt" })],
        [text("marmalade")],
      ],
    },
    {
      match: "replace marmalade",
      steps: [
        [call("StrReplace", { path: "hello.txt", old_string: "marmalade", new_string: "quince" })],
        [text("done")],
      ],
    },
    { match: "cp hello.txt", steps: [[shell("ls -a && cp hello.txt copy.txt", "List and copy")], [text("done")]] },
    { match: "Create notes.txt", steps: [[call("Write", { path: "notes.txt", contents: "hi\n" })], [text("refused")]] },
    { match: "sleep 47.25", steps: [[shell("sleep 47.25", "Sleep")], [text("done")]] },
    { match: "sleep 4", steps: [[shell("sleep 4", "Sleep")], [text("done, and the word is plum")]] },
    { match: "Which colour is this image", steps: [[text("Red")]] },
    { match: "Which colour did you say", steps: [[text("Red")]] },
    { match: "MCP server ycstdio", steps: [[echo("ycstdio", "one")], [echo("ychttp", "two")], [text("done")]] },
    {
      match: "Plan how to add",
      steps: [
        [
          call("CreatePlan", {
            name: "Add README",
            overview: "One new file.",
            plan: "# Add README\n\n1. Create README.md\n2. Name the project demo in it\n",
            todos: [{ id: "create", content: "Create README.md" }],
          }),
        ],
        [text("The plan is ready.")],
      ],
    },
    {
      match: "tea or coffee",
      steps: [
        [
          call("AskQuestion", {
            title: "Drink",
            questions: [
              {
                id: "drink",
                prompt: "Tea or coffee?",
                options: [
                  { id: "tea", label: "Tea" },
                  { id: "coffee", label: "Coffee" },
                ],
              },
            ],
          }),
        ],
        [text("Tea")],
      ],
    },
    {
      match: "Start a subagent",
      steps: [
        [
          call("Task", {
            description: "Read hello.txt",
            prompt: "Report the word in the file",
            subagent_type: "explore",
            run_in_background: false,
          }),
        ],
        [text("done")],
      ],
    },
    { match: "Report the word", steps: [[call("Read", { path: "hello.txt" })], [text("The word is marmalade.")]] },
    { match: "word: ok", steps: [[text("ok")]] },
  ],
}
