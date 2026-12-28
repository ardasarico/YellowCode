<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/logo-dark.svg">
    <img src="assets/logo-light.svg" alt="YellowCode" width="400">
  </picture>
</p>

<h3 align="center">A terminal can be a nice place to work.</h3>

<p align="center">
  <a href="https://www.npmjs.com/package/yellowcode"><img src="https://img.shields.io/npm/v/yellowcode?label=npm&color=ffcc00" alt="npm version"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-GPL--3.0-blue" alt="License: GPL-3.0"></a>
  <img src="https://img.shields.io/badge/platform-macOS%20%7C%20Linux-lightgrey" alt="Platform: macOS and Linux">
</p>

<p align="center">
  <a href="https://yellowcode.ardasari.co">Website</a>&nbsp;&nbsp;·&nbsp;&nbsp;<a href="#install">Install</a>&nbsp;&nbsp;·&nbsp;&nbsp;<a href="docs/README.md">Docs</a>&nbsp;&nbsp;·&nbsp;&nbsp;<a href="docs/mods.md">Mods</a>&nbsp;&nbsp;·&nbsp;&nbsp;<a href="https://yellowcode.ardasari.co/marketplace">Marketplace</a>&nbsp;&nbsp;·&nbsp;&nbsp;<a href="docs/themes.md">Themes</a>
</p>

YellowCode is a terminal app for coding agents. Free and open source. Works with the agents and accounts you already have:
Claude Code, Codex, opencode, Pi, GitHub Copilot, Grok Build and fx.

<p align="center">
  <img src="assets/demo.gif" alt="A YellowCode session: a screenshot pasted into the prompt, an edit shown as a diff, an answer with a chart and a flowchart, the window of changed files, a change rewound with its file, and the command palette">
</p>

## What you get

- **Paste images.** Paste a screenshot or an image file and see it before you send.
- **Visual answers.** Diagrams, charts and images are drawn in the chat, videos play in a large view, and 3D
  models turn in it.
- **See what changed, and undo it.** Read the diffs of a turn or the whole session, put a file back, or go back to any
  message and the files go back with it.
- **All your agents in one app.** Every provider's models are in one list. Pick another and the chat moves there.
- **One memory.** What the agent learns about your project stays when you switch models.
- **Agents that team up.** Hand a task to an agent on another provider and get the result back. Your open sessions can
  send each other work too.
- **Mods and themes.** Add your own commands, panes and tools in TypeScript, or change the colors with a JSON file.

> [!TIP]
> Use [Ghostty](https://ghostty.org) or [kitty](https://sw.kovidgoyal.net/kitty/) if you can. They draw images
> best. Where a terminal can't draw them, and in tmux, images are coarse blocks.

## Install

```sh
# Install script
curl -fsSL https://raw.githubusercontent.com/ardasarico/YellowCode/main/install.sh | bash

# Package managers
npm i -g yellowcode
bun add -g yellowcode
pnpm add -g yellowcode
```

Then run `yellowcode` in your project.

- **You need:** macOS or Linux (not Alpine yet), or Windows inside WSL. At least one
  [supported provider](docs/usage.md#providers), signed in. The first run asks which ones to use.
- **Updates:** it keeps itself up to date. To try new versions early, run the install script with `bash -s beta` or
  install `yellowcode@beta`. More in [Usage](docs/usage.md#updating-and-uninstalling).
- **Differences:** some things don't work on every provider, and Pi never asks before it edits a file or runs a command.
  See [Usage](docs/usage.md), and there [GitHub Copilot and Grok Build](docs/usage.md#github-copilot-and-grok-build) and
  [fx](docs/usage.md#fx).

## How it works

YellowCode starts your agent in your project folder. It passes your input to it and renders the output. No model, no
login, no server of its own. It never reads your logins and never keeps your keys. See
[How it works](docs/how-it-works.md).

## FAQ

<details>
<summary>Is YellowCode another coding agent?</summary>

No. You're still using yours, YellowCode just runs it for you and gives it a new screen.

</details>

<details>
<summary>Is it free?</summary>

Yes, and open source. There is no account or API key of ours: it starts the agent you already have installed, signed in
as you. You pay your provider as you do today.

</details>

<details>
<summary>Can I use my Claude or ChatGPT subscription?</summary>

Yes. YellowCode runs the `claude` or `codex` you installed and signed in to yourself. Your provider decides what a plan
covers, and that can change. [Anthropic's rules](https://code.claude.com/docs/en/legal-and-compliance) are on their
site.

</details>

<details>
<summary>Does my code pass through your servers?</summary>

No, there are none. Prompts and files go only to your agent. YellowCode itself contacts GitHub and npm, and only for
updates, mods and themes.

</details>

<details>
<summary>Do my settings, MCP servers and skills still work?</summary>

Yes. A project's own ones start once you trust its folder. Plugins are off until you turn on Providers' plugins in
`/settings`, except on opencode and Grok Build, where they are always on. To share MCP servers between providers, add
them with `yellowcode mcp add`.

</details>

<details>
<summary>Who makes it?</summary>

[Arda Sarı](https://github.com/ardasarico), as an independent open-source project. It isn't affiliated with the companies
that make the agents.

</details>

## Contributing

Bug or idea? Open an [issue](https://github.com/ardasarico/YellowCode/issues/new/choose). Want to work on the code? See
[Contributing](CONTRIBUTING.md).

## License

[GPL-3.0](LICENSE). Copyright (C) 2026 Arda Sarı.
