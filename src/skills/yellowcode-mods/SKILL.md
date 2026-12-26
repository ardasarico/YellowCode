---
name: yellowcode-mods
description: Write, change or debug a YellowCode mod — a TypeScript add-on that adds commands, shortcuts, panes, sidebar sections, dialogs, tool rows, code fences, overrides, agent tools or MCP servers to YellowCode. Use when the user wants YellowCode itself to do or show something new.
---

`mod-api.md` is the full API of the installed version; read the parts you need before writing code. `examples/` holds the official Notify and Terminal mods, a Git one and a csv one.

`mod-api.md` is copied from the YellowCode repo: where it names `official/mods/<name>` or `examples/<name>`, read `examples/<name>` here. Its `../` links point into the repo (https://github.com/ardasarico/YellowCode), and `mods.md` is in the `yellowcode-docs` skill.

Work like this:

1. Make the mod in `~/.yellowcode/mods/<id>/` (under `$YELLOWCODE_HOME` when set): `yellowcode-mod.json` (copy the `api` range from the manifest in `mod-api.md`) and an entry file whose default export is `defineMod(...)` from `yellowcode/mod`.
2. A new mod folder loads on the next start. Tell the user to restart YellowCode; after that, Ctrl+R on the mod in `/mods` reloads the entry file (files it imports need a restart).
3. You cannot see the screen. Check the result in `/mods` (load time, what it adds, last error) and in `~/.yellowcode/logs/yellowcode.log` (under `$YELLOWCODE_HOME` when set, or the folder in `$YELLOWCODE_LOG_DIR`), lines starting `[mod <id>]`; ask the user what they see.

Pitfalls:

- A mod that throws in setup, a handler, a view, a timer or a promise is turned off at once. Catch what may fail in normal use, such as a `fetch`, and log it or tell the user with `mod.notify`.
- Nothing checks a mod's types when it loads: run `tsc` as `mod-api.md` describes when TypeScript is at hand.
- Pass `env: process.env` to every `Bun.spawn`.
- Prefer the kit (`Diff`, `Code`, `Rule`), the built-in dialogs and plain `<box>` and `<text>`: OpenTUI is not covered by the API's promise, so a mod that leans on more of it can need an update later.
- `setup` has 5 seconds.
- Mods run with no sandbox; do not add network calls or file writes the user did not ask for.
- Theme colours are not mods: point the user to themes in the `yellowcode-docs` skill.
