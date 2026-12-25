---
name: yellowcode-docs
description: How YellowCode works and how to use it — keys, the command palette, / commands, seeing and putting back changed files, providers and models, switching models, providers' plugins, skills on every provider, memory, shared MCP servers, subagents, sessions, themes, installing and managing mods, the files it writes, updating and problems. Use when the user asks about "the app", the client, YellowCode, or something on its screen, before answering from memory.
---

The user runs you inside YellowCode. These files describe the installed version. Read the one that fits the question, then answer; do not guess what is not in them.

- `usage.md`: starting, keys, the command palette, the prompt, commands, what changed in the files (F2, `/diff`, notes on a diff, putting one file back), providers, models, shared MCP servers, providers' plugins and why they are off, skills on every provider, memory, files it writes, updating and uninstalling.
- `how-it-works.md`: how each provider runs, what YellowCode adds to a session, what it never does, what it keeps.
- `subagents.md`: subagents on any provider, agent files, sessions working together.
- `mods.md`: installing, updating and managing mods. To write a mod, use the `yellowcode-mods` skill.
- `themes.md`: theme files, their format, and why one does not load.

These files are copied from the YellowCode repo. A link starting with `../` points into that repo (https://github.com/ardasarico/YellowCode), not to a file here, and `mod-api.md` is in the `yellowcode-mods` skill.

If something looks broken, `/report` in the app copies (and `yellowcode --report` prints) a summary the user can share in a bug report.
