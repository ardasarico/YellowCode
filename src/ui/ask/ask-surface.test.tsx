import { afterEach, expect, test } from "bun:test"
import { KeyEvent, parseKeypress } from "@opentui/core"
import { testRender } from "@opentui/solid"
import type { AskOption, AskReply, FormField, QuestionPage } from "../../agent/ask.ts"
import type { Ask } from "../../session/types.ts"
import { AskSurface, type AskViewProps } from "./ask-surface.tsx"
import { choiceOf } from "./permission-band.tsx"
import { answersFrom } from "./question-ask.tsx"
import { moments, pass } from "./test-clock.ts"
import { noteKey, takeTyped } from "./typing.ts"

const CAPS = { askNote: true }
type OpenText = NonNullable<AskViewProps["onOpenText"]>

const option = { label: null, subject: null, note: false, endsTurn: false, mode: null }
const YES: AskOption = { ...option, id: "yes", effect: "allow", lasts: "once" }
const NO: AskOption = { ...option, id: "no", effect: "deny", lasts: "once", note: true }

const choice = (label: string, image: string | null = null) => ({ label, description: null, preview: null, image })
const page = (question: string, header: string, options: string[], more: Partial<QuestionPage> = {}): QuestionPage => ({
  key: question,
  header,
  question,
  multi: false,
  gallery: false,
  custom: true,
  options: options.map((label) => choice(label)),
  ...more,
})

const ask: Ask = {
  kind: "ask",
  id: "ask-1",
  requestId: "request-1",
  toolUseId: "tool-1",
  toolName: "Bash",
  toolKind: "shell",
  server: null,
  displayName: "Bash",
  input: { command: "rm -rf old-build" },
  target: "rm -rf old-build",
  writes: [],
  description: "",
  reason: "",
  options: [YES, NO],
  questions: null,
  plan: null,
  defaultToNo: false,
  safetyCheck: false,
  status: "pending",
  answers: {},
  notes: {},
  denial: "",
  why: null,
  note: "",
}

// An ask takes no answer in its first half second.
const wait = () => pass(1000)
// The next test's Enter is no second press of this one's.
afterEach(wait)
// The app notes every key before any other handler sees it.
const note = (sequence: string) => {
  const key = parseKeypress(sequence)
  if (key) noteKey(new KeyEvent(key))
}
// A digit or letter that answers waits a moment for more text.
const alone = () => Bun.sleep(450)

test("an ask sends only its first response", async () => {
  const sent: AskReply[] = []
  const setup = await testRender(
    () => <AskSurface caps={CAPS} agent="Claude" ask={ask} width={80} onAnswer={(_, reply) => sent.push(reply)} />,
    {
      width: 80,
      height: 20,
    },
  )
  wait()
  setup.mockInput.pressKey("1")
  setup.mockInput.pressEnter()
  expect(sent).toHaveLength(0)
  await alone()
  setup.mockInput.pressEscape()
  expect(sent).toHaveLength(1)
  expect(sent[0]).toEqual({ type: "option", option: "yes", note: null })
  setup.renderer.destroy()

  const pressOne = async (severe: Partial<Ask>) => {
    const risky = await testRender(
      () => (
        <AskSurface
          caps={CAPS}
          agent="Claude"
          ask={{ ...ask, ...severe }}
          width={80}
          onAnswer={(_, reply) => sent.push(reply)}
        />
      ),
      { width: 80, height: 20 },
    )
    wait()
    risky.mockInput.pressKey("1")
    await alone()
    risky.renderer.destroy()
  }
  await pressOne({ defaultToNo: true })
  await pressOne({ safetyCheck: true })
  expect(sent).toHaveLength(1)
})

const HIDING = `safe${"\r".repeat(30)}\u2028\u001B]0;evil\u0007 end`
const hunk = { oldStart: 0, oldLines: 0, newStart: 1, newLines: 2, lines: [`+${HIDING}`, "+next"] }

test.each([
  ["command", { target: `${HIDING}\nnext` }],
  ["change", { target: "/a", toolKind: "edit" as const, diff: [{ path: "/a", hunks: [hunk] }] }],
])("no character in a %s hides what comes after it", async (_, more) => {
  const setup = await testRender(
    () => <AskSurface caps={CAPS} agent="Claude" ask={{ ...ask, ...more }} width={80} rows={14} onAnswer={() => {}} />,
    { width: 80, height: 14 },
  )
  await setup.renderOnce()
  expect(setup.captureCharFrame()).toContain("␍␤␛]0;evil␇ end")
  expect(setup.captureCharFrame()).toContain("next")
  setup.renderer.destroy()
})

test("a severe ask starts on the no that lasts once, wherever it sits", async () => {
  const sent: AskReply[] = []
  const always: AskOption = { ...NO, id: "never", lasts: "everywhere", note: false }
  const setup = await testRender(
    () => (
      <AskSurface
        caps={CAPS}
        agent="Claude"
        ask={{ ...ask, defaultToNo: true, options: [YES, NO, always] }}
        width={80}
        onAnswer={(_, reply) => sent.push(reply)}
      />
    ),
    { width: 80, height: 20 },
  )
  wait()
  setup.mockInput.pressEnter()
  expect(sent).toEqual([{ type: "option", option: "no", note: null }])
  setup.renderer.destroy()
})

test("the keys still typed at the prompt as an ask appears do not answer it until they pause", async () => {
  const sent: AskReply[] = []
  pass(1000)
  const to = moments()
  note("a")
  const setup = await testRender(
    () => <AskSurface caps={CAPS} agent="Claude" ask={ask} width={80} onAnswer={(_, reply) => sent.push(reply)} />,
    {
      width: 80,
      height: 20,
    },
  )
  const press = async (at: number) => {
    to(at)
    note("1")
    setup.mockInput.pressKey("1")
    await alone()
  }
  await press(400)
  await press(1300)
  expect(sent).toHaveLength(0)
  await press(2400)
  expect(sent).toHaveLength(1)
  setup.renderer.destroy()
})

test("the key after an answer goes to the next ask, but not the second press of a double one", async () => {
  const sent: AskReply[] = []
  const surface = (requestId: string) =>
    testRender(
      () => (
        <AskSurface
          caps={CAPS}
          agent="Claude"
          ask={{ ...ask, requestId }}
          width={80}
          onAnswer={(_, reply) => sent.push(reply)}
        />
      ),
      { width: 80, height: 20 },
    )
  pass(1000)
  const to = moments()
  const press = (setup: Awaited<ReturnType<typeof surface>>, at: number) => {
    to(at)
    note("\r")
    setup.mockInput.pressEnter()
  }
  const first = await surface("request-1")
  press(first, 1000)
  first.renderer.destroy()
  const second = await surface("request-2")
  press(second, 1200)
  expect(sent).toHaveLength(1)
  press(second, 1700)
  expect(sent).toHaveLength(2)
  second.renderer.destroy()
})

const show = (more: Partial<Ask>, sent: AskReply[], rest: { rows?: number; onOpenText?: OpenText } = {}) =>
  testRender(
    () => (
      <AskSurface
        caps={CAPS}
        agent="Claude"
        ask={{ ...ask, ...more }}
        width={80}
        onAnswer={(_, reply) => sent.push(reply)}
        {...rest}
      />
    ),
    { width: 80, height: 30, kittyKeyboard: true },
  )

// How long the next ask takes no Enter when one comes every `gap` ms, the first of them before it is there.
async function answeredAfter(gap: number): Promise<number | null> {
  const sent: AskReply[] = []
  pass(10_000)
  const to = moments()
  const press = (setup: Awaited<ReturnType<typeof show>>, at: number) => {
    to(1000 + at)
    note("\r")
    setup.mockInput.pressEnter()
  }
  const first = await show({}, sent)
  press(first, 0)
  first.renderer.destroy()
  to(1000 + gap)
  note("\r")
  const second = await show({ requestId: "request-2" }, sent)
  let after = 0
  while (sent.length === 1 && after < 5000) press(second, gap + (after += gap))
  second.renderer.destroy()
  return sent.length === 2 ? after : null
}

test("Enters that go on after an answer reach the next ask, and a held Enter answers none", async () => {
  expect(await answeredAfter(30)).toBe(null)
  expect(await answeredAfter(150)).toBe(600)
  expect(await answeredAfter(400)).toBe(800)
})

const BANDS: Record<string, Partial<Ask>> = {
  permission: {},
  plan: { toolKind: "plan", plan: { text: "1. Add the flag", path: null } },
  question: { toolKind: "question", options: [], questions: { pages: [page("Where?", "Storage", ["JSON"])] } },
  matrix: {
    toolKind: "question",
    options: [],
    questions: { matrix: { question: "Keep?", header: "File", rows: ["A"], scale: ["Yes", "No"] } },
  },
}
for (const [name, band] of Object.entries(BANDS))
  test(`a ${name} band is answered by a plain Enter only, and not at once`, async () => {
    const sent: AskReply[] = []
    const setup = await show(band, sent)
    const enter = (modifiers = {}) => setup.mockInput.pressEnter(modifiers)
    enter()
    expect(sent).toHaveLength(0)
    wait()
    for (const modifiers of [{ ctrl: true }, { meta: true }, { shift: true }, { super: true }]) enter(modifiers)
    await setup.mockInput.pressKeys(["\n"])
    expect(sent).toHaveLength(0)
    enter()
    expect(sent).toHaveLength(1)
    setup.renderer.destroy()
  })

for (const [name, band] of Object.entries(BANDS))
  test(`a message typed at a ${name} band answers nothing`, async () => {
    const sent: AskReply[] = []
    const setup = await show(band, sent)
    wait()
    for (const text of ["fix the bug in the parser for me", "1 more thing", "a new test", "Now vary it"]) {
      wait()
      void setup.mockInput.typeText(text)
      setup.mockInput.pressEnter()
    }
    wait()
    void setup.mockInput.pasteBracketedText("fix it")
    setup.mockInput.pressEnter()
    await alone()
    expect(sent).toHaveLength(0)
    wait()
    setup.mockInput.pressEnter()
    expect(sent).toHaveLength(1)
    setup.renderer.destroy()
  })

test("a digit only moves the cursor on the folder question, and Enter answers it after a pause", async () => {
  const sent: AskReply[] = []
  const setup = await show({ requestId: "folder-trust-1" }, sent)
  wait()
  takeTyped()
  await setup.mockInput.typeText("early words 1")
  wait()
  setup.mockInput.pressKey("2")
  setup.mockInput.pressEnter()
  await alone()
  expect(sent).toHaveLength(0)
  wait()
  setup.mockInput.pressEnter()
  expect(sent).toEqual([{ type: "option", option: "no", note: null }])
  // The digit was no text for the prompt; the words before it were.
  expect(takeTyped()).toBe(" early words 1")
  setup.renderer.destroy()
})

test("a no with a note goes out on a plain Enter only", async () => {
  const sent: AskReply[] = []
  const setup = await show({}, sent)
  wait()
  setup.mockInput.pressKey("n")
  await setup.mockInput.typeText("use trash")
  setup.mockInput.pressEnter({ meta: true })
  await setup.mockInput.pressKeys(["\n"])
  expect(sent).toHaveLength(0)
  setup.mockInput.pressEnter()
  expect(sent).toEqual([{ type: "option", option: "no", note: "use trash" }])
  setup.renderer.destroy()
})

test("a short band keeps the command and says what it cut, and v opens the whole of it", async () => {
  const target = Array.from({ length: 20 }, (_, index) => `step ${index + 1}`).join("\n")
  const opened: Parameters<OpenText>[0][] = []
  const description = "word ".repeat(60).trim()
  const setup = await show({ target, description, reason: "Not on the allow list" }, [], {
    rows: 6,
    onOpenText: (texts) => opened.push(texts),
  })
  await setup.renderOnce()
  const lines = setup.captureCharFrame().split("\n")
  const at = (text: string) => lines.findIndex((line) => line.includes(text))
  expect(at("step 1")).toBe(1)
  expect(lines[2]).toContain("… 19 more lines · v see all")
  expect(at("2. No")).toBe(4)
  setup.mockInput.pressKey("v")
  expect(opened[0]).toEqual([
    { path: "command.sh", text: target },
    { path: "about.txt", title: "Bash", text: `${description}\n\nNot on the allow list` },
  ])
  setup.renderer.destroy()
})

test("a change whose file did not fit is announced", async () => {
  const lines = Array.from({ length: 10 }, () => "+new")
  const hunks = [{ oldStart: 1, oldLines: 0, newStart: 1, newLines: 10, lines }]
  const diff = ["a", "b", "c"].map((path) => ({ path, hunks }))
  const setup = await show({ toolKind: "edit", target: "a", diff }, [])
  await setup.renderOnce()
  expect(setup.captureCharFrame()).toContain("… 2 more files · v see all")
  setup.renderer.destroy()
})

const words = (more: Partial<AskOption>) => {
  const shown = choiceOf({ ...YES, ...more })
  return `${shown.before}${shown.subject}${shown.after}`
}

test("an option without a label reads as words, with what a lasting one covers and for how long", () => {
  expect(words({})).toBe("Yes")
  expect(words({ effect: "deny" })).toBe("No")
  expect(words({ lasts: "session", subject: "edits" })).toBe("Yes, and allow edits for this session")
  expect(words({ lasts: "everywhere", subject: "/tmp/x/**" })).toBe("Yes, and always allow /tmp/x/** in every project")
  expect(words({ lasts: "project", subject: "cat <<EOF\nhi\nEOF" })).toBe("Yes, and always allow cat <<EOF… here")
  expect(words({ lasts: "session", label: "Allow for this chat" })).toBe("Allow for this chat")
})

test("question answers keep option order, take the typed answer and send only notes of chosen options, by name", () => {
  const options = ["JSON", "TOML", "YAML"]
  const pages = [page("Where?", "Storage", options), page("Which?", "Formats", options, { multi: true })]
  const state = {
    page: 2,
    focus: [3, 0],
    chosen: [[], [2, 0]],
    own: [" a shared file ", "INI"],
    notes: [
      ["unchosen", "", ""],
      ["keep it small", "unchosen", "strict"],
    ],
    extra: "",
  }
  expect(answersFrom(pages, state)).toEqual({
    values: { "Where?": ["a shared file"], "Which?": ["JSON", "YAML", "INI"] },
    fields: {},
    notes: { "Which?": "JSON: keep it small; YAML: strict" },
    note: "",
  })
  const one = { ...state, chosen: [[], [2]], own: ["", ""] }
  expect(answersFrom(pages, one).notes).toEqual({ "Which?": "strict" })
})

test("arrows on the own-answer row edit the text instead of switching question", async () => {
  const questions = { pages: [page("Where?", "Storage", ["JSON"]), page("Which?", "Formats", ["JSON"])] }
  const sent: AskReply[] = []
  const setup = await testRender(
    () => (
      <AskSurface
        caps={CAPS}
        agent="Claude"
        ask={{ ...ask, toolName: "AskUserQuestion", toolKind: "question", options: [], questions }}
        width={80}
        onAnswer={(_, reply) => sent.push(reply)}
      />
    ),
    { width: 80, height: 30 },
  )
  setup.mockInput.pressArrow("down")
  await setup.mockInput.typeText("ac")
  setup.mockInput.pressArrow("left")
  await setup.mockInput.typeText("b")
  setup.mockInput.pressArrow("right")
  setup.mockInput.pressArrow("right")
  await setup.renderOnce()
  expect(setup.captureCharFrame()).toContain("Where?")
  expect(setup.captureCharFrame()).toContain("abc")
  setup.renderer.destroy()
})

test("a closed question offers no typed answer and the cursor stops on its last option", async () => {
  const questions = { pages: [page("Where?", "Storage", ["JSON", "TOML"], { custom: false })] }
  const sent: AskReply[] = []
  const setup = await testRender(
    () => (
      <AskSurface
        caps={CAPS}
        agent="Claude"
        ask={{ ...ask, toolName: "AskUserQuestion", toolKind: "question", options: [], questions }}
        width={80}
        onAnswer={(_, reply) => sent.push(reply)}
      />
    ),
    { width: 80, height: 30 },
  )
  await setup.renderOnce()
  expect(setup.captureCharFrame()).not.toContain("type your own answer")
  wait()
  setup.mockInput.pressArrow("down")
  setup.mockInput.pressArrow("down")
  setup.mockInput.pressEnter()
  expect(sent[0]).toEqual({
    type: "answers",
    answers: { values: { "Where?": ["TOML"] }, fields: {}, notes: {}, note: "" },
  })
  setup.renderer.destroy()
})

test("Enter in a matrix picks the step and goes to the next open row, then sends", async () => {
  const matrix = { question: "Keep?", header: "File", rows: ["A", "B", "C"], scale: ["Yes", "No", "Unsure"] }
  const sent: AskReply[] = []
  const setup = await testRender(
    () => (
      <AskSurface
        caps={CAPS}
        agent="Claude"
        ask={{ ...ask, toolName: "ask", toolKind: "question", options: [], questions: { matrix } }}
        width={80}
        onAnswer={(_, reply) => sent.push(reply)}
      />
    ),
    { width: 80, height: 30 },
  )
  wait()
  setup.mockInput.pressKey("2")
  setup.mockInput.pressEnter()
  expect(sent).toHaveLength(0)
  setup.mockInput.pressKey("n")
  await setup.mockInput.typeText("later")
  setup.mockInput.pressEnter()
  setup.mockInput.pressKey("3")
  setup.mockInput.pressEnter()
  expect(sent[0]).toEqual({
    type: "answers",
    answers: { values: { A: ["No"], B: ["No"], C: ["Unsure"] }, fields: {}, notes: { C: "later" }, note: "" },
  })
  setup.renderer.destroy()
})

test("a gallery picks a design with ←→ and keeps its note", async () => {
  const options = ["Dusk", "Petal", "Ember"].map((label) => choice(label, `missing/${label}.png`))
  const questions = { pages: [{ ...page("Which theme?", "Theme", []), gallery: true, options }] }
  const sent: AskReply[] = []
  const setup = await testRender(
    () => (
      <AskSurface
        caps={CAPS}
        agent="Claude"
        ask={{ ...ask, toolName: "ask", toolKind: "question", options: [], questions }}
        width={100}
        onAnswer={(_, reply) => sent.push(reply)}
      />
    ),
    { width: 100, height: 40 },
  )
  wait()
  setup.mockInput.pressArrow("right")
  setup.mockInput.pressKey("n")
  await setup.mockInput.typeText("warm")
  setup.mockInput.pressEnter()
  setup.mockInput.pressEnter()
  expect(sent[0]).toEqual({
    type: "answers",
    answers: { values: { "Which theme?": ["Petal"] }, fields: {}, notes: { "Which theme?": "warm" }, note: "" },
  })
  setup.renderer.destroy()
})

const frameOf = async (more: Partial<Ask>, height: number) => {
  const setup = await testRender(
    () => (
      <AskSurface caps={CAPS} agent="Codex" ask={{ ...ask, ...more }} width={60} rows={height} onAnswer={() => {}} />
    ),
    { width: 60, height },
  )
  await setup.renderOnce()
  const frame = setup.captureCharFrame()
  setup.renderer.destroy()
  return frame
}

test("a short terminal keeps the folder a command runs in, and a description keeps the server's name", async () => {
  const elsewhere = await frameOf({ folder: "/elsewhere/build", description: "Clean the build output" }, 7)
  expect(elsewhere).toContain("in /elsewhere/build")
  expect(elsewhere).toContain("rm -rf old-build")
  const mcp = await frameOf({ server: "db", description: "Reads one row of the table and nothing more" }, 12)
  expect(mcp).toContain("db MCP server")
})

const formField = (key: string, title: string, control: FormField["control"]): FormField => {
  return { key, title, description: null, control, required: key === "port", default: null, when: [] }
}

test("a form is filled in field by field at 40x15: the guard holds, and no and leaving stay apart", async () => {
  const sent: AskReply[] = []
  const port = formField("port", "Port", { type: "number", integer: true, min: null, max: null })
  const fields = [port, formField("live", "Live", { type: "toggle" })]
  const questions = { form: { title: "Connect the database", fields } }
  const no = { ...NO, id: "decline", note: false }
  const open = () =>
    testRender(
      () => (
        <AskSurface
          caps={CAPS}
          agent="Codex"
          ask={{ ...ask, toolKind: "question", displayName: "db", options: [no], questions }}
          width={40}
          onAnswer={(_, reply) => sent.push(reply)}
        />
      ),
      { width: 40, height: 15 },
    )
  const setup = await open()
  const frame = async () => {
    await setup.renderOnce()
    return setup.captureCharFrame()
  }
  expect(await frame()).toContain("Port")
  // Too soon after the ask showed up.
  setup.mockInput.pressEnter()
  wait()
  setup.mockInput.pressEnter()
  expect(await frame()).toContain("this one needs an answer")
  wait()
  await setup.mockInput.typeText("5432")
  wait()
  setup.mockInput.pressEnter()
  expect(await frame()).toContain("Live")
  wait()
  setup.mockInput.pressEnter()
  expect(await frame()).toContain("❯ Submit")
  // Each value can be reached from there, however short the terminal.
  setup.mockInput.pressArrow("up")
  setup.mockInput.pressArrow("up")
  expect(await frame()).toContain("❯ Port: 5432")
  setup.mockInput.pressArrow("down")
  setup.mockInput.pressArrow("down")
  wait()
  setup.mockInput.pressEnter()
  expect(sent).toEqual([
    { type: "answers", answers: { values: {}, fields: { port: 5432, live: true }, notes: {}, note: "" } },
  ])
  setup.renderer.destroy()

  const again = await open()
  wait()
  again.mockInput.pressEscape()
  await Bun.sleep(50)
  expect(sent[1]).toEqual({ type: "declined", chat: false })
  again.renderer.destroy()
})
