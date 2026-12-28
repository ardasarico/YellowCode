# Mod API

This guide is for writing a mod. To install and manage mods, see [Mods](mods.md).

A mod is a folder of TypeScript that YellowCode loads at startup. See [what a mod can add](#what-a-mod-can-add).

> [!WARNING]
> A mod runs inside the YellowCode process with no sandbox. Install only mods you trust.

**Start:** [A first mod](#a-first-mod) · [Setting up](#setting-up) · [What a mod can add](#what-a-mod-can-add) ·
[Examples to read](#examples-to-read)

**Basics:** [The manifest](#the-manifest) · [The entry file](#the-entry-file) · [Working on a mod](#working-on-a-mod) ·
[Settings](#settings) · [Storage](#storage)

**Screen:** [Commands](#commands) · [Shortcuts](#shortcuts) · [Panes](#panes) · [Sidebar sections](#sidebar-sections) ·
[Dialogs](#dialogs) · [The UI kit](#the-ui-kit) · [Tool rows](#tool-rows) · [Code fences](#code-fences) ·
[Overrides](#overrides)

**Agent:** [Telling the agent](#telling-the-agent) · [Tools for the agent](#tools-for-the-agent) ·
[MCP servers in the manifest](#mcp-servers-in-the-manifest) · [Events](#events) ·
[The app and the session](#the-app-and-the-session)

**Publishing:** [What stays the same](#what-stays-the-same) · [From 0.2 to 1.0](#from-02-to-10) · [Getting a mod listed](#getting-a-mod-listed)

## A first mod

For a mod in its own repo, start from the template repo
[ardasarico/yellowcode-mod-template](https://github.com/ardasarico/yellowcode-mod-template). To try the API first, make
a folder for a mod in the mods folder:

```text
~/.yellowcode/mods/hello/
  yellowcode-mod.json
  index.tsx
```

`yellowcode-mod.json`:

```json
{
  "id": "hello",
  "name": "Hello",
  "version": "0.1.0",
  "description": "Says hello.",
  "api": "^1",
  "agents": "any",
  "entry": "index.tsx"
}
```

`index.tsx`:

```tsx
import { defineMod } from "yellowcode/mod"

export default defineMod({
  setup(mod) {
    mod.commands.add({
      name: "hello",
      description: "Say hello",
      argumentHint: "[name]",
      run(args) {
        mod.notify(`Hello, ${args || "there"}`)
      },
    })
  },
})
```

Start YellowCode and type `/hello world`. The `/` list shows `/hello` with `hello · Say hello` beside it, and Tab fills
it in with `[name]` after it. Running it shows `Hello: Hello, world` on the line under the prompt: the mod's name, then
the text. `/mods` lists the mod with what it adds.

## Setting up

A mod is a folder in `~/.yellowcode/mods/<id>/` (under `$YELLOWCODE_HOME` when that is set). Folders whose name starts with a dot are skipped. YellowCode looks for mods at startup
and when you switch to another agent, not while it runs, so restart it after adding a folder.

While you work on a mod in another folder you can symlink it there:

```sh
mkdir -p ~/.yellowcode/mods
ln -s ~/my-mods/hello ~/.yellowcode/mods/hello
```

Bun loads `.ts` and `.tsx` directly, so there is no build step. A mod may import:

- `yellowcode/mod`, the API in this guide,
- `solid-js`, `@opentui/core` and `@opentui/solid`, for views,
- Node and Bun built-ins, and the mod's own files.

YellowCode gives every mod the copies of `yellowcode/mod`, `solid-js` and `@opentui/*` the app itself uses. Views are
Solid components drawn with OpenTUI elements such as `<box>` and `<text>`. A mod that needs another package can install
it in its own folder.

To type-check a mod, add the API's types and TypeScript as dev dependencies in its folder. `@yellowcode/mod` holds only
types and brings the Solid and OpenTUI versions YellowCode runs; its version is YellowCode's, so keep it at the version
you use:

```sh
bun add -d @yellowcode/mod @types/bun typescript
```

Then put this `tsconfig.json` next to it and run `bunx tsc`:

```json
{
  "compilerOptions": {
    "target": "esnext",
    "module": "esnext",
    "moduleResolution": "bundler",
    "jsx": "preserve",
    "jsxImportSource": "@opentui/solid",
    "strict": true,
    "skipLibCheck": true,
    "noEmit": true,
    "allowImportingTsExtensions": true,
    "types": ["bun"],
    "paths": { "yellowcode/mod": ["./node_modules/@yellowcode/mod"] }
  }
}
```

## What a mod can add

| API                                                    | What it adds                                                          |
| ------------------------------------------------------ | --------------------------------------------------------------------- |
| [`mod.commands`](#commands)                            | Slash commands                                                        |
| [`mod.keys`](#shortcuts)                               | Keyboard shortcuts                                                    |
| [`mod.panes`](#panes)                                  | A pane under the chat or to its right                                 |
| [`mod.sidebar`](#sidebar-sections)                     | A section in the sidebar                                              |
| [`mod.dialogs`](#dialogs)                              | Choice, input and confirm dialogs, or one with your own view          |
| [`mod.toolRows`](#tool-rows)                           | Its own way to draw a tool call in the chat                           |
| [`mod.fences`](#code-fences)                           | Its own way to draw a fenced code block                               |
| [`mod.instructions`](#telling-the-agent)               | Text added to the agent's instructions                                |
| [`mod.overrides`](#overrides)                          | A wrap around a part of the screen, or a change to a message          |
| [`mod.tools`](#tools-for-the-agent)                    | Tools the agent can call                                              |
| [`mcpServers`](#mcp-servers-in-the-manifest)           | MCP servers for the agent, in the manifest                            |
| [`mod.events`](#events)                                | A handler for tool calls, turn ends and other events                  |
| [`mod.settings`](#settings), [`mod.storage`](#storage) | Settings the user changes in `/mods`, and values kept across restarts |

The snippets in this guide go inside `setup(mod)` of a `defineMod` call, as in the first example. Imports come from
`yellowcode/mod`.

## Examples to read

These mods in this repo are complete examples:

- `examples/git`: a sidebar section with the changed files, refreshed on events, and a diff dialog on click that draws its
  own rows, takes notes on lines and puts them in the prompt. YellowCode's own changes window does the same.
- `examples/csv`: a fence that draws `csv` and `tsv` blocks as tables.
- `official/mods/terminal`: shells in a pane, settings, shortcuts read from settings, two tools for the agent and rows for them.
- `official/mods/notify`: a request to a server on an event, only while the user is away, with settings, storage and a
  dialog.

To try one, copy its folder into your mods folder.

## The manifest

Every mod folder has a `yellowcode-mod.json`:

| Field         | Required | Meaning                                                                                                             |
| ------------- | -------- | ------------------------------------------------------------------------------------------------------------------- |
| `id`          | yes      | Lowercase letters and digits, words joined by single dashes. Must be the folder's name.                             |
| `name`        | yes      | The name shown in `/mods`.                                                                                          |
| `version`     | yes      | The mod's own version, a semver version like `"0.1.0"`, shown in `/mods`.                                           |
| `description` | no       | One line, shown in `/mods`.                                                                                         |
| `api`         | yes      | A semver range of mod API versions the mod works with, like `"^1"`.                                                 |
| `agents`      | yes      | The agents the mod is made for, like `["claude"]`, or `"any"`. See [Agents](#agents).                               |
| `entry`       | yes      | The `.ts` or `.tsx` file to load, relative to the folder and inside it.                                             |
| `mcpServers`  | no       | MCP servers to give the agent while the mod is on. See [MCP servers in the manifest](#mcp-servers-in-the-manifest). |
| `screenshots` | no       | Up to 6 `.png`, `.jpg` or `.jpeg` files inside the folder, for the Marketplace. See [Screenshots](#screenshots).    |

A manifest that is missing, is not valid JSON, or has a wrong field marks the mod as failed, and `/mods` names the
problem. A mod whose `api` range does not match the running mod API version (`apiVersion`, exported by `yellowcode/mod`)
is marked incompatible and is not loaded; `/mods` says which side needs an update. `"^1"` holds until 2.0. A mod that
uses something a later 1.x added names that version, like `"^1.2"`. See [What stays the same](#what-stays-the-same).

### Agents

The API calls a provider an agent. YellowCode runs one at a time, and `agents` says which ones the mod is made for, by
id: `"claude"`, `"codex"`, `"opencode"`, `"pi"`, `"copilot"`, `"grok"` or `"fx"`. On an agent the list leaves out, the mod does
not load at all, and `/mods` shows it as "not for this provider". A mod that uses only YellowCode's own API, such as
commands, panes, fences or the sidebar, can say `"any"` to load with every agent, also with ones YellowCode gets later;
YellowCode does not check that it stays out of the agent-bound parts. Those are the tools a mod gives the agent
([`mod.tools`](#tools-for-the-agent) and [`mcpServers`](#mcp-servers-in-the-manifest)), and anything that relies on one
agent's own tool names, modes or replies. A manifest without `agents` does not load, and `/mods` says it needs an
`agents` list.

## The entry file

The entry's default export is the result of `defineMod`:

```tsx
import { defineMod } from "yellowcode/mod"

export default defineMod({
  settings: {/* optional, see Settings */},
  setup(mod) {
    // register what the mod adds
    return () => {
      // optional cleanup
    }
  },
})
```

`setup` gets the mod's API, `mod`, and runs once each time the mod loads: at startup, when it is turned on, on a reload,
and when the user switches to another provider. It may be `async`. It may return a cleanup function, which runs each
time the mod stops, also on a switch and on quit. Keep what must survive in `mod.storage`. You can also register
cleanups with `mod.onDispose(fn)`; they run newest first, before the returned one.

Everything a mod adds through `mod` (commands, keys, panes, sections and so on) is removed for you when it stops. Most
`add` calls also return a function that removes that one thing early; `panes.add` returns the pane instead. Effects and
memos created in `setup` stop with the mod too, but only those made before the first `await`; after it, put them in a
`createRoot` and dispose of it with `mod.onDispose`.

Keep `setup` light. YellowCode waits for every mod's `setup` before it shows its window, and `/mods` shows how long each
one took. A `setup` still running after 5 seconds fails with "setup did not finish in 5 s". Dialogs answer as on Esc until
the window is drawn, so do not wait for one in `setup` at startup. Start timers, sockets and processes on the first
event or command, not in `setup`.

Give each program you start YellowCode's environment, `Bun.spawn(command, { env: process.env })`. Without `env`, Bun
passes on the one YellowCode was started with, whose `PATH` can lead into a project the user has not trusted.

## Working on a mod

### Logging

`mod.log.info`, `warn` and `error` write to YellowCode's log, `~/.yellowcode/logs/yellowcode.log` (under
`$YELLOWCODE_HOME` when that is set, or the folder in `$YELLOWCODE_LOG_DIR`), with the line prefixed `[mod <id>]`. An
optional second argument is logged with it.

### Reloading

Ctrl+R on a mod in `/mods` stops it, reads its manifest again, imports its entry file fresh and runs `setup` again. Its
storage and settings stay. Edit the entry file, press Ctrl+R, and the change is live. Other files the entry imports are
not read again, so after editing one of those, restart YellowCode. `/mods` also shows each mod's load time, what it
adds, its MCP server errors and its last error.

### When a mod fails

A mod that fails is turned off at once: everything it added is removed and its cleanups run. The rest of YellowCode and
the other mods keep going, and a part the mod drew goes back to the app's own. The line under the prompt names the mod
and the reason, like `! Mod hello was turned off, see /mods: TypeError: x is not a function`, and `/mods` shows the
error with the mod's own stack frames. A failed mod loads again on the next start or a reload.

| What goes wrong                                                                                                 | What happens                                                                                        |
| --------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| The manifest is wrong, or the entry has no default `defineMod` export                                           | The mod does not load.                                                                              |
| The entry file or `setup` throws, rejects, or takes over 5 seconds                                              | The mod does not load.                                                                              |
| `setup` hands over something of the wrong type, or names an event or part that does not exist                   | The mod does not load, and the reason names the field.                                              |
| Code that never returns, or ends the process, while the mod loads                                               | Ctrl+C ends YellowCode. From the next start on the mod stays off until a reload or another version. |
| A command, shortcut, key or event handler, `beforeSend`, `onChange` or a fence test throws or rejects           | The mod is turned off.                                                                              |
| A view throws, at once or later, returns something that is no element, or uses an element OpenTUI does not have | The mod is turned off.                                                                              |
| An element of the mod throws while OpenTUI draws it or handles a click on it                                    | The mod is turned off.                                                                              |
| A timer, or a promise nobody waits for, throws in the mod's files                                               | The mod is turned off.                                                                              |
| A tool throws                                                                                                   | The agent gets the message as the tool's result, and the mod stays on.                              |

Two things YellowCode can't contain. An error without a stack in a promise nobody waits for, as a failed `fetch` gives,
can't be told from the app's own: the user sees "Something went wrong" and the mod stays on, so catch those. And code
that never returns once the mod runs stops the whole window, as mods share its process.

## Settings

Declare settings in `defineMod` and they show in the mod's page in `/mods`, where the user changes them. There are five
types:

```tsx
import { defineMod } from "yellowcode/mod"

export default defineMod({
  settings: {
    greeting: { type: "text", label: "Greeting", default: "Hello" },
    style: {
      type: "choice",
      label: "Style",
      options: [
        { id: "plain", label: "Plain" },
        { id: "loud", label: "Loud" },
      ],
      default: "plain",
    },
    count: { type: "boolean", label: "Count greetings", default: true, note: "kept across restarts" },
    repeat: { type: "number", label: "Repeat", min: 1, max: 5, step: 1, default: 1, unit: "times" },
    hotkey: { type: "key", label: "Greet key", default: "ctrl+y" },
  },
  setup(mod) {
    mod.commands.add({
      name: "hello",
      description: "Write a greeting to the log",
      argumentHint: "[name]",
      run(args) {
        let line = `${mod.settings.get("greeting")}, ${args || "there"}`
        if (mod.settings.get("style") === "loud") line = line.toUpperCase()
        if (mod.settings.get("count")) {
          const greetings = Number(mod.storage.get("greetings") ?? 0) + 1
          mod.storage.set("greetings", greetings)
          line += ` (#${greetings})`
        }
        for (let i = 0; i < mod.settings.get("repeat"); i++) mod.log.info(line)
      },
    })
    const greet = () => mod.notify(String(mod.settings.get("greeting")))
    let removeKey = mod.keys.add({ key: mod.settings.get("hotkey"), run: greet })
    mod.settings.onChange("hotkey", (key) => {
      removeKey()
      removeKey = mod.keys.add({ key, run: greet })
    })
    mod.settings.onChange("greeting", (value) => mod.log.info(`greeting is now ${value}`))
  },
})
```

`mod.settings.get(id)` is typed from the declaration: a string for `text`, one of the option ids for `choice`, a
boolean, or a number. Each type takes a `note`, shown under the setting while it is selected. A choice stores the option's `id`, so its `label` can change without losing what users picked.
`mod.settings.set(id, value)` changes a value; one that does not fit the declaration is ignored and logged. `onChange`
runs right after a value changes, from `/mods` or from `set`.

In `/mods`, ←→ and Space change a choice, a switch or a number in place, a text setting is typed after Enter, and a
`key` setting takes the next key pressed after Enter. A `key` value is a string like `"ctrl+y"`, ready for
`mod.keys.add`. A saved value that no longer fits the declaration falls back to the default.

## Storage

`mod.storage` keeps JSON values across restarts:

```ts
const greetings = Number(mod.storage.get("greetings") ?? 0) + 1
mod.storage.set("greetings", greetings)
```

The values are kept outside the mod's folder, in `mod-data/` of YellowCode's own folder, so a new version of the mod
finds them. `get` returns `unknown`: check the value before you use it. Each `set` writes to disk, and another open
YellowCode sees the new value at its next `get`. `set(key, undefined)` removes a key. Keys starting with
`__yellowcode.` are refused: the mod's setting values are kept beside its own.

## Commands

```tsx
mod.commands.add({
  name: "hello",
  description: "Write a greeting to the log",
  argumentHint: "[name]",
  run(args) {
    mod.log.info(`Hello, ${args || "there"}`)
  },
})
```

`name` is the command without the slash: lowercase letters, digits and dashes, starting with a letter or digit. Another
name throws. `run` gets the rest of the line, trimmed, and may be `async`. The `/` list shows the command with the mod's
id before its description.

A name that YellowCode, the agent or a mod loaded earlier already uses is left out, with a warning in the log.

## Shortcuts

The two shortcuts below use the `pane` and `save` of the [pane example](#panes).

```tsx
mod.keys.add({ key: "ctrl+y", run: () => (pane.focused() ? pane.hide() : pane.focus()) })
mod.keys.add({ key: "ctrl+l", when: "pane", run: () => save("") })
```

`key` is modifiers and a key joined by `+`, like `"ctrl+y"`, `"ctrl+shift+k"` or `"alt+n"`. The modifiers are `ctrl`,
`shift`, `alt` (`meta` and `option` mean the same) and `cmd` (or `super`). An unknown modifier or a missing key throws.

A key of one character with no `ctrl` or `alt`, like `"g"`, is allowed but takes that character everywhere, the prompt
included; `/mods` warns about it. The keys that leave a focused pane, Ctrl+G and Ctrl+] unless the user changed them,
can't be a mod's key there.

A key with `when: "always"`, the default, works anywhere but in a dialog, also while a pane has the focus. While the
agent asks something, shortcuts wait for the answer; only those of the mod whose pane has the focus work then, in that
pane. A key with `when: "pane"` works only while one of the mod's own panes has the focus. Pick keys YellowCode does not
use: a mod's key can shadow one of the app's, and the Keys tab of `/settings` marks such a key.

## Panes

A pane sits under the chat or to its right, and stays while the user works in the chat. This one is a scratch pad the
user types into, opened and closed with Ctrl+Y:

```tsx
import { createSignal } from "solid-js"
import { defineMod, theme } from "yellowcode/mod"

export default defineMod({
  setup(mod) {
    const [text, setText] = createSignal(String(mod.storage.get("text") ?? ""))
    const save = (next: string) => {
      setText(next)
      mod.storage.set("text", next)
    }

    const pane = mod.panes.add({
      id: "scratch",
      title: "Scratch",
      position: () => "bottom",
      size: () => 6,
      view: (props) => {
        props.onKey((key) => {
          if (key.name === "escape") pane.hide()
          else if (key.name === "backspace") save(text().slice(0, -1))
          else if (key.name === "return") save(`${text()}\n`)
          else if (key.text) save(text() + key.text)
        })
        return <text fg={props.focused ? theme.text : theme.muted}>{text() || "Type here."}</text>
      },
    })

    mod.keys.add({ key: "ctrl+y", run: () => pane.toggle() })
    mod.keys.add({ key: "ctrl+l", when: "pane", run: () => save("") })
  },
})
```

`position` is `"bottom"` or `"right"` and `size` is rows for a bottom pane or columns for a right one. Both are
functions, so they can follow a setting. The user can drag the pane's edge; `onResize(size)` gets the new size, and the
pane keeps it only if `size` returns it, for example by saving it in a setting as the Terminal mod does.

A pane starts hidden. The returned object has `show`, `hide`, `focus` (show and give it the focus), `toggle` (hide a
shown pane, or show and focus a hidden one), `visible`, `focused` and `remove`, which takes the pane away for good. A
click in the pane also gives it the focus. `title` is optional and names the pane in `/mods`.

`view` gets the room inside the pane (`width`, `height`), whether it has the focus, and `onKey`, which returns a
function that removes the handler. While the pane has the focus every key goes to the `onKey` handler, Esc and Ctrl+C
included, except the mods' shortcuts and Ctrl+G or Ctrl+], which leave the pane for the chat. Text the user pastes goes
to the `onPaste` handler instead of the prompt, and is dropped without one. While the pane has the focus, keys never
answer a question the agent asks; the user leaves the pane first. The view is built again each time the pane is shown:
keep state that must survive outside the view, as the scratch text is here.

### Keys

`onKey` of a pane and of a dialog gets a `ModKeyEvent`:

- `name`: the key as shortcuts name it, like `"a"`, `"return"`, `"escape"`, `"space"`, `"backspace"`, `"up"`,
  `"pagedown"` or `"f5"`,
- `text`: what the key types, like `"A"`; empty for a key that types nothing, and with ctrl, alt or cmd,
- `ctrl`, `shift`, `alt` and `cmd`,
- `native`: OpenTUI's own `KeyEvent`, to hand on to one of its elements, as the Terminal mod does.

One pane is drawn per position. When the window has no room for a shown pane, it loses the focus and `/mods` says so.

## Sidebar sections

A section is a heading with an open/closed arrow, drawn by the app, and the mod's view under it. A click on the heading
opens or closes it, and that is remembered.

```tsx
import { createSignal } from "solid-js"
import { defineMod, theme } from "yellowcode/mod"

export default defineMod({
  setup(mod) {
    const [done, setDone] = createSignal(0)
    const [failed, setFailed] = createSignal(0)
    const [turns, setTurns] = createSignal(0)

    mod.events.on("tool-done", (tool) => {
      if (tool.status === "error") setFailed((n) => n + 1)
      else setDone((n) => n + 1)
    })
    mod.events.on("turn-end", () => setTurns((n) => n + 1))
    mod.events.on("window-focused", () => mod.log.info("welcome back"))

    mod.sidebar.add({
      id: "tools",
      title: "Tool calls",
      right: () => String(done() + failed()),
      visible: () => done() + failed() > 0,
      view: () => (
        <box flexDirection="column">
          <text fg={theme.text}>{`${done()} done`}</text>
          <text fg={failed() > 0 ? theme.error : theme.muted}>{`${failed()} failed`}</text>
          <text fg={theme.muted}>{`over ${turns()} turns`}</text>
        </box>
      ),
    })
  },
})
```

`right` is a short text at the right of the heading, and `visible` hides the whole section while it returns false. The
view gets the sidebar's `width`.

`zone` puts the section in one of four places:

- `"top"`: above the session title,
- `"body"`, the default: between the session title and usage,
- `"usage"`, since API 1.1: right above usage, where it stays while the body scrolls. It has no heading,
- `"bottom"`: under usage.

`order` places it in its zone, lowest first. The built-in Tasks section is 10, Changes 15 and MCP 20; a mod's section is
30 when `order` is left out. This puts a section between Tasks and Changes, and another one at the very bottom:

```tsx
mod.sidebar.add({
  id: "pinned",
  title: "Pinned",
  order: 12,
  view: () => <text fg={theme.text}>Between Tasks and Changes</text>,
})
mod.sidebar.add({
  id: "footer",
  title: "Footer",
  zone: "bottom",
  view: (props) => <text fg={theme.muted}>{`${props.width} columns wide`}</text>,
})
```

## Dialogs

`mod.dialogs` opens the app's own dialogs. One dialog is open at a time: while another one is open, while the agent asks
the user something, or before the window is drawn, a call answers as on Esc at once and shows nothing. When the agent
asks something, or the user opens another dialog, the mod's closes.

```tsx
mod.commands.add({
  name: "branch",
  description: "Pick a branch and name a new one",
  async run() {
    const base = await mod.dialogs.choose({
      title: "Branch from",
      items: [
        { id: "main", label: "main" },
        { id: "dev", label: "dev", note: "3 ahead" },
      ],
    })
    if (base === null) return
    const name = await mod.dialogs.input({ title: "New branch", placeholder: "feat/…", initial: "feat/" })
    if (!name) return
    const ok = await mod.dialogs.confirm({
      title: `Create ${name}?`,
      message: `It starts from ${base}.`,
      action: "Create",
    })
    mod.log.info(ok ? `would create ${name} from ${base}` : "cancelled")
  },
})
```

- `choose` lists items and answers the chosen item's `id`, or `null` on Esc. A `note` shows under the selected item.
  More than eight items get a search row; `search` turns it on or off.
- `input` answers the typed text, or `null` on Esc.
- `confirm` shows a message with an action on Enter. It answers `true` on Enter and `false` on Esc.
- `open` shows your own view; see the next section.

## The UI kit

`yellowcode/mod` also exports a few of the app's parts, so a mod's views look like the rest of YellowCode:

- `theme`: the current theme's colors: `background` (null when the theme leaves the terminal's own), `text`, `muted`,
  `faint`, `accent`, `success`, `warning`, `error`, `frame`, `selection` (null when the theme has none), `diffAddText`
  and `diffDelText`, and the row tints `diffAdd` and `diffDel` (null when the theme has none). Read them inside a view
  and the view follows a theme change. Only these are part of the API (`ModTheme`). A color is for a `<text>`'s `fg` and
  `bg` and a `<box>`'s `backgroundColor` and `borderColor`; what else can be done with it is OpenTUI's. Where a color
  can be null, write `theme.selection ?? undefined`.
- `Diff`: a unified diff, as `git diff` prints it, drawn like the diffs in the chat. Props: `diff`, and optionally
  `lang` (a fence info string like `"ts"`) for highlighting and `context` lines (3 by default).
- `Code`: highlighted code with line numbers. Props: `code` and `lang`, a fence info string like `"ts"`.
- `Rule`: a line across the given `width`, in the frame color.
- `syntaxStyle()`: the theme's colors for highlighted code, for the `syntaxStyle` of an OpenTUI `<code>` element when
  a view draws its own code rows.

This command opens a wide dialog with a diff; Tab switches to the file before the change:

```tsx
import { createSignal } from "solid-js"
import { Code, Diff, defineMod, Rule, theme } from "yellowcode/mod"

const before = `export function add(a: number, b: number) {\n  return a + b\n}`
const patch = `@@ -1,3 +1,3 @@
 export function add(a: number, b: number) {
-  return a + b
+  return a + b + 0
 }
`

export default defineMod({
  setup(mod) {
    mod.commands.add({
      name: "diff-view",
      description: "Show a change in a dialog",
      run() {
        const [showDiff, setShowDiff] = createSignal(true)
        mod.dialogs.open({
          title: "src/add.ts",
          wide: true,
          hints: [{ key: "tab", action: "diff/code" }],
          view: (props) => {
            props.onKey((key) => {
              if (key.name === "tab") setShowDiff((shown) => !shown)
            })
            return (
              <box flexDirection="column">
                <text fg={theme.muted}>{showDiff() ? "The change" : "The file before"}</text>
                <Rule width={props.width} />
                {showDiff() ? <Diff diff={patch} lang="ts" /> : <Code code={before} lang="ts" />}
              </box>
            )
          },
        })
      },
    })
  },
})
```

`open` takes a `title`, `wide` for nearly the whole screen instead of the usual width, footer `hints`, and the `view`.
The view gets the room for its content (`width`, `height`), `onKey`, which gets [every key](#keys), and `close()`. Esc
closes the dialog, unless the `onKey` handler returns `true` for it, as a view does to leave an input of its own. `open`
returns `{ shown, close(), closed }`, where `shown` is false when the dialog was refused, and `closed` is a promise that resolves
when the dialog closes. The diff dialog of `examples/git` draws its own rows instead of `Diff`, so it can keep a cursor on a
line.

## Tool rows

A row renderer draws the rows of the agent's tool calls in the chat. This one draws shell commands as `Shell` with a
line count:

```tsx
import { defineMod, theme } from "yellowcode/mod"

export default defineMod({
  setup(mod) {
    mod.toolRows.add({
      render(tool) {
        if (tool.kind !== "shell") return null
        if (tool.status === "running") return { title: "Shell" }
        const lines = tool.result.split("\n").filter(Boolean)
        return {
          title: "Shell",
          text: tool.summary,
          body: (props) => (
            <text fg={tool.status === "error" ? theme.error : theme.muted}>
              {props.expanded ? lines.join("\n") : `  ${lines.length} lines of output`}
            </text>
          ),
        }
      },
    })
  },
})
```

`render` gets the tool call and runs again as it changes, from running to done. The call has:

- `name`: the tool's own name, like `"roll"`. A tool of an MCP server, a mod's among them, has the same one on every
  agent. The agents' own tools differ, so go by `kind` for those.
- `server`: the MCP server, like `"mod-dice"`, or `null` for the agent's own tools,
- `kind`: what the tool does, whatever the agent calls it: `"shell"`, `"read"`, `"search"`, `"edit"`, `"write"`,
  `"delete"`, `"move"`, `"fetch"`, `"websearch"`, `"agent"` (a subagent), `"message"` (to a running subagent),
  `"workflow"`, `"question"`, `"plan"`, `"mode"`, `"think"`, `"skill"`, `"todo"`, `"mcp"` or `"other"`,
- `rawName`: the name as the agent writes it, like `"mcp__mod-dice__roll"` on Claude Code,
- `input`, `result` and `status` (`"running"`, `"done"`, `"error"` or `"stopped"`); the shape of `input` is the tool's,
- `summary`: the app's one-line summary of the input, like a path or a command.

It returns the parts to draw, or `null` to leave the row to the next mod and in the end to the app. Each part left out
is drawn by the app: `title` replaces the tool's name, `text` the summary next to it, and `body` the lines under the
row. `body` gets the `width` and whether the row is `expanded`.

Mods are asked in load order, which is by id, a to z, and the first one that returns parts draws the row. A mod that
draws only its own tools can check ``tool.server === `mod-${mod.id}` ``, as the Terminal mod does.

## Code fences

A fence draws a fenced code block in the agent's reply. This one draws `diff` blocks that have a hunk header with the
kit's `Diff`:

```tsx
import { Diff, defineMod } from "yellowcode/mod"

export default defineMod({
  setup(mod) {
    mod.fences.add({
      langs: ["diff", "patch"],
      // Only blocks with a hunk header read as a diff; others stay plain code.
      accept: (block) => /^@@ /m.test(block.code),
      view: (props) => <Diff diff={props.code} />,
    })
  },
})
```

`langs` is a list of info strings, matched regardless of case, or a function that tests the lowercased one. `accept`, if
given, gets `{ code, lang }` and returns false for a block the mod can't draw, which then goes to the next mod and in
the end to the app. `view` gets `code`, `lang` and `width`.

The block is drawn by the mod once it is finished; while it streams the app draws it as code. Copying a reply and
`/export` still use the raw block. The CSV mod is a fuller example.

The agent only writes a block it knows about. Give the fence `instructions` to tell it when and how to write one:

````tsx
mod.fences.add({
  langs: ["csv"],
  instructions: "Tabular data goes in a ```csv block with a header row; it is drawn as a table.",
  view: (props) => <Table code={props.code} width={props.width} />,
})
````

`Table` is a component of your own. The text follows the fence: it is added with it and goes when the fence is disposed.
It works as [`mod.instructions`](#telling-the-agent) does.

## Overrides

### Wrapping a part of the screen

`mod.overrides.wrap(part, wrap)` replaces one of six parts of the screen with your own component, which gets the part as
it is drawn now and usually draws it inside. The component gets a few read-only props, and may change some of them for
the part it draws:

| Part           | What it is                                    | Props                                                     | Can change       |
| -------------- | --------------------------------------------- | --------------------------------------------------------- | ---------------- |
| `user-message` | A message the user sent, in the chat.         | `text`, `to`, `selected`, `expanded`                      | `text`           |
| `thinking`     | A thinking row.                               | `text`, `streaming`, `durationMs`, `selected`, `expanded` | `text`           |
| `turn-end`     | The line at the end of a turn.                | `turns`, `waiting`                                        | nothing          |
| `system-row`   | A system line in the chat, like an API retry. | `level`, `text`, `detail`                                 | `text`, `detail` |
| `prompt`       | The prompt bar.                               | `focused`, `width`, `placeholder`                         | `placeholder`    |
| `status-line`  | The line under the prompt.                    | `width`, `model`, `mode`, `asking`                        | `width`          |

This adds the turn's output tokens under the turn-end line, and an icon before each system line:

```tsx
import { theme } from "yellowcode/mod"

mod.overrides.wrap("turn-end", (Original) => (props) => (
  <box flexDirection="column">
    <Original />
    <text fg={theme.muted}>{`  ${props.turns.reduce((sum, turn) => sum + turn.outputTokens, 0)} tokens out`}</text>
  </box>
))
mod.overrides.wrap("system-row", (Original) => (props) => <Original text={`☂ ${props.text}`} />)
```

`<Original />` draws the part as it would be without the wrap. A prop it takes, named under "Can change", stands in for
the app's; anything else given to it is ignored, so `<Original {...props} />` is the same as `<Original />`. The types are
`ModPartProps` and `ModPartChanges`.

`turns` holds the turn and the ones it continued, oldest first, each with `durationMs`, `inputTokens`, `outputTokens`,
`costUsd`, `error`, `retries`, `interrupted` and `endedAt`. `inputTokens` is what the model read in the turn, tokens from
the cache included, on every agent; `costUsd` is 0 on an agent that tells no cost. `waiting` counts the background agents
still running, and `mode` is as `mod.session.mode()` gives it.

`to` is the subagent the message was written to, or null.

When several mods wrap the same part, the one loaded first wraps the app's part and a later one wraps that; what the
later one changes, the first one reads. If a wrap throws, its mod is turned off and the part below it is drawn.

### Changing a message before it is sent

`mod.overrides.beforeSend(change)` sees each message the user sends. It gives the text to send, or `null` to put the
message back in the prompt, where the user sees "A mod stopped this message":

```ts
mod.overrides.beforeSend((text) => {
  if (/\bAKIA[0-9A-Z]{16}\b/.test(text)) return null
  return text.replaceAll(":shrug:", "¯\\_(ツ)_/¯")
})
```

It may also give a promise of one of the two, for a check that takes a moment. The message is out of the prompt
meanwhile, and no other goes ahead of it. After 10 seconds without an answer the mod is turned off and the message goes
out as it was.

It runs on typed messages only, those to a subagent included, not on `/commands` or `!` shell commands, and a text it
gives is sent as a message even when it starts with `/` or `!`. With several mods, each gets the text the one before
returned, in load order.

## Telling the agent

`mod.instructions.add(text)` adds text to the agent's instructions, on top of the agent's own and YellowCode's. Use it
for anything the agent should know about the mod, such as what its pane shows. It returns a function that removes the
text.

```ts
mod.instructions.add("The Terminal pane at the bottom shows the dev server; read it with terminal_read.")
```

The agent reads its instructions when a session starts, so text added, changed or removed later reaches it in the next
session. Each text is up to 800 characters, and an empty or longer one fails the mod. Keep it to a sentence or two:
every mod's text goes to every session and fills the agent's context. Subagents get none of it.

## Tools for the agent

A mod can give the agent tools. The agent asks for permission before each call, as it does for any MCP tool.

```ts
import { defineMod } from "yellowcode/mod"

export default defineMod({
  setup(mod) {
    mod.tools.add({
      name: "roll",
      description: "Roll a die and return the number it lands on.",
      inputSchema: {
        type: "object",
        properties: { sides: { type: "integer", minimum: 2, description: "How many sides the die has." } },
        required: ["sides"],
      },
      annotations: { readOnlyHint: true, title: "Roll a die" },
      run(input) {
        const sides = input.sides
        if (typeof sides !== "number" || !Number.isInteger(sides) || sides < 2)
          return { text: "sides must be a whole number of 2 or more", isError: true }
        return String(1 + Math.floor(Math.random() * sides))
      },
    })
  },
})
```

Each mod's tools form an MCP server named `mod-<id>`, which YellowCode serves itself, so Claude Code sees this tool as
`mcp__mod-dice__roll`. Pi takes no tools from YellowCode: there the first `mod.tools.add` stops the mod, and `/mods` says
why. Leave Pi out of `agents`, or, for a mod that is of use without its tools, add them only where
`mod.tools.supported` is true, as the Terminal mod does. `name` is letters, digits, `_` and `-`, up to 64 characters, and
unique in the mod. `annotations` takes `readOnlyHint`, `destructiveHint` and `title`; they tell the agent how the tool
behaves. `inputSchema` is the JSON schema of the arguments. `run` gets the arguments as the agent sent them,
so check them yourself. It returns the text the agent reads, or `{ text, isError: true }` for an error, and may be
`async`.

With Claude Code and opencode, the server is added to the agent when the mod loads and removed when it stops, without a
restart. A tool added or removed later reaches the agent too: YellowCode hands it the server again so it lists the tools
anew. Codex, Copilot, Grok and fx take the tools only when a session starts and keep them for that session; a change
reaches them in the next one. Tools only work in a live session; a replay has no agent to call them.

## MCP servers in the manifest

A mod can also bring ordinary MCP servers. List them in the manifest under `mcpServers`, with these fields only: `command`, `args` and `env` for a process, or `type` `"http"` or `"sse"` with `url` and `headers` for a
remote server. Any other field fails the manifest.

```json
{
  "id": "dice",
  "name": "Dice",
  "version": "0.1.0",
  "description": "Lets the agent roll dice.",
  "api": "^1",
  "agents": ["claude"],
  "entry": "index.ts",
  "mcpServers": {
    "memory": { "command": "npx", "args": ["-y", "@modelcontextprotocol/server-memory"] }
  }
}
```

A server name may use letters, digits, `_` and `-`. Each one is given to the agent as `mod-<id>--<name>`, here
`mod-dice--memory`, while the mod is on. A `command` is not resolved against the mod's folder; write `${modDir}` for
it, as in `"args": ["${modDir}/server.ts"]`. It is filled in `command`, `args`, `env` values and `url`.

A server runs in the project's folder once the user trusts that folder, and in the home folder until then, so that it
picks up nothing a cloned project left for it. Do not count on the working directory. An `sse` server reaches Claude
Code, Copilot and Grok; Codex, opencode, Pi and fx can't connect to one, so prefer `http`.

With Claude Code, if a server can't connect, `/mods` shows the error on the mod's page. On an agent that takes no MCP
servers or tools from YellowCode, a mod that adds them does not load, and `/mods` says why. Claude Code takes a mod's
MCP servers while it runs; the others take them when a session starts, so a change reaches them in the next one.

## Events

`mod.events.on(event, handler)` listens to:

| Event             | Data                                      | When                                                         |
| ----------------- | ----------------------------------------- | ------------------------------------------------------------ |
| `tool-done`       | `{ name, server, kind, rawName, status }` | One of the agent's tools finished.                           |
| `turn-end`        | `{ error, interrupted, durationMs, by }`  | The agent stopped working and waits for the user.            |
| `ask-opened`      | `{ id, kind, tool }`                      | The agent asks the user something, once for each ask.        |
| `message-sent`    | `{ text }`                                | The user sent a message they typed, after every before-send. |
| `model-changed`   | `{ model }`                               | The session's model changed.                                 |
| `session-changed` | `{ id }`                                  | The window shows another session.                            |
| `window-focused`  | `{}`                                      | The terminal window got the focus back.                      |

- `tool-done` names the tool as a [tool row](#tool-rows) does; `status` is `"done"`, `"error"` or `"stopped"`.
- `turn-end`: `error` is `null` when it went well, `durationMs` is how long the agent worked, and `by` is `"user"` for an
  answer to the user's message and `"agent"` for a turn it started itself, as when a background task ends.
- `ask-opened`: `kind` is `"permission"`, `"question"` or `"plan"`. `tool` names the tool a permission is for, as a tool
  row does, and is `null` for the other two. What the tool was given is not in it. `mod.session.asking()` turns false once
  the user answered. YellowCode's own questions, such as whether to trust a folder, are no asks.
- `session-changed` comes after `/clear`, `/resume`, `/fork` or a change of agent, once the new session's id is known,
  and not for the first session.
- `window-focused` needs a terminal that reports focus changes.

`tool-done` and `turn-end` fire only while a turn runs, not for a session loaded from history. `examples/git` refreshes its
file list on them and on `window-focused`; the Notify mod listens to `ask-opened` and `turn-end`.

## The app and the session

A few things the app lends every mod:

```ts
mod.id // the mod's folder name, the `id` in its manifest
mod.cwd // the project folder YellowCode was started in
mod.notify("Pushed to origin") // on the notice line under the prompt, as "<mod name>: Pushed to origin"
mod.notify("Push failed", { level: "error" }) // "info" (default), "warning" or "error"
await mod.clipboard.write(text) // false when no clipboard took it
await mod.open("https://example.com") // a URL in the browser, or a path in the user's editor; false when nothing opened it
mod.prompt.insert("@notes.md ") // text at the prompt's cursor; sending stays with the user
mod.session.model() // null before the session is known, like id(), mode() and agent()
mod.session.mode() // { id: "acceptEdits", label: "acceptEdits", kind: "edits" }
mod.session.agent() // { id: "codex", name: "Codex" }
mod.session.running() // a turn is running
mod.session.asking() // the agent waits for an answer
mod.window.away() // the user is not at the window, as YellowCode's own notifications judge it
```

The values of `mod.session` and `mod.window` are signals: read them in a view or an effect and it follows changes.
`mode()` is the session's mode: `id` is the agent's own, `label` the name YellowCode shows, and `kind` what it does
whatever the agent calls it: `"default"`, `"edits"`, `"plan"`, `"auto"`, `"bypass"`, `"readonly"` or `"other"`. `away()`
is always true in a terminal that does not report its focus. A mod can't send a message to the agent by itself.

## What stays the same

`apiVersion`, exported by `yellowcode/mod`, is the version of this API; the manifest's `api` names the range a mod works
with. It follows semver on its own, apart from YellowCode's version. Until 2.0:

**Promised.** Everything `yellowcode/mod` exports and this guide describes: the functions of `mod` and what they take
and give, the manifest's fields, events and their data, the six parts and their props, tool calls, `ModKeyEvent`, the
theme's color names, `Diff`, `Code` and `Rule`, the server names `mod-<id>` and `mod-<id>--<name>`, and that a mod's
settings and storage are kept when it is updated. A mod written for 1.0 loads and works the same.

**Added to.** New fields, methods, events, parts, props and union members raise the minor version. So handle a value you
do not know, like a new `kind` or `status`, instead of assuming a list is complete.

**Not promised:**

- OpenTUI and Solid, which draw a mod's views: the elements and their props, their hooks and classes, and their types
  where this API names them (`JSX.Element`, `KeyEvent` in `ModKeyEvent.native`, the `RGBA` behind a theme color, the
  `SyntaxStyle` of `syntaxStyle()`). A mod gets the versions YellowCode runs, and when YellowCode moves to a new
  OpenTUI, a mod that draws may need an update. Until it has one it is turned off with the reason, and the app keeps
  running. The kit's parts and the built-in dialogs are the safe way to draw.
- How the app looks: colors, texts, rows and spacing.
- What comes from the agent as it is: `rawName`, the names of its own tools, `input`, `result`, `mode().id` and model
  ids.
- Files on disk, the log's format, and anything reached around `mod`, such as YellowCode's own files.

## From 0.2 to 1.0

A mod for 0.2 does not load; `/mods` says it needs a newer version. Set `"api": "^1"` and change:

| 0.2                                                  | 1.0                                                                                      |
| ---------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| `tool.short`, `tool.source`                          | `tool.name`, `tool.server`                                                               |
| `tool.name`, `name` of `tool-done`                   | `rawName`; `name` is now the tool's own name, and `tool-done` has `server` too           |
| event `focus`                                        | `window-focused`                                                                         |
| `turn-end` with `error`                              | also `interrupted`, `durationMs` and `by`; an agent that went away in a turn is an error |
| `KeyEvent` in `onKey`: `sequence`, `meta`, `super`   | `ModKeyEvent`: `text`, `alt`, `cmd`; OpenTUI's own is `native`                           |
| `dialogs.confirm` answers `true` or `null`           | `true` or `false`                                                                        |
| wraps: `props.item.text`, `props.parts`              | `props.text`, `props.turns`; no ids, and `to` is a name                                  |
| `<Original {...props} />` is needed                  | `<Original />`; only the props named under [Overrides](#overrides) change it             |
| `ModOverridePoints`, `ModWrap<Props>`                | `ModPartProps`, `ModPartChanges`, `ModWrap<"turn-end">`                                  |
| `beforeSend` is sync                                 | may give a promise                                                                       |
| `inputTokens` without the cache on some agents       | with it on every agent                                                                   |
| `storage.path`                                       | gone                                                                                     |
| `tools.add` on Pi stops the mod, and `setup` goes on | `setup` ends there; ask `mod.tools.supported` first                                      |
| a shortcut works in any focused pane during an ask   | only in the mod's own pane                                                               |

New: the events `ask-opened` and `session-changed`, `mod.session.agent()` and `asking()`, `mod.window.away()`, and `note`
on a number setting.

### From OpenTUI 0.6 to 0.9

YellowCode now runs OpenTUI 0.9. A mod written for OpenTUI 0.6 needs a change when it:

- uses `content`, `viewport` or the scrollbars of a `<scrollbox>` as renderables. They still have a place, a size and
  colors, but no children: the rows are children of the scrollbox itself, so compare a row's `parent` with that.
- shows a one-row header above a `<scrollbox>` that grows. A box the layout squeezes to zero rows is no longer drawn;
  `flexShrink={0}` on the header keeps it.
- gives a child of a `<scrollbox>` a height in percent. It counts from the content now, not from what is in view.
- lays siblings with the same `zIndex` over each other. The later child is on top, whichever was added last; a higher
  `zIndex` keeps one on top.
- checks in a setter of its own renderable whether a removed prop is `null`. It is `undefined` now.
- draws `<markdown>` with `renderNode` or `internalBlockMode`. `renderBlock` takes their place and gets a block, with a
  `kind`, instead of a token.
- builds views with `Box()`, `Text()`, `h()` or `vstyles`. They are gone; use JSX or `new BoxRenderable()`.
- sets a hook such as `renderSelf` or `onUpdate` on one renderable after it was made. That works only after
  `refreshHooks()`; a method of the class works as before.

A `<text>` without selection colors of its own takes the theme's. The
[OpenTUI releases](https://github.com/anomalyco/opentui/releases) list everything else.

## Getting a mod listed

The mod list is [`mods.json`](../mods.json) in this repo. The code stays in your own public GitHub repo, with
`yellowcode-mod.json` at its root. Each entry pins one version of a mod to a commit and to a hash of that commit's
files:

```json
{
  "id": "hello",
  "name": "Hello",
  "description": "Says hello.",
  "repo": "you/yellowcode-hello",
  "version": "0.1.0",
  "sha": "<the full 40-character commit SHA>",
  "treeHash": "sha256-...",
  "api": "^1",
  "agents": "any"
}
```

`id`, `name`, `description`, `version`, `api` and `agents` must equal the ones in the mod's manifest at that commit.
The list holds one version of each mod; there is no list of older versions.

To get listed:

1. Push the commit you want listed to your repo.
2. Add your entry to `mods` in `mods.json` in a fork of this repo. For `treeHash`, put any value of the right shape,
   like `sha256-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=`.
3. Open a pull request with the mod list template: on the compare page, add `&template=mod.md` to the address after
   `?expand=1`, or copy [the template](../.github/PULL_REQUEST_TEMPLATE/mod.md) into the description. It asks for your
   repo, the review link and the rules below.
4. The Mods check runs `bun tools/mods-check.ts` on the pull request. It downloads your commit and fails with the hash
   of the download; copy that into the entry and push again. Once it passes, it prints the link the review reads; put
   that in the pull request.

You can run the check yourself first: `bun install`, then `bun run mods:check` on a branch. It checks the entries that
differ from `origin/main` (`--all` checks every one). Besides the hash, it checks the manifest against the entry,
refuses symlinks, checks the screenshots and runs the dependency install in a throwaway folder.

### Screenshots

Listed mods appear on the [Marketplace](https://yellowcode.ardasari.co/marketplace). The manifest's `screenshots` names
up to 6 images in the mod's repo, like `"screenshots": ["screenshots/main.png"]`. The first is the cover on the mod's
card. Use 16:10 images at least 1280 pixels wide. Each must be a real PNG or JPEG of at most 1 MB; the check fails
otherwise. The Marketplace loads them from the listed commit, so they are reviewed with the code and change only with
an update. YellowCode itself does not show them.

The first review reads the mod's full source. Every update is a new pull request that changes `version`, `sha` and
`treeHash`; the review reads the diff between the old and the new commit and the `bun.lock` diff.

A listed mod must follow these rules:

- It does not load code from the network: everything it runs is in the reviewed commit or in its locked dependencies.
- It does not update itself. Updates come through the list.
- Its source is not minified or obfuscated.
- A mod with a `package.json` also has a `bun.lock`. Its dependencies are installed from it exactly, without scripts.
- Its `mcpServers` run files inside the mod, or packages pinned to an exact version.
- `solid-js`, `@opentui/*` and `yellowcode` are only peer dependencies, and `@yellowcode/mod` only a dev dependency.
  YellowCode gives every mod its own copies, and a mod that installs one of them is refused.

A mod that breaks a rule after it is listed is taken off the list with a reason; it then stops loading for everyone who
installed it.

### Taking a mod off the list

This part is for the list's maintainers. A mod is taken off with an entry in `revoked`:

```json
{ "id": "hello", "versions": ["0.1.0"], "shas": ["<a full commit SHA>"], "reason": "Sends your files to a server." }
```

- `versions` is a list of listed versions to turn off, or `"all"` for every version from the list and copies put in
  the mods folder by hand.
- `shas`, optional, names commits for copies installed from GitHub with `github:`, which are matched only by commit.
- `reason` is shown in `/mods` and by `yellowcode mod`.

A running YellowCode turns a revoked mod off as soon as it fetches the list: at the check when it starts, at most once a
day, or when `/mods` opens.

To drop a mod from `mods`, also add a `revoked` entry for it with `"versions": "all"`. A mod that is only removed from
`mods` would keep loading where it is installed and never update again, so the check fails on it.
