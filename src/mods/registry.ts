import type { KeyEvent } from "@opentui/core"
import { AsyncLocalStorage } from "node:async_hooks"
import { type Accessor, createSignal, type Signal, untrack } from "solid-js"
import { z } from "zod"
import { log } from "../log/log.ts"
import type {
  Dispose,
  ModChooseOptions,
  ModCommand,
  ModConfirmOptions,
  ModDialogOptions,
  ModDialogs,
  ModEvents,
  ModFence,
  ModInputOptions,
  ModKeyEvent,
  ModPartProps,
  ModRowParts,
  ModRowRenderer,
  ModKey,
  ModPane,
  ModPaneOptions,
  ModSectionOptions,
  ModSession,
  ModStorage,
  ModTool,
  ModToolCall,
  ModWindow,
  ModWrap,
} from "./api.ts"
import { type KeyBinding, parseKey } from "../keys/keys.ts"
import { modKeyEvent } from "./key-event.ts"
import { readAppValue, writeAppValue } from "./storage.ts"

// What every running mod added, so the app can show and run it and /mods can count it.
export type Owned<T> = T & { mod: string }
type RegisteredKey = Owned<ModKey & { binding: KeyBinding }>

const [commands, setCommands] = createSignal<Owned<ModCommand>[]>([])
const [keys, setKeys] = createSignal<RegisteredKey[]>([])
const [tools, setTools] = createSignal<Owned<ModTool>[]>([])
export { commands as modCommands, keys as modKeys, tools as modTools }

// MCP connection errors of mod servers, by server name, for /mods.
const [serverErrors, setServerErrors] = createSignal<Record<string, string>>({})
export { serverErrors as modServerErrors, setServerErrors as setModServerErrors }

let failure: (mod: string, error: unknown) => void = (mod, error) => log.warn(`mod ${mod} failed`, error)
export const onModError = (handler: typeof failure) => (failure = handler)
export const reportModError = (mod: string, error: unknown) => failure(mod, error)

// Each load of a mod counts up, so a promise its earlier copy left running cannot turn off the one loaded after it.
const loads = new Map<string, number>()
export const countLoad = (mod: string) => loads.set(mod, (loads.get(mod) ?? 0) + 1)

const running = new AsyncLocalStorage<string>()
// Runs a mod's code, and remembers whose it is for what it leaves behind: a timer that throws later runs in it still.
export const asMod = <T>(mod: string, run: () => T): T => running.run(mod, run)
export const modRunning = (): string | null => running.getStore() ?? null

// Runs a mod's code; a throw or a rejected promise turns the mod off.
export function guarded(mod: string, run: () => unknown): void {
  const load = loads.get(mod)
  try {
    const result = asMod(mod, run)
    if (result instanceof Promise)
      result.catch((error: unknown) => {
        if (loads.get(mod) === load) failure(mod, error)
        else log.warn(`mod ${mod}: an earlier copy failed`, error)
      })
  } catch (error) {
    failure(mod, error)
  }
}

// A mod's TypeScript is not checked when it loads, so what it hands over is looked at here: a wrong part must fail the mod
// and not the screen that draws it.
type Kind = "string" | "function" | "object"
export function must<T extends object>(given: T, field: keyof T & string, type: Kind, of: string): void {
  const value: unknown = given[field]
  if (typeof value !== type || value === null) throw new Error(`${field} of ${of} must be a ${type}`)
}
function may<T extends object>(given: T, field: keyof T & string, type: Kind, of: string): void {
  if (given[field] !== undefined) must(given, field, type, of)
}

// The mods in load order. A mod that reloads registers again; its things go back to its place, not to the end.
let loadOrder: readonly string[] = []
export const setLoadOrder = (ids: readonly string[]) => (loadOrder = ids)

function rank(mod: string): number {
  const index = loadOrder.indexOf(mod)
  return index < 0 ? loadOrder.length : index
}

function placed<T extends { mod: string }>(list: T[], item: T): T[] {
  const after = list.findLastIndex((other) => rank(other.mod) <= rank(item.mod))
  return [...list.slice(0, after + 1), item, ...list.slice(after + 1)]
}

function adder<T extends { mod: string }>(set: (update: (list: T[]) => T[]) => void) {
  return (item: T): Dispose => {
    set((list) => placed(list, item))
    return () => set((list) => list.filter((entry) => entry !== item))
  }
}

const pushCommand = adder<Owned<ModCommand>>(setCommands)
export function addCommand(command: Owned<ModCommand>): Dispose {
  const of = `/${command.name}`
  must(command, "description", "string", of)
  may(command, "argumentHint", "string", of)
  const name = command.name.toLowerCase()
  unloaded.delete(name)
  const dispose = pushCommand(command)
  return () => {
    unloaded.set(name, command.mod)
    dispose()
  }
}

// The commands of mods that no longer run.
const unloaded = new Map<string, string>()
export const unloadedModOf = (name: string) => unloaded.get(name.toLowerCase())

const pushTool = adder<Owned<ModTool>>(setTools)
export function addTool(tool: Owned<ModTool>): Dispose {
  const of = `the tool ${tool.name}`
  must(tool, "description", "string", of)
  must(tool, "inputSchema", "object", of)
  must(tool, "run", "function", of)
  return pushTool(tool)
}

const pushKey = adder<RegisteredKey>(setKeys)
export function addKey(mod: string, key: ModKey): Dispose {
  must(key, "key", "string", "a shortcut")
  const binding = parseKey(key.key)
  if (!binding) throw new Error(`"${key.key}" is not a key`)
  return pushKey({ ...key, binding, mod })
}

const count = (n: number, word: string) => (n === 0 ? [] : [`${n} ${word}${n === 1 ? "" : "s"}`])

// A pane with a title is named: "pane Terminal".
function paneWords(mod: string): string[] {
  const own = panes().filter((pane) => pane.mod === mod)
  const titled = own.flatMap((pane) => (pane.title ? [`pane ${pane.title}`] : []))
  return [...titled, ...count(own.length - titled.length, "pane")]
}

export function counts(mod: string, servers = 0): string[] {
  return [
    ...paneWords(mod),
    ...count(commands().filter((command) => command.mod === mod).length, "command"),
    ...count(keys().filter((key) => key.mod === mod).length, "shortcut"),
    ...count(tools().filter((tool) => tool.mod === mod).length, "tool"),
    ...count(sections().filter((section) => section.mod === mod).length, "section"),
    ...count(rowRenderers().filter((renderer) => renderer.mod === mod).length, "row renderer"),
    ...count(fences().filter((fence) => fence.mod === mod).length, "fence"),
    ...count(instructions().filter((entry) => entry.mod === mod).length, "instruction"),
    ...count(wrapCount(mod) + senders().filter((send) => send.mod === mod).length, "override"),
    ...count(servers, "MCP server"),
  ]
}

export type RegisteredPane = Owned<ModPaneOptions> & { key: string; visible: Accessor<boolean> }

const [panes, setPanes] = createSignal<RegisteredPane[]>([])
const [focusedPane, setFocusedPane] = createSignal<string | null>(null)
const [shown, setShown] = createSignal<ReadonlySet<string>>(new Set())
const keySinks = new Map<string, (key: ModKeyEvent) => void>()
export { panes as modPanes, focusedPane, setFocusedPane }

export function setPaneKeys(pane: string, handler: (key: ModKeyEvent) => void): Dispose {
  must({ handler }, "handler", "function", "onKey")
  keySinks.set(pane, handler)
  return () => {
    if (keySinks.get(pane) === handler) keySinks.delete(pane)
  }
}
// Gives a key to the pane that has the focus.
export function sendPaneKey(pane: string, key: KeyEvent): void {
  const sink = keySinks.get(pane)
  if (sink) guarded(ownerOf(pane), () => sink(modKeyEvent(key)))
}
export const ownerOf = (pane: string) => pane.slice(0, pane.indexOf("/"))

const pasteSinks = new Map<string, (text: string) => void>()
export function setPanePaste(pane: string, handler: (text: string) => void): Dispose {
  must({ handler }, "handler", "function", "onPaste")
  pasteSinks.set(pane, handler)
  return () => {
    if (pasteSinks.get(pane) === handler) pasteSinks.delete(pane)
  }
}
export const panePaste = (pane: string) => pasteSinks.get(pane)

function setVisible(pane: string, visible: boolean): void {
  setShown((current) => {
    const next = new Set(current)
    if (visible) next.add(pane)
    else next.delete(pane)
    return next
  })
  if (!visible && focusedPane() === pane) setFocusedPane(null)
}

export function addPane(mod: string, options: ModPaneOptions): { pane: ModPane; dispose: Dispose } {
  must(options, "id", "string", "a pane")
  must(options, "view", "function", `the pane ${options.id}`)
  may(options, "title", "string", `the pane ${options.id}`)
  const key = `${mod}/${options.id}`
  // The app reads these while laying out; a throw turns the mod off and the pane falls back until it is gone.
  const read =
    <T>(what: string, get: () => T, fits: (value: T) => boolean, fallback: T) =>
    () => {
      try {
        const value = get()
        if (!fits(value)) throw new Error(`the ${what} of the pane ${options.id} can't be ${String(value)}`)
        return value
      } catch (error) {
        queueMicrotask(() => failure(mod, error))
        return fallback
      }
    }
  const entry: RegisteredPane = {
    ...options,
    position: read("position", options.position, (value) => value === "bottom" || value === "right", "bottom"),
    size: read("size", options.size, Number.isFinite, 0),
    mod,
    key,
    visible: () => shown().has(key),
  }
  setPanes((list) =>
    placed(
      list.filter((pane) => pane.key !== key),
      entry,
    ),
  )
  const dispose = () => {
    setVisible(key, false)
    keySinks.delete(key)
    pasteSinks.delete(key)
    setPanes((list) => list.filter((other) => other !== entry))
  }
  const focus = () => {
    setVisible(key, true)
    setFocusedPane(key)
  }
  const pane: ModPane = {
    show: () => setVisible(key, true),
    hide: () => setVisible(key, false),
    focus,
    toggle: () => (entry.visible() ? setVisible(key, false) : focus()),
    visible: entry.visible,
    focused: () => focusedPane() === key,
    remove: dispose,
  }
  return { pane, dispose }
}

export const DEFAULT_SECTION_ORDER = 30

export type RegisteredSection = Owned<ModSectionOptions> & {
  key: string
  open: Accessor<boolean>
  setOpen(open: boolean): void
}

const [sections, setSections] = createSignal<RegisteredSection[]>([])
export { sections as modSections }

const openStates = z.record(z.string(), z.boolean())

// Whether a section is open is kept in its mod's data file, under "sections".
export function addSection(mod: string, options: ModSectionOptions, storage: ModStorage): Dispose {
  must(options, "id", "string", "a section")
  must(options, "title", "string", `the section ${options.id}`)
  must(options, "view", "function", `the section ${options.id}`)
  const [open, setOpenSignal] = createSignal(
    (openStates.safeParse(readAppValue(storage, "sections")).data ?? {})[options.id] ?? true,
  )
  const entry: RegisteredSection = {
    ...options,
    mod,
    key: `${mod}/${options.id}`,
    open,
    setOpen(value) {
      setOpenSignal(value)
      writeAppValue(storage, "sections", {
        ...openStates.safeParse(readAppValue(storage, "sections")).data,
        [options.id]: value,
      })
    },
  }
  setSections((list) =>
    placed(
      list.filter((section) => section.key !== entry.key),
      entry,
    ),
  )
  return () => setSections((list) => list.filter((section) => section !== entry))
}

type Listeners = { [E in keyof ModEvents]: Set<{ mod: string; handler: (data: ModEvents[E]) => void }> }
const listeners: Listeners = {
  "tool-done": new Set(),
  "turn-end": new Set(),
  "ask-opened": new Set(),
  "message-sent": new Set(),
  "model-changed": new Set(),
  "session-changed": new Set(),
  "window-focused": new Set(),
}

export function addListener<E extends keyof ModEvents>(
  mod: string,
  event: E,
  handler: (data: ModEvents[E]) => void,
): Dispose {
  if (!Object.hasOwn(listeners, event)) throw new Error(`there is no event "${event}"`)
  must({ handler }, "handler", "function", event)
  const listener = { mod, handler }
  const set: Listeners[E] = listeners[event]
  set.add(listener)
  return () => set.delete(listener)
}

export function emitModEvent<E extends keyof ModEvents>(event: E, data: ModEvents[E]): void {
  const set: Listeners[E] = listeners[event]
  // A handler's reads must not become dependencies of the app effect that emitted.
  untrack(() => {
    for (const listener of set) guarded(listener.mod, () => listener.handler(data))
  })
}

export type ModDialogRequest = { mod: string; close(answer: unknown): void } & (
  | { kind: "choose"; options: ModChooseOptions }
  | { kind: "confirm"; options: ModConfirmOptions }
  | { kind: "input"; options: ModInputOptions }
  | { kind: "open"; options: ModDialogOptions }
)

const [dialog, setDialog] = createSignal<ModDialogRequest | null>(null)
export { dialog as modDialog }

// Set by the app: whether a dialog is open there.
let appDialogOpen = false
export const setAppDialogOpen = (open: boolean) => (appDialogOpen = open)

type Request = ModDialogRequest extends infer R
  ? R extends ModDialogRequest
    ? Omit<R, "mod" | "close">
    : never
  : never

// Until the app has drawn, nothing could show a dialog; a setup awaiting one would wait forever.
let appShown = false
export const setAppShown = (value: boolean) => (appShown = value)

const canShow = () => appShown && dialog() === null && !appDialogOpen

function request(mod: string, what: Request): Promise<unknown> {
  if (!canShow()) return Promise.resolve(null)
  return new Promise((resolve) => {
    const entry: ModDialogRequest = {
      ...what,
      mod,
      close(answer: unknown) {
        if (dialog() === entry) setDialog(null)
        resolve(answer)
      },
    }
    setDialog(entry)
  })
}

const answer = <T>(value: unknown, guard: (value: unknown) => value is T): T | null => (guard(value) ? value : null)
const isString = (value: unknown): value is string => typeof value === "string"

// The dialogs of one mod, and a dispose that closes the one it has open.
export function modDialogs(mod: string): { dialogs: ModDialogs; dispose: Dispose } {
  const dialogs: ModDialogs = {
    choose: async (options) => answer(await request(mod, { kind: "choose", options }), isString),
    confirm: async (options) => (await request(mod, { kind: "confirm", options })) === true,
    input: async (options) => answer(await request(mod, { kind: "input", options }), isString),
    open(options) {
      const accepted = canShow()
      const closed = request(mod, { kind: "open", options }).then(() => undefined)
      return {
        shown: accepted,
        closed,
        close() {
          const current = dialog()
          if (current?.mod === mod && current.kind === "open" && current.options === options) current.close(null)
        },
      }
    },
  }
  return {
    dialogs,
    dispose() {
      const current = dialog()
      if (current?.mod === mod) current.close(null)
    },
  }
}

const [rowRenderers, setRowRenderers] = createSignal<Owned<ModRowRenderer>[]>([])
export const addRowRenderer = adder<Owned<ModRowRenderer>>(setRowRenderers)

// The first mod, in load order, that draws this row; one that throws is turned off and the next one asked.
export function rowPartsFor(tool: ModToolCall): { mod: string; parts: ModRowParts } | null {
  for (const renderer of rowRenderers()) {
    try {
      const parts = asMod(renderer.mod, () => renderer.render(tool))
      if (!parts) continue
      may(parts, "title", "string", "a tool row")
      may(parts, "text", "string", "a tool row")
      may(parts, "body", "function", "a tool row")
      return { mod: renderer.mod, parts }
    } catch (error) {
      queueMicrotask(() => failure(renderer.mod, error))
    }
  }
  return null
}

const [fences, setFences] = createSignal<Owned<ModFence>[]>([])
const pushFence = adder<Owned<ModFence>>(setFences)
export function addFence(fence: Owned<ModFence>): Dispose {
  must(fence, "view", "function", "a fence")
  if (!Array.isArray(fence.langs)) must(fence, "langs", "function", "a fence, when it is no list,")
  return pushFence(fence)
}

const MAX_INSTRUCTIONS = 800
const [instructions, setInstructions] = createSignal<Owned<{ text: string }>[]>([])
const pushInstructions = adder<Owned<{ text: string }>>(setInstructions)
export function addInstructions(mod: string, text: string): Dispose {
  must({ text }, "text", "string", "instructions")
  const trimmed = text.trim()
  if (!trimmed) throw new Error("instructions are empty")
  if (trimmed.length > MAX_INSTRUCTIONS)
    throw new Error(`instructions are ${trimmed.length} characters; the most is ${MAX_INSTRUCTIONS}`)
  return pushInstructions({ text: trimmed, mod })
}

// What the mods add to an agent's instructions, read when a session starts.
export const modInstructions = (): string[] => instructions().map((entry) => entry.text)

// The first mod, in load order, that draws a finished block in this language.
export function fenceFor(lang: string, code: string): Owned<ModFence> | null {
  const name = lang.trim().toLowerCase()
  for (const fence of fences()) {
    try {
      const takes = Array.isArray(fence.langs)
        ? fence.langs.some((taken) => taken.toLowerCase() === name)
        : fence.langs(name)
      if (takes && (fence.accept?.({ code, lang: name }) ?? true)) return fence
    } catch (error) {
      queueMicrotask(() => failure(fence.mod, error))
    }
  }
  return null
}

type WrapEntry<K extends keyof ModPartProps> = { mod: string; wrap: ModWrap<K> }
type Wraps = { [K in keyof ModPartProps]: Signal<WrapEntry<K>[]> }
function wrapList<K extends keyof ModPartProps>(): Signal<WrapEntry<K>[]> {
  const [list, setList] = createSignal<WrapEntry<K>[]>([])
  return [list, setList]
}
const wraps: Wraps = {
  "user-message": wrapList(),
  thinking: wrapList(),
  "turn-end": wrapList(),
  "system-row": wrapList(),
  prompt: wrapList(),
  "status-line": wrapList(),
}

export function addWrap<K extends keyof ModPartProps>(mod: string, part: K, wrap: ModWrap<K>): Dispose {
  if (!Object.hasOwn(wraps, part)) throw new Error(`there is no part "${part}" to wrap`)
  must({ wrap }, "wrap", "function", part)
  const entry: WrapEntry<K> = { mod, wrap }
  const [, setList]: Wraps[K] = wraps[part]
  setList((list) => placed(list, entry))
  return () => setList((list) => list.filter((other) => other !== entry))
}

// In load order: the first wraps the original, a later one wraps that.
export function wrapsOf<K extends keyof ModPartProps>(part: K): WrapEntry<K>[] {
  const [list]: Wraps[K] = wraps[part]
  return list()
}

function wrapCount(mod: string): number {
  const lists: Accessor<{ mod: string }[]>[] = Object.values(wraps).map(([list]) => list)
  return lists.flatMap((list) => list()).filter((wrap) => wrap.mod === mod).length
}

type Sent = string | null
type Sender = { mod: string; change: (text: string) => Sent | Promise<Sent> }
const [senders, setSenders] = createSignal<Sender[]>([])
const pushSender = adder<Sender>(setSenders)
export function addSender(sender: Sender): Dispose {
  must(sender, "change", "function", "beforeSend")
  return pushSender(sender)
}

const SEND_LIMIT_MS = 10_000

function checked(next: unknown): Sent {
  if (next !== null && typeof next !== "string") throw new Error("before-send must give the text or null")
  return next
}

// The text after every mod's before-send, in load order, or null when one of them stops the message; a promise once one
// of them takes its time. A mod that throws, or takes too long, is turned off and skipped.
export function beforeSend(text: string, limitMs = SEND_LIMIT_MS): Sent | Promise<Sent> {
  const from = (current: string, rest: Sender[]): Sent | Promise<Sent> => {
    const [sender, ...others] = rest
    if (!sender) return current
    const on = (next: Sent) => (next === null ? null : from(next, others))
    const skip = (error: unknown) => {
      queueMicrotask(() => failure(sender.mod, error))
      return from(current, others)
    }
    try {
      const next: unknown = asMod(sender.mod, () => sender.change(current))
      if (!(next instanceof Promise)) return on(checked(next))
      return within(next.then(checked), limitMs, "before-send").then(on, skip)
    } catch (error) {
      return skip(error)
    }
  }
  return from(text, senders())
}

// The promise's answer, or an error once the time is up. `late` gets an answer that comes after all.
export function within<T>(value: Promise<T>, limitMs: number, what: string, late?: (value: T) => void): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const limit = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      void value.then(late, () => {})
      reject(new Error(`${what} did not finish in ${limitMs / 1000} s`))
    }, limitMs)
  })
  return Promise.race([value, limit]).finally(() => clearTimeout(timer))
}

// What the app lends mods once it is drawn: the clipboard, opening things, the prompt and the session.
export type AppBridge = {
  copy(text: string): Promise<boolean>
  open(target: string): Promise<boolean>
  insert(text: string): void
  session: ModSession
  window: ModWindow
}

const [bridge, setBridge] = createSignal<AppBridge | null>(null)
export { setBridge as setAppBridge }
export const appBridge = bridge

let notify: (mod: string, text: string, level: "info" | "warning" | "error") => void = () => {}
export const onModNotify = (handler: typeof notify) => (notify = handler)
export const modNotify = (mod: string, text: string, level: "info" | "warning" | "error") => notify(mod, text, level)
