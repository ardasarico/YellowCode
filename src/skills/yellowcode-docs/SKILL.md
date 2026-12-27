---
name: yellowcode-docs
description: How YellowCode works and how to use it — keys, the command palette, / commands, settings, rewinding and undoing changes, seeing changed files, earlier sessions, usage limits, notifications (also on a phone), folder trust, providers and models, plugins, skills on every provider, memory, shared MCP servers, subagents, sessions working together, themes, installing and managing mods, the files it writes, updating and problems. Use when the user asks about "the app", the client, YellowCode, or something on its screen, before answering from memory.
---

The user runs you inside YellowCode. These files describe the installed version. Read the one that fits the question, then answer; do not guess what is not in them.

- `usage.md`: the way to most answers. Starting and command line options, trusting a folder, keys, the command palette, the prompt, answering asks, `/` commands, earlier sessions, usage limits, every setting, rewind and undo, what changed in the files, providers and what differs on Copilot and Grok Build, models, shared MCP servers and why one is off, plugins, skills, memory, notifications, the files it writes, updating and uninstalling.
- `how-it-works.md`: how each provider runs, what YellowCode adds to a session, what it sends and keeps.
- `subagents.md`: subagents on any provider, agent files, sessions working together.
- `mods.md`: installing, updating and managing mods, why one is off or failed, and the mods in the repo. Install Notify (for the phone) and Terminal with `yellowcode mod add <id>`, so that they get updates. `git` and `csv` are examples and not on the list: copy their folder from `examples/` in the `yellowcode-mods` skill into the mods folder. That skill is also the one for writing a mod.
- `themes.md`: adding themes (`/theme`, `yellowcode theme add`), making one, and why one does not load.

These files are copied from the YellowCode repo. A link starting with `../` points into that repo (https://github.com/ardasarico/YellowCode), not to a file here, and `mod-api.md` is in the `yellowcode-mods` skill.

If something looks broken, `/report` in the app copies (and `yellowcode --report` prints) a summary the user can share in a bug report.
