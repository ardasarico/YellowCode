import type { BoxRenderable } from "@opentui/core"
import { testRender } from "@opentui/solid"
import { afterEach, expect, test } from "bun:test"
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createComponent, createSignal, For, type JSX } from "solid-js"
import { createModHost, type ModAgent, type ModHost } from "./host.ts"
import { createLoadGuard, type LoadGuard } from "./load-guard.ts"
import { modOfElement, ModView } from "./mod-view.tsx"
import { overridable } from "./overridable.tsx"
import { beforeSend, emitModEvent, modSections, onModError } from "./registry.ts"
import { linkRuntime } from "./runtime.ts"

// Each broken mod is source text loaded as a user's is, as nothing checks a mod's types.

const settle = (ms = 30) => new Promise((resolve) => setTimeout(resolve, ms))

const agent = (clientTools: "live" | "none"): ModAgent => ({
  id: "claude",
  name: "Claude Code",
  caps: { clientTools, mcpServers: "live" },
})

// Shared with the mods' code.
const [late, setLate] = createSignal(false)
const heard: string[] = []
const elements: BoxRenderable[] = []
Object.assign(globalThis, { modTest: { late, heard, elements } })

function modsFolder(mods: Record<string, string>): string {
  const folder = join(mkdtempSync(join(tmpdir(), "yellowcode-mods-")), "mods")
  mkdirSync(folder, { recursive: true })
  linkRuntime(folder)
  for (const [id, source] of Object.entries(mods)) {
    mkdirSync(join(folder, id))
    const manifest = { id, name: id, version: "1.0.0", api: "^1", agents: "any", entry: "index.tsx" }
    writeFileSync(join(folder, id, "yellowcode-mod.json"), JSON.stringify(manifest))
    writeFileSync(join(folder, id, "index.tsx"), source)
  }
  return folder
}

// A mod with this setup, and this at the top of its file.
const mod = (setup: string, top = "") => `import { createEffect, createSignal, Show } from "solid-js"
import { defineMod } from "yellowcode/mod"
const { late, heard, elements } = (globalThis as any).modTest
${top}
export default defineMod({ setup(mod: any) { ${setup} } })`

const on = (body: string) => mod(`mod.events.on("message-sent", ${body})`)
const change = (body: string) => mod(`mod.overrides.beforeSend(${body})`)
const wrap = (body: string) => mod(`mod.overrides.wrap("system-row", ${body})`)
const section = (view: string) => mod(`mod.sidebar.add({ id: "s", title: "S", view: ${view} })`)

let running: ModHost | null = null
afterEach(() => {
  running?.unloadAll()
  running = null
  heard.length = 0
  setLate(false)
})

async function start(folder: string, clientTools: "live" | "none" = "live", guard?: LoadGuard): Promise<ModHost> {
  const host = createModHost({ folder, disabled: () => [], saveDisabled: () => {}, setupLimitMs: 100, guard })
  running?.unloadAll()
  running = host
  onModError((id, error) => host.fail(id, error))
  host.discover(agent(clientTools))
  await host.loadAll()
  return host
}

// By id: "on", or why it is off.
const states = (host: ModHost) =>
  Object.fromEntries(host.entries.map((entry) => [entry.id, entry.error?.message ?? entry.problem ?? entry.status]))

async function shown(view: () => JSX.Element): Promise<{ frame: () => Promise<string>; end: () => void }> {
  const setup = await testRender(view, { width: 40, height: 6 })
  return {
    async frame() {
      await settle()
      await setup.renderOnce()
      return setup.captureCharFrame()
    },
    end: () => setup.renderer.destroy(),
  }
}

function RowBase(props: { text: string; secret: string }) {
  const text = () => {
    if (props.text === "the app breaks") throw new Error("the app's")
    return `row ${props.text.trim()}`
  }
  return <text>{text()}</text>
}
const Row = overridable("system-row", RowBase, {
  read: (props) => ({
    level: "info",
    get text() {
      return props.text
    },
    detail: [],
  }),
  change: (props, changes) => ({ secret: props.secret, text: changes.text ?? props.text }),
})

test("every way to fail at load leaves the other mods running, with the reason kept", async () => {
  const host = await start(
    modsFolder({
      "a-top": mod("", `throw new Error("at the top")`),
      "b-import": mod("", `import { gone } from "@opentui/core"\nconsole.log(gone)`),
      "c-waits": mod("", "await new Promise(() => {})"),
      "d-text": mod(`throw "a text"`),
      "e-effect": mod(`createEffect(() => { throw new Error("in an effect") })`),
      "f-event": mod(`mod.events.on("focus", () => {})`),
      "g-command": mod(`mod.commands.add({ name: "x", run() {} })`),
      "h-rejects": mod(`return Promise.reject(new Error("rejected"))`),
      "i-later": mod(`createEffect(() => { if (late()) throw new Error("later") })`),
      "j-fine": mod(""),
    }),
  )
  setLate(true)
  await settle()
  const { "b-import": missing, ...others } = states(host)
  expect(missing).toContain("'gone' not found")
  expect(others).toEqual({
    "a-top": "Error: at the top",
    "c-waits": "Error: loading its files did not finish in 0.1 s",
    "d-text": "Error: a text",
    "e-effect": "Error: in an effect",
    "f-event": 'Error: there is no event "focus"',
    "g-command": "Error: description of /x must be a string",
    "h-rejects": "Error: rejected",
    "i-later": "Error: later",
    "j-fine": "on",
  })
})

test("tools on an agent that takes none stop the mod there and then, unless it asks first", async () => {
  const tool = `mod.tools.add({ name: "t", description: "", inputSchema: {}, run: () => "" }); heard.push(mod.id)`
  const host = await start(modsFolder({ asks: mod(`if (mod.tools.supported) { ${tool} }`), adds: mod(tool) }), "none")
  expect(states(host)).toEqual({ adds: "Claude Code takes no tools from mods", asks: "on" })
  expect(heard).toEqual([])
})

test("a mod YellowCode did not get past loading stays off until it is reloaded or updated", async () => {
  const folder = modsFolder({ loops: mod(""), other: mod("") })
  const marks = join(folder, "..", "mod-loading")
  mkdirSync(marks)
  // A process that is over by now.
  const { pid } = Bun.spawnSync(["true"])
  const mark = (version: string) =>
    writeFileSync(join(marks, "loops.json"), JSON.stringify({ pid, at: Date.now(), version }))
  mark("1.0.0")
  const stuck = { loops: "YellowCode did not get past loading it last time · reload to try again", other: "on" }
  expect(states(await start(folder, "live", createLoadGuard(marks)))).toEqual(stuck)
  const host = await start(folder, "live", createLoadGuard(marks))
  expect(states(host)).toEqual(stuck)
  await host.reload("loops")
  expect(states(host)).toEqual({ loops: "on", other: "on" })
  expect(existsSync(join(marks, "loops.json"))).toBe(false)
  mark("0.9.0")
  expect(states(await start(folder, "live", createLoadGuard(marks)))).toEqual({ loops: "on", other: "on" })
})

test("a handler that throws or rejects turns its own mod off", async () => {
  const host = await start(
    modsFolder({
      throws: on(`() => { throw new Error("a") }`),
      rejects: on(`async () => { throw new Error("b") }`),
      works: on("({ text }) => void heard.push(text)"),
    }),
  )
  emitModEvent("message-sent", { text: "hi" })
  await settle()
  expect(states(host)).toEqual({ throws: "Error: a", rejects: "Error: b", works: "on" })
  expect(heard).toEqual(["hi"])
})

test("before-send runs in order, may take its time, and a mod that breaks or never answers is skipped", async () => {
  const host = await start(modsFolder({ "a-first": change("(text) => text + ' 1'") }))
  expect(beforeSend("a")).toBe("a 1")
  host.unloadAll()
  const more = await start(
    modsFolder({
      "a-slow": change("async (text) => { await Bun.sleep(5); return text + ' 1' }"),
      "b-throws": change(`() => { throw new Error("no") }`),
      "c-wrong": change("async () => 5"),
      "d-hangs": change("() => new Promise(() => {})"),
      "e-last": change("(text) => text === 'stop 1' ? null : text + ' 2'"),
    }),
  )
  expect(await beforeSend("a", 20)).toBe("a 1 2")
  await settle()
  expect(states(more)).toEqual({
    "a-slow": "on",
    "b-throws": "Error: no",
    "c-wrong": "Error: before-send must give the text or null",
    "d-hangs": "Error: before-send did not finish in 0.02 s",
    "e-last": "on",
  })
  expect(await beforeSend("stop", 20)).toBeNull()
})

test("wraps read only the public props, nest in load order, and what one changes holds for the ones inside it", async () => {
  await start(
    modsFolder({
      "a-inner": wrap(`(Original) => (props) => {
        heard.push(Object.keys(props).toSorted().join())
        return <box><text>{"inner " + props.text}</text><Original /></box>
      }`),
      "b-outer": wrap(`(Original) => (props) => <Original {...props} text={props.text + "!"} secret="taken" />`),
    }),
  )
  const screen = await shown(() => <Row text="one" secret="" />)
  const frame = await screen.frame()
  expect(frame).toContain("inner one!")
  expect(frame).toContain("row one!")
  expect(heard).toEqual(["detail,level,text"])
  screen.end()
})

test("a wrap that breaks in any way gives way to the part below it", async () => {
  const broken = {
    "is an error": wrap(`() => () => { throw new Error("no") }`),
    "is a text": wrap(`() => () => { throw "no" }`),
    "no component": wrap("() => undefined"),
    "no element": wrap(`() => () => ({ not: "an element" })`),
    "an element that is gone": wrap("() => () => <gone_element />"),
    "a wrong text for the part": wrap("(Original) => () => <Original text={5} />"),
    later: wrap(`() => () => {
      createEffect(() => { if (late()) throw new Error("later") })
      return <text>for now</text>
    }`),
  }
  for (const [what, source] of Object.entries(broken)) {
    // oxlint-disable-next-line no-await-in-loop
    const host = await start(modsFolder({ broken: source, works: wrap("(Original) => () => <Original />") }))
    // oxlint-disable-next-line no-await-in-loop
    const screen = await shown(() => <Row text="one" secret="" />)
    // oxlint-disable-next-line no-await-in-loop
    await screen.frame()
    setLate(true)
    // oxlint-disable-next-line no-await-in-loop
    expect(await screen.frame(), what).toContain("row one")
    expect([what, host.entries.map((entry) => entry.status)]).toEqual([what, ["failed", "on"]])
    setLate(false)
    screen.end()
  }
})

test("what the app itself breaks is not put on the mod around it", async () => {
  const host = await start(modsFolder({ innocent: wrap("(Original) => () => <Original />") }))
  const screen = await shown(() => <ModView mod="outside" view={() => <Row text="the app breaks" secret="" />} />)
  await screen.frame()
  expect(states(host)).toEqual({ innocent: "on" })
  screen.end()
})

test("a mod's view that breaks leaves the rest drawn, and its elements are known as its own", async () => {
  const host = await start(
    modsFolder({
      breaks: section(`() => <box ref={(box) => elements.push(box)}>
        <Show when={late()} fallback={<text>first</text>}>{(() => { throw "later" })()}</Show>
      </box>`),
      works: section("() => <text>second</text>"),
    }),
  )
  const screen = await shown(() => (
    <box>
      <text>the app</text>
      <For each={modSections()}>
        {(entry) => <ModView mod={entry.mod} view={() => createComponent(entry.view, { width: 10 })} />}
      </For>
    </box>
  ))
  expect(await screen.frame()).toMatch(/the app\s+first\s+second/)
  expect(modOfElement(elements[0])).toBe("breaks")
  expect(modOfElement(elements[0]?.parent)).toBeNull()
  setLate(true)
  expect(await screen.frame()).toMatch(/the app\s+second/)
  expect(states(host)).toEqual({ breaks: "Error: later", works: "on" })
  screen.end()
})
