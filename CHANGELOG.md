# Changelog

## 0.9.5

### Changed

- Undo and redo in the prompt go a word at a time instead of a letter.
- `/access` says that Claude Code shows your verification programs only in its own terminal UI.

### Fixed

- Ctrl+Z and Ctrl+Shift+Z also work where you type an answer, a note or a `/btw` question.
- A line in the prompt no longer starts with a space when the word before it filled the line above.
- `/model`, `/model <name>` and `--model` have all the models Claude Code lists, also those it keeps under "More models".
- `/effort` offers only the levels the Claude model has.
- When you pick several options of a question, the agent sees which option each of your notes is on.

## 0.9.4

### Added

- [fx](https://fx.sh), Vercel's coding agent, through your own `fx` (0.0.21 or newer). fx is experimental and changes
  often, so support for it is experimental too. It has no plan mode, `/btw` or limits here yet.
- Usage limits in `/settings` chooses whether YellowCode says how much of a limit is left or how much is used: in the
  sidebar, in `/usage` and in the notice when one is nearly used up.

### Changed

- The bars of your limits, in the sidebar and in `/usage`, fill up as you use them. The notice when a limit is nearly
  used up says what is left, unless you choose used.

### Fixed

- A picture the agent writes again under the same file name shows as it is now, not as it was the first time, and the
  agent is told to use a new name for each.

## 0.9.3

### Added

- Web addresses in your own messages open on a click, and so do those a reply writes as code.
- Two mods on the mod list. Arcade is a small game for while the agent works, and Cat is a cat in the sidebar that waves
  when the agent needs you.
- A click opens a dialog's tabs, and one on `esc` in its corner works as the key does.
- The agent panel (Ctrl+T) opens while a question waits for you too, and shows what the subagent that asks has done.
  Subagents have a heading of their own there.
- What changed shows files that changed while a subagent's command ran after your turn had ended, marked with `?`. A
  rewind leaves those as they are and says so.

### Changed

- `/diff` goes through the turns from before a switch to another provider too.
- On Claude Code and Codex a `/command` sent first after a switch takes the chat along.
- `/resume` asks before it opens a session of a provider that runs more without asking than your mode, as a switch does.
- Ctrl+C says what quitting stops: a running `!` command, background shells or subagents.
- The answer to a message you sent to a subagent goes to your agent with what you wrote.
- The prompt shows the key that folds a paste back after you unfold it.

### Fixed

- A link or a file path after a line break in the same paragraph opens where you click it. The place to click was off by
  a column for each line above it.
- With Continue after reset, a message the limit refused is sent again once it resets. The notice of a limit goes away
  then too.
- A message you send during a switch to another provider is no longer lost when the switch is called off, and goes to no
  other session. A start that failed stays quiet once you switched again.
- A subagent keeps a message you send while it works, and one that did not go out shows in its view. A yes to all edits
  can no longer take a Claude Code subagent past your session's mode.
- A rewind of only the chat stops the subagents that the undone turns started.
- A rewind and What changed tell your edits from a command's more exactly.
- Enter answers the next question right after an answer.
- Enter in the `/` list runs the command you typed in full, also where a longer one starts with the same name.
- Claude Code's models are there sooner on a first start, without a wait for their context windows.
- `/model`, `--model` and agent files find a model by the name YellowCode shows, such as Haiku 5.5.
- A broken picture, a huge SVG or a 3D file made to never end no longer stops the app. 3D models show up to 3 million
  triangles.
- Notifications come in a tmux that does not report focus (`focus-events` off), also while you are at the window.
- Search follows a reply while it is written.
- A bare `/rename` gives a readable name. A named copy of a Claude Code session says that it is saved only once you send
  a message in it.
- `/login` and `/logout` on Claude Code say what to do instead.
- `/btw` on opencode says why no answer came.
- `yellowcode mcp remove` says which file holds a server that is not where it looked.
- Keys in `settings.json` that could not be read can be set back to their defaults in `/settings`.
- An update through Homebrew looks for the new version first, and says when Homebrew does not have it yet.
- The theme preview shows its colors undimmed, and a theme you added in another window is known. `NO_COLOR` leaves out
  the providers' logos.
- A plan shows once while you are asked about it. The old provider's usage no longer shows while you switch.
- `@` no longer lists Claude Code's own skill folders among your files.

## 0.9.2

### Added

- Eight themes on the theme list: Catppuccin, Dracula, Flexoki, GitHub, Gruvbox, Nord, Rosé Pine and Tokyo Night. Add
  one in `/theme` or with `yellowcode theme add <id>`.
- 3D models in a reply show in the chat, and turn in the large view: STL, OBJ and GLB files.
- A mod can put a section right above usage in the sidebar, with the zone `usage` (Mod API 1.1).
- `/resume` names a provider that is slow to answer and adds its sessions when they come.

### Changed

- A video in the chat shows its first frame, with its length and size under it. Enter or a click plays it in the large
  view.
- Texts about usage limits, earlier sessions, rewind and errors are easier to read.
- opencode has to be 2.4.3 or newer. An older one opened only in a folder you had trusted. Run `opencode upgrade`.
- Switching providers takes the whole chat along each time, not only what was said since the last switch. What moved
  stays on the screen above a line that says where the chat went, Ctrl+F and `/export` cover it, and it comes back with
  `/resume`. The chat keeps its title.
- YellowCode asks before a switch to a provider that runs more without asking than your plan, read only or manual mode,
  and says what the switch stops: a running `!` command, background shells or subagents.
- What changed marks files that may hold changes of yours with `?`, as when a command ran while they changed, and `x`
  asks before it puts them back. The timeline names them, and marks what a subagent or another session sent with `←`.
- A `permissions: read-only` subagent that asks to change a file or run a command is refused at once, and the chat says
  so. On Claude Code and Copilot it starts without a question. A Codex subagent under manual or accept edits runs in
  Read Only and asks before it edits; it ran in Plan and could change nothing. With `permissions: edits` it runs in
  Default when your session is in auto or bypass.
- Passing through a narrower mode with Shift+Tab no longer stops subagents: the mode has to hold for about 1.5 seconds.
  `/fork` asks before it stops subagents that still work.
- Enter in the `/` list runs only a command whose name you typed in full, and completes the rest. `/model` with a name
  your provider doesn't have opens the list searched for it.
- `/new` works with every provider, and starts in the Permission mode chosen in `/settings`.
- A session keeps its first title, and YellowCode asks the agent for one only until it has it, not with every message.
  When you decline a message from another session, that session is told.
- The usage bars in the sidebar show what is left, as `/usage` does. "Show tools" shows every tool row. Home and End
  stay on the line. A plan you edited goes to the agent with Keep planning too.
- `/export` has the output of your `!` commands.

### Fixed

- `yellowcode theme add` asks before it replaces a theme file of your own that has the same name.
- A subagent on a model your session's own provider has runs there. A Claude Code session that asked for
  `claude-opus-5-6` was offered only Grok Build's. Say the provider, or name the model with `@`, to run it on another.
- The large view of an image or a video is no longer empty in a terminal that does not tell its colors.
- A mod's `beforeSend` and `message-sent` see messages to subagents too.
- `/mods` shows the file and line of an error in a mod you linked into the mods folder.
- `x` in What changed and a rewind could take your changes, or another window's, without asking when they were made
  within a second of the agent's. Files a subagent edited were missing there, and the row that ends a turn counted files
  that only you had changed.
- The model you pick is the one the project opens with next time, also after your first message.
- `@` with the name of an agent file runs that agent on Claude Code, which looked for it among its own.
- Agent files, `--model` and `/model` know a model by its full id, such as `claude-sonnet-5-6`. An agent file with an
  error shows in `/agents` with what is wrong, where another agent of the same name ran in its place.
- After you stop a subagent with `x`, your agent hears that you stopped it, and a message that still waited for it shows
  as not sent.
- `!` commands and their output are in the chat again after `/resume`. A Claude Code session that starts with a large
  image is listed again, and a turn that was cut off says so.
- Search finds Turkish words in any case (İ, I, ı, i), opens only the match you are on and folds it again. A `-` in it
  no longer breaks it.
- Pictures no longer flood the terminal after you use your editor, or over SSH.
- A key in `settings.json` that would stop typing is left out and named at start. An emptied file no longer loses your
  other settings, and a read-only one is left alone.
- Chats can move to GitHub Copilot, and to a model whose context window is not known. Pi without a key says how to sign
  in.
- A changed `.mcp.json` is asked about after `/clear` too. An answer about a folder closes the same question in your
  other windows.
- A command that waits behind another question says so, and one you refused no longer counts as run. A narrower window
  no longer reports new lines. A long reason no longer hides a server's name in `/mcp`.
- `/redo` typed right after a rewind is no longer added to the old prompt. `/btw` says why no answer came.

## 0.9.1

### Added

- Ctrl+G on a plan opens it in your editor, and the plan you save is the one that starts. Not on Grok Build, which takes
  no changed plan.

### Changed

- The Git mod left the mod list, as the changes window does the same. Its code is an example now, in `examples/git`.
- The permission to start a subagent on Claude Code says which agent or model starts, and shows its task.
- The prompt shows the provider's logo next to the model, or its name where the terminal draws no images. Pi, GitHub
  Copilot and Grok Build have their logo at the end of a turn too.
- Every provider's model has its maker's brand color, where only Claude Code's had. opencode and Grok Build have none and
  take the text color.
- Many texts in the app are easier to read: notes in `/settings`, descriptions of commands, `/help` and errors. When a
  limit runs out can now be set to Continue after reset, which was called Wait and go on.

### Fixed

- The notes of Memory, Providers' own MCP servers and Providers' plugins in `/settings` are no longer cut off.
- When an update through pnpm fails, YellowCode says why.
- After you pick another provider's model, the prompt shows that provider's name and color.

## 0.9.0

### Added

- GitHub Copilot and Grok Build, through your own `copilot` (1.0.129 or newer) and `grok` (2.0.25 or newer).
- YellowCode asks once whether you trust a new folder. Until you say yes, nothing the project brings runs: no hooks, MCP
  servers or plugins of its own. `/trust` changes the answer. Folders you already use are asked about once too.
- A changes window (F2 or `/diff`): what a turn or the session changed and what is not committed. `x` puts a file back,
  and a note on a line goes to the agent with your next message.
- `/redo` takes back a rewind. A rewind now names files that hold changes of your own and asks before it takes them.
- `/resume` searches in the conversations, pins with Ctrl+F and deletes with Ctrl+D. `/fork` goes on in a copy of the
  session, also from an earlier message.
- Ctrl+F searches in the chat, Ctrl+G opens the prompt in your editor, and `/help` shows the main keys and commands.
- `/usage` shows the limits of every provider you added. With When a limit runs out set to Wait and go on, a turn that
  was cut off goes on by itself after the reset.
- Each project starts with the provider, model, effort and mode it was last used with.
- Any waiting message can be edited or removed: Tab, then Enter or `x`.
- `/btw` takes follow-up questions.
- `/memory` has a search, on `/`.
- Videos play in a large view: MP4 and MOV files with H.264 video that a reply shows or names, and those you sent. On
  opencode 2.4.6 or newer, a video you drop into the prompt goes to a model that takes video, such as Gemini.
- What you type while the chat has the focus goes to the prompt.
- Forms of MCP servers can be filled in.
- `NO_COLOR`, reduced motion and a terminal bell. Terminals without images get text marks, and are told once what is
  different there.
- Command line: `--model`, a prompt or piped text to start with, and more; `yellowcode --help` lists them.
- The Notify mod sends a notification to your phone when the agent waits for you or a long turn ends.
- Mod API 1.0. What it promises to keep and what changed since 0.2 is in [docs/mod-api.md](docs/mod-api.md).

### Changed

- Codex's plan mode is read-only until you start the plan.
- The context meter of Claude Code shows the size at which it compacts the chat, as `/context` does.
- Files open in the editor set by `$VISUAL` or `$EDITOR` when there is one. Nothing is run by opening it.
- `/permissions` asks once more before it removes a rule.
- `/clear`, `/resume` and a switch of the provider stop a running `!` command.
- opencode's service is not started unless you added opencode.
- Mods written for API 0.2 turn off and say that they need a newer version. The changes window takes the place of the Git
  mod.
- Backups for rewind are kept for 7 days instead of 30; Keep rewind backups in `/settings` changes that. When they take
  more than 5 GB, YellowCode asks whether to delete the oldest.
- The accents of the light themes are darker.

### Security

Update if you open projects that others wrote. In earlier versions:

- A project's hooks, plugins and MCP servers could run as soon as a session started in its folder. They now wait for your
  yes to the folder. The same goes for agent files.
- A permission could be given without seeing all of it: a long command or change was cut with no way to read the rest, an
  "always" named only the first of its rules, and Codex could show another command than the one it asked about.
- Ctrl+Enter or Alt+Enter, or an Enter meant for the prompt, could answer a permission with yes.
- A subagent kept its wider permission mode after you narrowed your session's.

### Lost with this update

- A project's memory starts empty. The old files stay in `~/.yellowcode/memory/`, in folders named the old way.
- Files cannot be rewound to prompts from before the update.
- Settings a mod saved under older names go back to their defaults.
- Restart windows of 0.8 that are still open.

### Fixed

- A long chat stays fast, also during a turn with many tool calls.
- A rewind over several prompts stops and warns before it overwrites a file you edited by hand between them.
- Two YellowCode windows no longer undo each other's settings or mod settings. A theme whose file is broken stays
  chosen until you pick another.
- Closing the terminal stops a running `!` command, and the end of a turn no longer marks one that still runs as stopped.
- Resuming an opencode session that is still running shows its turn and the permission it waits on.
- Pi: file changes are recorded for rewind when a tool call arrives whole, rewind works on sessions started in Pi itself,
  and a session folder written with `~` is found.
- Codex: a message sent as a turn ends is no longer reported as dropped while it runs, and a restart no longer leaves an
  app-server behind.
- Changing the model, effort or ultracode and back quickly leaves Claude Code on the value you picked last.
- YellowCode no longer hangs at start when `~/.yellowcode` cannot be written.
- The Git mod no longer holds git's index lock, which could make the agent's own git commands fail.
- `yellowcode mcp add` and `remove` keep the file's permissions, and `yellowcode update` with an invalid version no
  longer crashes after installing.
- Reference-style links show as links when their definition comes later in the reply.
- The "Copied" notice goes away again, and pasting into an option note works on a gallery question.
- Text relayed between sessions no longer breaks characters that span two reads.
- Ctrl+C quits while YellowCode starts.
- Codex: after a restart the session shows what Codex runs with, and a mode you chose, such as Read Only, is applied
  again.
- Enter on a file reference opens the file that is highlighted, also after a turn made a file the reply names.

## 0.8.1

### Fixed

- The npm packages of 0.8.0 were not all published. 0.8.1 is the same app, on npm too.

## 0.8.0

### Added

- The Keys tab of `/settings` changes the keys. Enter on a row and then a key sets it, Del leaves the action without
  a key, and Ctrl+R brings the defaults back. The hints and the command palette show the keys you set.
- Ctrl+S shows or hides the sidebar, Ctrl+G leaves a mod pane, Ctrl+J starts a new line and Alt+Enter sends now. The
  earlier keys still work.
- In a terminal with the kitty keyboard protocol, keys work on a layout without Latin letters, by their place on the
  keyboard.
- `YELLOWCODE_RECORDING=1` hides the key hints and the version, for a screen recording.
- A mod's key can use `cmd`.
- `yellowcode theme add <id>` adds a theme from the new theme list, which starts with `opencode` and `cursor`.
  `yellowcode theme list` shows the list, and `/theme` offers its themes under Available.
- The mod list starts with two mods, Git and Terminal. `/mods` shows them under Available, and Enter installs one.

### Fixed

- An update no longer installs a version that is already installed.

## 0.7.1

### Fixed

- opencode's models no longer go missing from the model list when opencode was still loading as YellowCode asked for
  them.

## 0.7.0

### Added

- A `/` after the first word lists your skills and custom commands, so a skill can go anywhere in a message.
- While the agent works, a live row at the bottom of the chat says what it is doing and for how long.
- While the agent works, the terminal title turns a small circle, so a window in the background shows it is busy.
- When a queued message waits behind a running command or agent, the hints say Ctrl+Enter sends it now.
- Claude Code's auto-compact window can be set from 100k to 1m tokens in 50k steps.

### Changed

- A turn that ended with background shells still running says it is waiting for them, instead of done.
- The model's name shows without the ✻ mark, in the color of the agent it runs on.
- A finished agent's check mark is neutral instead of the agent's color.

## 0.6.0

### Added

- `/btw <question>` asks a side question, even while the agent works. A copy of the session answers it, so the
  answer never enters the conversation, and the copy cannot change your files. Works with Claude Code, Codex,
  opencode and Pi.
- Ctrl+Enter (or Cmd+Enter) sends a message now: the agent reads it at once and its running commands go on in the
  background.
- `yellowcode mod list` also lists the mods on the list you have not installed, under Available.
- A mod can name up to 6 screenshots in its manifest for the [Marketplace](https://yellowcode.ardasari.co/marketplace).

### Changed

- A mod taken off the list turns off as soon as YellowCode fetches the list, not at the next start.
- `yellowcode mod add` says when a mod is not made for the provider YellowCode opens with.
- A mod's `version` must be a semver version, like `"0.1.0"`.

### Fixed

- A subagent of Claude Code keeps the main chat's model when it starts.
- Enter answers the next ask right away after you answer one, instead of being dropped for a second.
- A subagent of a session in auto or bypass mode reads files and fetches pages without asking you.

## 0.5.4

### Fixed

- Agents left unfinished in a resumed session leave the agents panel with your next message.
- A subagent's result no longer sends a "done" notification for the main chat.

## 0.5.3

### Fixed

- An image you paste into an answer to the agent's question shows as `[Image N]` instead of its full file path.

## 0.5.2

### Fixed

- Replies with many images no longer freeze the screen; the chat keeps drawing.
- Install, update and mod commands print clearer output.
- When a turn ends, calls that read images fold into the tool run with the others instead of staying on their own
  rows.

## 0.5.1

### Fixed

- Animated GIFs play in the chat and in the image viewer, where they showed only their first frame.
- When an image in the agent's reply does not show, the agent is told with your next message, so it can fix the
  path.
- An image that does not show says why: not found, too large (over 20 MB) or not a file.

## 0.5.0

### Highlights

- **One memory for every provider.** What the agent learns about your project is kept by YellowCode, so Claude Code,
  Codex, opencode and Pi all read it and it stays when you switch models. `/memory` lists it.
- **A command palette.** Ctrl+P finds every command, model, recent session and setting in one list.
- **A calmer chat.** When a turn is done, its tool calls fold into one line, such as `14 tools · 5 files changed`.
  Enter opens it.

### Breaking

- Providers' plugins are off by default. Turn them on with Providers' plugins in `/settings`. opencode cannot switch
  them off and loads them as before.
- Everything YellowCode keeps now lives in `~/.yellowcode`. Your settings, themes, mods and rewind snapshots move
  there on the first start, and an older version will not find them. `YELLOWCODE_HOME` puts the folder elsewhere.

### Added

- `/settings` opens with an overview of the session: MCP servers, skills, subagents, permissions and memory, each one
  Enter away.
- The Git mod lets you write notes on the lines of a diff and puts them in the prompt for the agent.
- Mods can handle Esc in their own dialogs and use the theme's code and diff colours (Mod API 0.2.2).

### Changed

- `/mcp` opens in its own window, and `/settings` has the tabs Status, Config and Mods.
- `/plugins` is gone, and `/timeline` is no longer listed. Typing `/timeline` still works.

### Fixed

- A resumed Claude Code session keeps the results of tool calls that ran at the same time.
- Images behind an open window no longer stay in their old place or show only half.
- In an opencode session, `/settings` shows the version and the session.

## 0.4.0

### Highlights

- **One MCP list for every provider.** Add an MCP server once with `yellowcode mcp add` and Claude Code, Codex,
  opencode and Pi all get it. `/settings` can turn the providers' own servers off.
- **The agent can read YellowCode's docs.** Every provider gets two built-in skills: these docs, and a guide to
  writing mods.
- **A provider that cannot start no longer stops YellowCode.** It opens the next provider you added and says why.

### Added

- `/mcp` shows the shared servers first, and the reason when one is off.
- The output of `!` commands reaches Codex, opencode and Pi with your next message.
- Images you pasted move with the conversation when you switch to another provider's model.
- Pi takes MCP servers, and its MCP tool calls are labelled in the chat.
- Pi tells you once when it leaves an untrusted project's skills and `.pi` files off.

### Changed

- A project's `.mcp.json` servers start only after you say yes, in Claude Code too. YellowCode asks once for each
  project, and again when the file changes.
- With no provider installed, YellowCode lists how to install each one.
- F4 says when ultracode is not available with the provider in use.

## 0.3.0

### Added

- Paste an image into your answer when the agent asks you a question.
- A question from the agent comes with a short context, shown in the chat above it.

## 0.2.0

### Highlights

- **Mention models and agents.** Type `@` in the prompt to name a model or an agent from any of your providers, and
  your agent hands that part of the work to it.
- **The agent knows YellowCode.** Claude Code, Codex, opencode and Pi are told they run inside YellowCode, so they can
  answer questions about its commands, mods and themes and draw charts, diagrams and images in the chat.
- **Numbers at a glance.** New `stats` and `row` blocks show test results, sizes and short facts as a strip or tiles.

### Added

- Charts use one bar colour and have titles and legends.
- Mods can tell the agent about the blocks they draw.
- A cat word shows while the model thinks.

### Changed

- Long chats scroll smoothly while a reply streams in.
- Updates are checked every hour, and at once when you switch channels.

### Fixed

- Questions from the agent no longer point at a plan or result you have not seen.
- New Claude models show in `/model` even before they get a short name.
- A message sent during a turn stays below the turn until the agent takes it in.
- opencode, Codex and Pi list `/model`, `/effort`, `/context`, `/rename` and `/plan`.
- Commands run on a model you just picked go to that model's provider.
- A background task finishing no longer marks the turn as done.
- Matrix questions have a blank line between their rows.

## 0.1.1

### Fixed

- Claude in Chrome works in YellowCode when you turned it on in Claude Code with `/chrome`.

### Changed

- npm packages are published from GitHub Actions with signed provenance, and their pages have a README.

## 0.1.0

The first release. YellowCode runs Claude Code, Codex, opencode and Pi in one terminal UI, each through its own binary
and your own account.

### Highlights

- **Paste images.** Paste a screenshot or an image file into the prompt and see it before you send.
- **Images and diagrams in the chat.** Mermaid diagrams, charts and images are drawn, not printed as text.
- **Rewind with your files.** Go back to an earlier message and the project goes back too, whoever changed the files.
  `/redo` undoes it.
- **Every model in one picker.** `/model` lists the models of all your providers; pick another provider's and the chat
  moves there.
- **Subagents on any provider.** Hand a task to a Codex model from a Claude Code session and get the answer back.
- **Sessions that work together.** Your open sessions can send each other work, whichever provider each runs.
- **Mods.** Add your own commands, panes, sidebar sections and tools in TypeScript.
