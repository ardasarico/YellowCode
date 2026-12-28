// What the mock model answers fx in each scenario, by a piece of the prompt, with fx's own tool names.
import type { Output, Script } from "../pi/mock.ts"

const call = (name: string, args: Record<string, unknown>): Output => ({ type: "call", name, arguments: args })
const text = (value: string): Output => ({ type: "text", text: value })
const shell = (command: string) => call("shell", { action: "run", command })

export const fxScript: Script = {
  threads: [
    {
      match: "Read hello.txt",
      steps: [
        [{ type: "reasoning", text: "I should read the file first." }, call("read_file", { path: "hello.txt" })],
        [text("marmalade")],
      ],
    },
    {
      match: "replace marmalade",
      steps: [
        [call("edit_file", { path: "hello.txt", old_string: "marmalade", new_string: "quince" })],
        [text("done")],
      ],
    },
    { match: "cp hello.txt", steps: [[shell("ls -a && cp hello.txt copy.txt")], [text("done")]] },
    {
      match: "Create notes.txt",
      steps: [[call("write_file", { path: "notes.txt", content: "hi\n" })], [text("refused")]],
    },
    { match: "sleep 47.25", steps: [[shell("sleep 47.25")], [text("done")]] },
    { match: "sleep 4", steps: [[shell("sleep 4")], [text("done")]] },
    { match: "word plum", steps: [[text("done, and the word is plum")]] },
    { match: "Which colour is this image", steps: [[text("Red")]] },
    { match: "Which colour did you say", steps: [[text("Red")]] },
    {
      match: "MCP server ycstdio",
      steps: [[call("mcp_ycstdio_echo", { text: "one" })], [call("mcp_ychttp_echo", { text: "two" })], [text("done")]],
    },
    {
      match: "tea or coffee",
      steps: [
        [
          call("ask_user_question", {
            questions: [
              {
                question: "Tea or coffee?",
                options: [{ label: "Tea", description: "With milk" }, { label: "Coffee" }],
              },
            ],
          }),
        ],
        [text("Tea")],
      ],
    },
    { match: "word: ok", steps: [[text("ok")]] },
  ],
}
