import { afterEach, expect, test } from "bun:test"
import { cpSync, mkdirSync, mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { basename, join } from "node:path"
import { createModHost } from "./host.ts"
import { emitModEvent, modCommands, onModNotify, setAppBridge } from "./registry.ts"
import { linkRuntime } from "./runtime.ts"

// The official Notify mod against a server on this machine; nothing here reaches ntfy.sh.
const NOTIFY = join(import.meta.dir, "../../official/mods/notify")

const got: unknown[] = []
let status = 200
const server = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  async fetch(request) {
    got.push(await request.json())
    return new Response("", { status })
  },
})

let undo = () => {}
afterEach(() => {
  undo()
  void server.stop(true)
})

const settle = () => new Promise((resolve) => setTimeout(resolve, 50))

const turn = async (minutes: number, over: { error?: string; interrupted?: boolean } = {}) => {
  const end = { error: null, interrupted: false, by: "user" as const, durationMs: minutes * 60_000 }
  emitModEvent("turn-end", { ...end, ...over })
  await settle()
}

test("Notify sends the folder and the kind of event, once, only to someone away who asked for it, and complains once", async () => {
  const folder = join(mkdtempSync(join(tmpdir(), "yellowcode-notify-")), "mods")
  mkdirSync(folder)
  linkRuntime(folder)
  cpSync(NOTIFY, join(folder, "notify"), { recursive: true })
  let away = true
  setAppBridge({
    copy: () => Promise.resolve(true),
    open: () => Promise.resolve(true),
    insert: () => {},
    session: {
      agent: () => null,
      id: () => null,
      model: () => null,
      mode: () => null,
      running: () => true,
      asking: () => true,
    },
    window: { away: () => away },
  })
  const notices: string[] = []
  onModNotify((_, text) => notices.push(text))
  const host = createModHost({ folder, disabled: () => [], saveDisabled: () => {} })
  undo = () => {
    host.unloadAll()
    setAppBridge(null)
  }
  host.discover({ id: "claude", name: "Claude Code", caps: { clientTools: "live", mcpServers: "live" } })
  await host.loadAll()
  host.settings("notify")?.set("server", server.url.href)
  const tool = { name: "Bash", server: null, kind: "shell", rawName: "Bash" } as const
  const ask = async () => {
    emitModEvent("ask-opened", { id: "a", kind: "permission", tool })
    await settle()
  }

  expect(notices).toEqual(["type /notify to connect your phone"])
  await ask()
  expect(got).toEqual([])

  await modCommands()
    .find((command) => command.name === "notify")
    ?.run("")
  away = false
  await ask()
  expect(got).toEqual([])

  away = true
  await ask()
  host.settings("notify")?.set("turns", false)
  await turn(60)
  const topic: unknown = expect.stringMatching(/^yellowcode-[0-9a-f]{32}$/)
  const title = basename(process.cwd())
  expect(got.splice(0)).toEqual([{ topic, title, message: "The agent needs your permission" }])

  host.settings("notify")?.set("turns", true)
  await turn(1)
  await turn(60, { interrupted: true })
  await turn(60)
  await turn(60, { error: "the model said something private" })
  expect(got.splice(0)).toEqual([
    { topic, title, message: "The agent is done" },
    { topic, title, message: "The turn failed" },
  ])

  notices.length = 0
  status = 500
  await ask()
  await ask()
  expect(notices).toEqual([`No notification sent: ${server.url.host} answered 500`])
  status = 200
  await ask()
  void server.stop(true)
  await ask()
  await ask()
  expect(notices.slice(1)).toEqual([`No notification sent: ${server.url.host} could not be reached`])
  expect(host.entries[0]?.status).toBe("on")
})
