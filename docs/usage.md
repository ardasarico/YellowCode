# Usage

## Requirements

- macOS or Linux. On Windows, run it inside WSL. Linux with musl, such as Alpine, is not supported yet.
- At least one [supported provider](#providers), installed and signed in. For Claude Code, that means `claude` is on
  your `PATH`; for Codex, `codex`; for opencode, `opencode` 2.4.3 or newer; for Pi, `pi`; for GitHub Copilot, `copilot`
  1.0.129 or newer; for Grok Build, `grok` 2.0.25 or newer; for fx, `fx` 0.0.21
  or newer.
- YellowCode is tested with Claude Code 2.1.293, Codex 0.165.0, Pi 1.4.0 and newer. An older one of these still opens,
  with a line in the chat saying how to update it. opencode, GitHub Copilot, Grok Build and fx older than the
  versions above do not open.
- For images, a terminal that can draw them, such as [Ghostty](https://ghostty.org) or
  [kitty](https://sw.kovidgoyal.net/kitty/). Other terminals and tmux work with images drawn as coarse blocks.
  The first time it starts in one of these, YellowCode says what else differs. `--skip-terminal-check` skips that screen.

## Starting

Run `yellowcode` in the folder you want to work in. The agent starts there too. YellowCode opens with the provider,
model, effort and permission mode you last used in that project. A project you open for the first time gets the model
you used last anywhere.

A mode that asks nothing, such as Claude Code's bypassPermissions, is never remembered. A Permission mode you choose in
`/settings` is for every project and wins over the remembered one; Last used here goes back to it. It also changes the
open session where the agent can. Where it can't, such as Claude Code's bypassPermissions, a line says from when it
holds.

```text
yellowcode [options] ["message"]
yellowcode providers
yellowcode update [<version>]
yellowcode mod <command>
yellowcode theme <command>
yellowcode mcp <command>
```

| Option                  | What it does                                                        |
| ----------------------- | ------------------------------------------------------------------- |
| `-c`, `--continue`      | Opens this folder's last session, on any provider.                  |
| `-r`, `--resume [id]`   | Opens the session with that id, or the `/resume` list without one.  |
| `--model <name>`        | Starts on a model of any provider in use, by a name `/model` finds. |
| `--no-mods`             | Starts without loading any mods.                                    |
| `--skip-terminal-check` | Skips the screen about your terminal.                               |
| `--report`              | Prints a summary for bug reports and exits.                         |
| `-v`, `--version`       | Prints the versions and exits.                                      |
| `-h`, `--help`          | Prints the options and commands.                                    |

- A message on the command line, such as `yellowcode "why does the build fail"`, is sent once the app has started. It
  waits for the questions a start asks, such as [the folder's](#trusting-a-folder). Put it in quotes; after `--`, a word
  that looks like an option or a command is a message too.
- Piped input goes with the message, under it: `bun test 2>&1 | yellowcode "fix this"`. Without a message it waits in
  the prompt, unsent. YellowCode reads it to its end before it starts, and keeps the first 30 KB and the last 70 KB of a
  longer one.
- `--model` is for that start: the next one opens on your last model again, unless you pick another in the app.
- `--model` with a name no model has, or several have, ends with the close ones. With `--continue` or `--resume <id>`
  it has to be a model of the session's provider.
- `--report` has versions, the terminal, YellowCode settings and the last lines of the log. `/report` inside the app
  copies the same text.
- `--version` prints the versions of YellowCode, its mod API and every provider, `not found` for one that is not
  installed, or `unknown` for one whose version it can't read.
- `YELLOWCODE_RECORDING=1` hides the key hints above the prompt and the version on the welcome screen, for a screen
  recording.
- `yellowcode providers` opens the list of providers in the terminal. See [Providers](#providers).
- `yellowcode update` installs the newest version now, or the one you name. See
  [Updating and uninstalling](#updating-and-uninstalling).
- `yellowcode mod` installs and manages mods. See [Mods](mods.md).
- `yellowcode theme` adds a theme from the theme list. See [Themes](themes.md#themes-from-the-list).
- `yellowcode mcp` adds, lists and removes the MCP servers every provider gets. See
  [Shared MCP servers](#shared-mcp-servers).

### Trusting a folder

A project can run commands on your computer through hooks, plugins, MCP servers and agent files. The first time you
start YellowCode in a folder, it asks whether you trust it. Until you say yes, the project's own files of that kind are
off, on every provider. Yours stay on, but for the MCP servers [below](#your-own-things-in-such-a-folder).

- **Yes** starts the session again with them on. It also covers the servers of the project's `.mcp.json`, which the
  question lists. When that file changes later, YellowCode [asks about it again](#shared-mcp-servers).
- **No** keeps them off, and you can work on, except with [Copilot in some projects](#github-copilot-and-grok-build).
  `/trust` asks again.
- Esc leaves the question for the next start.

An answer also closes the same question in your other open windows, and holds there too.

One answer covers a Git repository with its subfolders and worktrees. A repository inside it, and a folder outside Git,
are asked about on their own. The answer counts in YellowCode only and is not written to your providers' files. It wins
over what a provider itself remembers about the folder.

"Found here" names files YellowCode knows of. A folder without them can still hold something harmful, so say yes only to
a project whose author you trust.

While a folder is not trusted:

- Claude Code also leaves out the project's CLAUDE.md, rules, skills, commands and permission rules, and does not read
  what `.claude/settings.local.json` holds.
- Codex also leaves out the project's `AGENTS.md`. The project's skills stay.
- opencode also leaves out the project's skills, commands and agents.
- Pi leaves out the project's `.pi` files and skills, and still reads its `AGENTS.md`.
- Copilot and Grok Build have rules of their own, [below](#github-copilot-and-grok-build), and so has [fx](#fx).

#### Your own things in such a folder

A program found by name can be the project's too: in the project's folder, `npx docs-mcp` runs the project's own
`node_modules/.bin/docs-mcp` when there is one. So while a folder is not trusted:

- Your [shared MCP servers](#shared-mcp-servers) and the mods' start in your home folder. A server that works on the
  folder it starts in sees that one. A server whose `command` or `cwd` is relative or in the project is off.
- Your MCP servers in Codex's and Pi's own config are treated the same way. Pi older than 1.4 runs none of them.
- Your MCP servers in Claude Code's and opencode's own config that start a program are off, and so is a shared one of
  the same name, since those can't be started elsewhere. The ones with a URL stay on. Put a server in the shared list to
  have it in every folder. In Copilot's own config they are off too, and a shared one of the same name runs.
- Grok starts the servers of its own config in the project's folder, and nothing turns them off for one session. So with
  one there that starts a program, YellowCode starts Grok only once you say yes, and if you say no it stays off in that
  folder. The servers Grok takes from Claude Code and Cursor are off.
- fx has one switch for all the servers of its own config, so with one there that starts a program they are all off.
- YellowCode, your provider and what they start do not look for programs in entries of your `PATH` that are relative or
  in the project.
- Hooks and plugins you set up in your provider, and your mods, still run in the project's folder. One that starts a
  program with `npx` can start the project's.

`/mcp` shows which servers are off and why. They are back once you say yes.

## Keys

| Key                          | What it does                                                                                           |
| ---------------------------- | ------------------------------------------------------------------------------------------------------ |
| Enter                        | Send. While the agent works or another session starts, the message waits in the chat                   |
| Shift+Enter / Ctrl+J         | New line                                                                                               |
| Esc                          | Stop the agent's turn or a running `!` command, or close what is open                                  |
| Esc twice on an empty prompt | Open the timeline to rewind, once the agent is done                                                    |
| Ctrl+C                       | Stop the running turn or `!` command. Otherwise close the dialog or clear the prompt; twice quits      |
| ↑ on an empty prompt         | Take the last waiting message back into the prompt. Otherwise your earlier messages                    |
| ↓ on an empty prompt         | Your later messages, then the running shells and the agents below the prompt. Enter opens, Esc returns |
| Tab                          | Move between the prompt and the chat. What you type or paste in the chat goes to the prompt            |
| Enter in the chat            | Open or fold the selected item                                                                         |
| Enter / x in the chat        | On a message that still waits: edit it in the prompt, or remove it                                     |
| Ctrl+F                       | Search in the chat. ↑ and ↓ go to the match above and below, Esc closes                                |
| PageUp / PageDown            | Scroll the chat a page, or the plan you are asked to approve                                           |
| End                          | Jump to the bottom of the chat                                                                         |
| Shift+Tab                    | Switch to your agent's next permission mode                                                            |
| Shift+← / Shift+→            | Previous or next favorite model. See [Models](#models)                                                 |
| Shift+↑ / Shift+↓            | More or less effort                                                                                    |
| Ctrl+P                       | Open the [command palette](#command-palette)                                                           |
| Ctrl+T                       | Show the agents, subagents and shells running in the background                                        |
| Ctrl+B                       | Send the command or agent that is running to the background (Claude Code and opencode)                 |
| Ctrl+Enter / Alt+Enter       | Send now: what runs goes to the background, so the agent reads it at once (Claude Code and opencode)   |
| Ctrl+O                       | After `/report`, open the report it copied                                                             |
| Ctrl+G                       | Write the prompt in your editor. In a [mod pane](mods.md), Ctrl+G or Ctrl+] leaves the pane            |
| Ctrl+S / F3                  | Show or hide the sidebar                                                                               |
| F2                           | See [what changed](#what-changed) in your files                                                        |
| F4                           | Turn ultracode on or off (Claude Code only)                                                            |

On the welcome screen, ↓ moves into your recent sessions and Enter opens one.

`/help` shows the keys and commands you need most, with your own keys in place of the defaults.

A click on a web address opens it in your browser, in a reply and in your own messages. In a code block it stays text.

In a dialog the wheel scrolls the list. A click on a row selects it, and a click on the selected row is Enter. A click
on a tab opens it, and one on `esc` in the corner is the key.
PageUp, PageDown, Home and End jump through a long list. Esc clears a search first, then closes.

While a dialog is open every key is the dialog's: your own shortcuts, the app's and the mods', wait until it closes.
While the agent asks something, the keys are the question's, and the mods' shortcuts and Ctrl+O wait for the answer.

Ctrl+F searches the whole chat: messages, replies, thoughts and tool output. What is folded opens while the search is at
a match inside it and folds again after. İ, I, ı and i count as the same letter, here, in `/resume` and in `@` files.
A long chat from `/resume` is loaded as far back as the search needs.

The sidebar sits beside the chat in a terminal at least 90 columns wide; in a narrower one Ctrl+S lays it over the chat
instead. Drag its edge with the mouse to resize it. Sidebar in `/settings` set to hidden starts sessions without it.

### Your own keys

The Keys tab of `/settings` lists the keys you can change: the ones above except Enter, Esc, Ctrl+C and the arrows,
and the prompt's paste, unfold, undo and redo. Enter on a row and then a key gives the action that key, Del leaves it
without one, and Ctrl+R brings its defaults back. A row turns yellow when its key also does something else. The hints
and the command palette show the keys you set.

A key needs Ctrl, Alt or Cmd. A function key, Tab, PageUp, PageDown, Home, End and Insert work alone, and Shift works
with Enter or an arrow. A key in `settings.json` that breaks this, or is misspelt, and an action that does not exist are
left out: the action keeps its own keys, and a line at start names what was left out.

Some keys depend on the terminal. Ctrl+Enter, Shift+Enter and Cmd reach YellowCode only in a terminal with the kitty
keyboard protocol, such as kitty, Ghostty or WezTerm, so each has a second key that every terminal sends. With that
protocol, keys also work on a layout without Latin letters, by their place on the keyboard.

An action can have several keys in `~/.yellowcode/settings.json`, such as `"keys": { "sidebar": ["ctrl+s", "f3"] }`.

## Command palette

Ctrl+P opens one search over everything you can do, from the prompt, the chat and the welcome screen. Type a few
letters, pick a row with ↑ and ↓, and Enter runs it. Each row shows what it is and, where it has one, its key.

- Commands: the same ones `/` lists. A command that needs an argument is written into the prompt for you to finish.
  Skills and your own commands show once you search for them, and a search that starts with `/` finds commands only.
- Actions: what the keys above do, such as showing the sidebar or switching the permission mode.
- Models: your favorite models, or your provider's models when you have no favorites. See [Models](#models).
- Sessions: the recent sessions of this project, by title. A search looks through the older ones too.
- Settings: each row of `/settings` with its current value. Enter opens `/settings` on that row.

It does not open while the agent waits for your answer or another dialog is open.

## In the prompt

- `/` lists commands: YellowCode's own, your agent's, and those your mods add. Enter runs a command whose name you
  typed in full, and only completes one whose beginning you typed.
- `@` picks a file to mention.
- `!` on an empty prompt enters shell mode, and Esc leaves it. A line that starts with `!` runs as a shell command in
  your project. Its output goes to the agent with your next message, and Claude Code also reads it at once when it is
  idle. A command that still runs stops when another session starts. One you stop says `stopped`, and the agent reads that
  with its output.
- Ctrl+Z takes back what you typed, a word at a time, and Ctrl+Shift+Z brings it back; Cmd+Z and Cmd+Shift+Z do the same.
  They also work where you type an answer to a question. Without the kitty keyboard protocol a terminal sends
  Ctrl+Shift+Z as Ctrl+Z, so give Redo [another key](#your-own-keys) there.
- Ctrl+V pastes an image, a file or text. A long paste folds into one line: Ctrl+X unfolds it and Ctrl+Z folds it back.
  On Linux this needs `wl-clipboard` on Wayland or `xclip` on X11; your terminal's own paste works without them, for
  text. Over SSH it is the only way, as YellowCode can't read your computer's clipboard.
- A video file you drop or paste stays in the prompt as its path. On opencode 2.4.6 or newer, with a model that takes
  video such as Gemini, it becomes `[Video 1]` and goes to the model: MP4, MOV or WebM, up to 20 MB each. Ctrl+Z turns
  the label back into the path.
- Ctrl+G opens what you typed in your editor, the one `$VISUAL` or `$EDITOR` names, and takes it back when you close the
  file. Labels such as `[Image 1]` and `[Pasted text 1 +12 lines]` stand for the pasted content there: it stays as long
  as its label does. A terminal editor takes over the screen meanwhile. For one with a window, such as VS Code or Zed,
  YellowCode adds the option that makes it wait for you, and Ctrl+G again stops the wait. Ctrl+Z brings the old text back.
- Text you copy in YellowCode goes to the clipboard through `pbcopy` on macOS and `wl-copy`, `xclip` or `xsel` on Linux.
  Without them, and over SSH, YellowCode hands it to tmux when it runs there, else to your terminal (OSC 52). Some
  terminals ignore that until you allow it; tmux on your side of an SSH connection needs `set -g allow-passthrough on`.

## Images, videos and 3D models

Images an agent writes in its reply show in the chat, and Enter or a click opens one in a large view. A video shows its
first frame with its name, length and size under it, `▶ demo.mp4 · 0:42 · 14 MB`, and plays in the large view: Space
plays and pauses, ←→ go 5 seconds back and forward, a click on the line under the video goes to that place, and `m`
turns the sound on, which is off at first. `o` opens the file in your own player, and Esc closes the view and stops the
video.

MP4 and MOV files with H.264 video play, with AAC sound. Others, such as the HEVC videos most phones record, show as a
line without a picture and open with `o`. With Motion on Reduced a video waits for Space.

A 3D model, in an STL, OBJ or GLB file of up to 60 MB and 3 million triangles, shows as a picture with its name and
number of triangles under it, `◆ gear.stl · 3,024 triangles`. In the large view it turns slowly until you take it over:

| Key or mouse      | What it does                          |
| ----------------- | ------------------------------------- |
| Drag, or ←→↑↓     | Turn it                               |
| Wheel, or `+` `-` | Zoom                                  |
| Space             | Let it turn by itself, or stop it     |
| `r`               | Back to the first view                |
| `n` `p`           | The next or previous one in the reply |

The view says how large the model is, in the unit the file was made in. Colors and textures of a GLB file and the colors
of an OBJ file show; animations do not. A GLB file packed with Draco or Meshopt can't be read.

## When the agent asks

A permission, a question or a plan shows at the bottom of the chat. ↑ and ↓ choose and Enter confirms.

- In a permission, `v` shows the whole command or change when it was cut. `n` says no and tells the agent what to do
  instead, where the agent takes that. Esc is no.
- In a question, Esc goes back to the chat.

What is asked about depends on the permission mode, which Shift+Tab changes. Pi asks for no permissions.

Ctrl+G opens a plan in your editor, as it does the prompt, and what you save there is the plan that starts. With Keep
planning, your version goes to the agent to plan from. Grok Build
takes no changed plan; tell it what to change with Keep planning.

On Codex, plan mode reads only: a change asks first or fails, also a test or a build that writes files. Starting the plan
or leaving plan mode gives back the access you had.

## Commands

| Command        | What it does                                                        |
| -------------- | ------------------------------------------------------------------- |
| `/help`        | The main keys and commands, on one screen                           |
| `/clear`       | Start a new session. This one stays in `/resume`                    |
| `/rewind`      | [Go back](#rewind-and-undo) to an earlier prompt, with your files   |
| `/redo`        | Undo the last rewind, until your next message                       |
| `/diff`        | See [what changed](#what-changed) in your files                     |
| `/resume`      | Open, search, pin or delete [earlier sessions](#earlier-sessions)   |
| `/fork`        | Continue in a [copy of this session](#copies-of-a-session)          |
| `/providers`   | Add or remove providers                                             |
| `/model`       | Pick a model of any provider you added                              |
| `/agents`      | Assign models to [subagents](subagents.md#agent-files)              |
| `/memory`      | See and manage this project's [memory](#memory)                     |
| `/trust`       | [Trust this folder](#trusting-a-folder), or stop trusting it        |
| `/rename`      | Name the session (`/rename [name]`)                                 |
| `/export`      | Copy the chat, or save it as Markdown (`/export [file]`)            |
| `/btw`         | Ask a side question (`/btw <question>`), even while the agent works |
| `/context`     | How full the context is                                             |
| `/usage`       | Your [usage limits](#usage-limits) and when they reset              |
| `/settings`    | [Settings](#settings), keys, mods and an overview of the session    |
| `/theme`       | Pick a theme                                                        |
| `/mods`        | See and manage your mods                                            |
| `/mcp`         | The [MCP servers](#shared-mcp-servers) of this session              |
| `/skills`      | The skills of this session (Claude Code, Codex and opencode)        |
| `/permissions` | The rules you allowed for good (opencode)                           |
| `/report`      | Copy a summary of your setup for a bug report                       |

`/btw` asks a copy of the session that the agent does not keep, so the answer never enters the chat. The copy can't
change files: Claude Code, opencode and Pi get no tools, and Codex reads only. The band under the answer takes your next
question, which knows the ones before it. Ctrl+Y copies the last answer and Esc closes them all. On Copilot and Grok
Build it works [a little differently](#github-copilot-and-grok-build), and fx does not have it.

Without a name, `/rename` makes one from your messages; with Copilot, Grok Build and fx, type it. `/export [file]` saves
straight to that file, relative to the folder you started in, and never replaces an existing one. The file has the
messages, a line for each tool call, and your `!` commands with the end of their output.

In `/permissions`, Del twice removes a rule. Claude Code keeps its rules in `.claude/settings.local.json` and
`~/.claude/settings.json`, and `/permissions` says so there.

Other commands go to your agent. Each of YellowCode's own hides a command of the same name your agent may have.
YellowCode also handles `/model [name]`, `/effort [level]` and `/plan <message>`, which sends the message in plan mode.
With Claude Code and Codex, `/reload-skills` reloads the skills. Claude Code runs `/login`, `/logout` and `/access`, which
shows the verification programs your account is in, only in its own terminal UI: run `claude` in a terminal for them.

### Earlier sessions

`/resume` lists the sessions of this project folder, from every provider you have. Type to search: first come the
sessions with your words in their title or first prompt, then those where you or the agent said them, with the line that
has them. What tools printed is not searched. YellowCode reads the providers' own files for this, or asks the provider,
and keeps no index of your chats. A provider that takes long to answer is named under the list, and its sessions join the
list once they come.

The chat comes back with your `!` commands and their output. A turn that was cut off, as when you closed the window while
the agent worked, says so.

Ctrl+F pins a session to the top of the list, or takes it off.

Ctrl+D deletes one, after a question that names it. It is gone from the provider too, and its rewind backups go along,
except those of prompts a copy still has. Your project's files are not touched.

- Claude Code has no command for this, so YellowCode removes what its Agent SDK removes: the session's file and folder in
  `~/.claude/projects`. Claude Code's own file backups stay until it cleans up.
- Codex, opencode and Grok Build delete it themselves. Codex keeps a session while a copy of it is there: delete the
  copy first.
- Copilot has no way to delete a session, and fx tells YellowCode of none.
- Pi has no command either. As its own list does, YellowCode hands the file to the `trash` command, or deletes it where
  there is none.

A terminal with the Program Resume Protocol (OSC 7577), such as Rex, can open your session again after it restarts.
Quitting YellowCode yourself ends that.

A session that is open in another YellowCode window can't be deleted, nor one open in Claude Code or Codex itself.
opencode tells only of a session it is working in, so close it there first. Pi tells of none: a Pi session is not
deleted while a `pi` of your own runs in its folder, but one that opened it from another folder is not seen.

### Copies of a session

`/fork` opens a copy of the session in the same window, and what you send next goes to the copy. To branch off from an
earlier message, open the timeline (`/rewind`), press Enter on the message and choose "Open a copy from here". The copy
has what came before the message, and the message waits in the prompt for you to change. The original stays as it was,
in `/resume`. A copy has the same title there and is marked "copy". So is a session that opened as a copy because
another process had it open.

Only the chat is copied. Your files stay as they are now, even in a copy from an earlier message. To take them back too,
rewind. Subagents do not come along: when some still work, YellowCode asks before it stops them. A copy you leave
without a message is deleted, unless you gave it a name with `/rename`. Claude Code saves a copy only once you send a
message in it, whatever its name. In opencode, a copy can't bring back files from before it was made.

### Usage limits

`/usage` opens on All: how much of each limit is left and when it resets, for every provider you added that has limits.
The one in use comes first. ← and → (or Tab and Shift+Tab) switch to a single provider. It shows the time of each reset
and, if the provider says, your plan. The one in use also shows what this session used. With one provider there are no
tabs. YellowCode asks Claude Code, Codex, opencode (OpenCode Go) and Grok Build when `/usage` opens. That takes a moment
and sends no prompt. If one does not answer, you see the last answer it gave since YellowCode started. Nothing is saved.
GitHub Copilot reports its limits only in a session of its own, and Pi and fx report none.

The bars here and in the sidebar fill up as you use a limit. The numbers say what is left, such as "34% left", and so
does the notice when a limit is nearly used up. To read "66% used" instead, set Usage limits in `/settings` to % used.

When a limit cuts your turn off, YellowCode stops there. To have it continue, set When a limit runs out in `/settings`
to Continue after reset. It then counts down to the reset and sends the refused message again in the same session. If
the agent had already started on it, YellowCode sends "Continue where you stopped." instead. Esc stops the wait, and so
does a message of your own. If the reset moves, YellowCode waits for the new time, and a computer that was asleep
continues once it wakes up. Closing the window ends the wait, and nothing is sent after that. Pi, fx and Copilot don't have
this setting: Pi and fx report no reset time, and Copilot's limits last a month.

## Settings

`/settings` has four tabs: Status, Config, Keys and Mods. Config lists YellowCode's settings and, under them, your
provider's own.

| Setting                    | What it decides                                                                                 |
| -------------------------- | ----------------------------------------------------------------------------------------------- |
| Theme                      | The colors. See [Themes](themes.md)                                                             |
| Sidebar                    | Whether a session starts with it: auto, shown or hidden                                         |
| Thinking                   | Show the agent's thinking as a summary, or hide it                                              |
| Finished turns             | Fold a finished turn's tool rows into one line, or show them all                                |
| Motion                     | Reduced stops animations and GIFs, the cat and the window title included                        |
| Usage limits               | Whether YellowCode says what is left of them or what is used                                    |
| Session title              | Who names the session. See [How it works](how-it-works.md#what-yellowcode-adds-to-your-session) |
| Permission mode            | The mode new sessions start in. See [Starting](#starting)                                       |
| Open files in              | The editor or app that files open in                                                            |
| Notifications              | See [Notifications](#notifications)                                                             |
| When a limit runs out      | Stop, or [continue after the reset](#usage-limits)                                              |
| Subagents at once          | See [Subagents](subagents.md#subagents)                                                         |
| Providers' own MCP servers | See [Shared MCP servers](#shared-mcp-servers)                                                   |
| Providers' plugins         | See [Plugins](#plugins)                                                                         |
| Memory                     | See [Memory](#memory)                                                                           |
| Keep rewind backups        | See [Rewind and undo](#rewind-and-undo)                                                         |
| Incoming messages          | See [Sessions working together](subagents.md#sessions-working-together)                         |
| Show them this session     | See [Sessions working together](subagents.md#sessions-working-together)                         |
| Channel                    | See [Updating](#updating-and-uninstalling)                                                      |

A setting that does nothing with your provider is left out, and its saved value stays for the others.

A change to one of your provider's own settings is saved by the provider in its own config, so it also applies outside
YellowCode. `e` on a row opens the file its value comes from.

- Claude Code gets the change as `/config key=value`. `/config`, `/output-style` and `/autocompact` without a value open
  their row.
- Codex writes `~/.codex/config.toml` and takes the change in a new session.
- opencode writes its global `opencode.json`. Only Shell can be changed.
- Pi, Copilot, Grok Build and fx have no settings here yet.

**Open files in** lists Zed, VS Code and Cursor when it finds them: on macOS in `/Applications` or `~/Applications`,
elsewhere by the commands `zed` (or `zeditor`), `code` and `cursor`. When `$VISUAL` or `$EDITOR` names a terminal editor,
such as `vim`, text files open there, in place of YellowCode until you close it, and the list also has System default.
Without one, System default opens a text file in the system's default text editor, and a picture or a PDF in its own
app. It never runs a file: anything else is shown in its folder. On Linux it needs `xdg-mime` and `gtk-launch` for text.

With `NO_COLOR` set in the environment, YellowCode draws every theme in greys. Pictures keep their colors.

## Rewind and undo

Rewind takes the chat back to an earlier prompt, and the project's files with it. Press Esc twice on an empty prompt, or
type `/rewind`. While the agent works, the list of prompts opens, but rewinding waits.

The timeline lists your prompts, newest first, and says what going back to the selected one undoes.

- `r` rewinds the chat and the files.
- `c` rewinds the chat and keeps the files.
- Enter offers both, and Open a copy from here, Go here and Copy.

Results of subagents and messages of other sessions are in the list too, faint and with `←` and the sender's name.

The prompt you went back to returns to the input. When files hold changes the agent did not make, YellowCode lists them
and asks before it takes them. Of files that changed while a command ran it can't tell. It does not ask about those, but
the timeline names them after a `?`. A file you put back with `x` after that prompt goes back too, to how it was then.

`/redo` undoes the rewind, until you send your next message. Until then, anything that would reach the agent on its own
waits: a subagent's result, a late answer, a message from another session and the output of a `!` command. It is sent
after your next message, or when you use `/redo`. What came out of a rewound turn is sent only with `/redo`. A subagent
working for a rewound turn is stopped, and `/redo` does not start it again. You need not empty the input first: a `/`
typed right after a rewind takes the place of the prompt that came back. A click on the row that says how much was
rewound does the same as `/redo`.

To bring files back, `git` must be installed; your project does not have to be a repository. A file YellowCode has no
copy of stays as it is: one git ignores, a large one git does not track (over 10 MB), or one outside the project that a
command changed or that is over 2 MB. In your home folder, in `/`, and in a project with over 1 GB of files git does not
track, files are not tracked at all. The timeline says so.

The copies are deleted after 7 days; **Keep rewind backups** in `/settings` changes that.

To undo one file and keep the chat, use `x` in [What changed](#what-changed).

## What changed

The row that ends a turn says how many files the turn changed, as in `3 files +48 −12 ›`. Files that only you or another
window changed meanwhile do not count. Click it, press F2 or type `/diff` to see them. The window has three views, and Tab
goes through them:

- This turn: what the latest turn changed, also while it still runs. `[` and `]`, or Shift+← and Shift+→, go to the older
  turns that changed files and back.
- This session: what is left of all its turns together, with those from before a switch to another provider.
- Not committed: what differs from the last commit, new files included. It needs a git repository. The other two work in
  any folder, as they come from the snapshots a rewind uses.

↑ and ↓ pick a file, and → goes into its diff, where Esc or ← leads back. In a narrow terminal the diff takes the place of
the files. A `!` marks a file that also holds changes the agent did not make, and a `?` one that may, as when it changed
while a command ran. `o` opens the file in your editor.

In a diff, `n` writes a note on the selected line. `s` puts all your notes in the prompt, each with its file, its line
number and the line, so you can tell the agent what to change.

`x` puts one file back to what it held before the turn, or in This session to before the session. A renamed file gets its
old name back, and a new one goes away. `x` again brings the turn's version back. When the file holds changes the agent
did not make, or may hold some, or a later turn changed it too, YellowCode asks first and says why. `x` waits until the
turn ends, and does nothing in Not committed. A file YellowCode has no copy of stays as it is, such as one git ignores.

The sidebar lists what is not committed under Changes. Click a file to see its diff. With the `git` mod installed, the
mod's own section stands there instead.

YellowCode never runs a program the project's git config names. A file that a git filter such as git-lfs has to read is
listed without its lines.

## Providers

Claude Code, Codex, opencode, Pi, GitHub Copilot, Grok Build and fx are providers. The first time you run `yellowcode`, it
lists the installed ones in the terminal: space selects, Enter continues. `yellowcode providers` opens the same list
later.

Inside the app, `/providers` lists the installed providers, and space adds or removes one. The provider in use and the
last one left can't be removed. A newly installed provider is not added until you add it. Sessions of a removed provider
stay in `/resume` and still open. opencode's are listed then only while its service runs, as YellowCode does not start
it for a provider you have not added.

When the provider YellowCode opens with can't start, for example because you are not signed in to it, the next
installed one you added opens and says why. With none left, YellowCode exits. When you are not signed in, it says what to run;
otherwise it prints `Couldn't start` with the provider's name and its error.

### GitHub Copilot and Grok Build

Both run through their own CLI and its login: `copilot login` and `grok login` sign in, in a terminal. They ask before
they edit a file or run a command. They run as [subagents](subagents.md#subagents) of any provider and start them, and
they get the shared MCP servers and the project's memory.

A few things work differently in **GitHub Copilot**:

- It runs the hooks in a project's `.github/hooks` in every folder, trusted or not. So in a project that has some, your
  first message waits for the question about the folder, and if you say no, Copilot takes no message there.
- It can't rewind a session or copy one. After a rewind, and in a copy, the chat continues in a new session. Copilot
  gets the earlier messages as text and reads files again. The old session stays in `/resume`.
- "Always" for a command counts for every command of that name, for the session.
- It reports its limits, a number of requests a month, only with an answer, so `/usage` is empty until the first one.
- While a command it left in the background runs, its turn stays open. Your messages go into it, and Esc stops both.
- It does not give the images of old messages back when a session opens again, and its own list shows the sessions of
  its subagents.

And in **Grok Build**:

- A permission question names the folder a command runs in when it is not the session's, as Grok's shell stays where the
  last command left it. After a `cd`, and in a copy of a session, it can say that Grok does not tell the folder.
- "Always" for a command counts for that exact line in that folder, for the session. It is not offered outside the
  project or where the folder is not known. If you said always in Grok itself, that holds for the line in every folder.
- It follows the permissions in your Claude Code settings. The `allow` rules there let what they name through without
  asking, those of a project only once you trust its folder. The modes `auto`, `acceptEdits` and `bypassPermissions` do
  not: Grok asks here all the same. With `dontAsk` it refuses what it would ask about.
- What makes it ask is loaded only into sessions YellowCode starts. In one that was made or copied in Grok itself, your
  Claude Code modes `acceptEdits` and `bypassPermissions` hold, and the prompt and a line in the chat say so.
- It starts the servers of a trusted project's `.mcp.json` itself, and those of every such file up to the git root.
  While you have not said yes to one, or it has a server YellowCode can't ask you about, Grok leaves all of the
  project's files off.
- It can start a turn on its own, for example when a command it left in the background ends. The turn shows in the chat,
  and Esc stops it.

A `/btw` question and a [memory](#memory) tidy-up run in a process of their own, outside of your project's folder. They can
change nothing and run nothing there, whatever you allowed. Each one counts against your limit.

- **Copilot** can't copy or delete a session, so each one is a new session that gets the chat as text. It stays in
  Copilot's own list as "YellowCode side request", with that text. YellowCode never shows it, also not in a search.
- **Grok** answers `/btw` from a copy of the session. The copy, or the session of a tidy-up, is deleted after the answer,
  and at the next start when YellowCode was killed before that. What was asked stays in Grok's own history of prompts, for a
  tidy-up the text of the project's memories.
  Your own MCP servers in Grok's config start for it, but their tools are refused.

Copilot and Grok each keep a list of folders you trusted in them. Where that list has the folder and you have not said
yes in YellowCode, YellowCode does not start them, as they would run the project's hooks and servers at once. Grok does
that also when a saved session is only read, so until then its sessions are listed, but not opened or searched.

### fx

[fx](https://fx.sh) is Vercel's coding agent. It is experimental: every release of it can change how it works, so support
for it here is experimental too. It runs through its own CLI and the login it has: `fx login` signs in, in a terminal. The
JSON viewer of the same name is another program, which YellowCode does not take for it.

- It asks before it edits a file or runs a command, whatever mode you saved in fx. Shift+Tab switches to assisted, where a
  model lets through what it finds safe. fx keeps a mode switched to in a session for all your sessions, so YellowCode
  starts it anew in the other mode instead, and your own fx stays as it is. That waits for the turn to end, and a command
  fx left running ends with it.
- What the `permission` rules in your own fx settings allow runs without asking here too.
- "Always" for a command counts for that exact line in that folder, for the session. For edits it covers the project,
  without hidden files and folders such as `.git`.
- `/model` lists the models of the provider fx uses. Pick another provider in fx, with `/provider`.
- It can't rewind a session or copy one. After a rewind, and in a copy, the chat continues in a new session, which gets the
  earlier messages as text. The old one stays in `/resume`.
- A subagent of its own shows as one row, with only its asks and not its work.
- It has no plan mode and no `/btw`, its [memories](#memory) are not tidied up by themselves, and `/usage` shows no
  limits.
- Where you said yes in fx to a project's MCP servers or hooks, and not yet to the folder in YellowCode, fx does not start
  there, as it would run them at once.

## Models

`/model` lists your favorite models first, then one group for each provider you added, the one in use first. A group
shows 20 models, Claude Code's 6, and the current one when it is further down, then `… N more`, which Enter opens. Type
to search them all. opencode and Pi models carry their own provider as a prefix, as in `anthropic/claude-opus-5-5`.

`/model <name>` picks the model with that name or full id, on the provider you are on first. When only another provider
has it, or several models fit, the list opens with the name searched.

- `f` adds or removes a favorite once ↑ or ↓ has moved to a model. Ctrl+F always does.
- `h` hides a model in the same way, and `.` shows or leaves out the hidden ones.

Shift+← and Shift+→ walk your favorites across providers, or the models of the provider in use while you have none. The
older models of Claude Code, which its own `/model` has under "More models", are walked only as favorites.

The prompt shows the model with its provider's logo, and the provider's name while you switch to another one. A terminal
that can't draw images, tmux included, shows the name instead of the logo.

Another model of the provider in use keeps your effort, where it has that level. On another provider you get the effort
this project last used there.

A model of the provider in use switches in place. A model of another provider starts a new session on that provider, and
the chat moves there as text with your next message:

- Your messages and the agent's replies, and shell commands with their output.
- File changes as the file name, other tools as one line each.
- The images you pasted or attached, the newest four, attached to your next message. Images from tools do not move,
  and neither do those of a resumed session that YellowCode no longer has.
- When the chat is too long for the new model, the oldest messages are left out. The first one stays, cut short where it
  would leave less than half of the room to the newest.

On Claude Code and Codex, a `/command` sent first takes the chat along. The other providers run a command without it, and
the chat follows with your next message.

The whole chat moves each time, however often you switch, and keeps its title. The messages that moved stay on the
screen above a line such as `Claude Code → Codex · 12 messages moved`, and Ctrl+F and `/export` cover them. `/diff` goes
through the turns above the line too, but `/rewind` can't go back above it. When you resume the session later, the older
part comes back as the text that moved: messages whole, tools as one line each.

A session in plan, read only or manual mode stays in one that asks as much on the new provider. When the provider has
none, as with Pi, YellowCode asks first, and your message stays in the prompt if you stay. A mode that refuses instead of
asking, such as Claude Code's `don't ask`, counts as manual here. `/resume` asks the same before it opens a session of
such a provider. A switch also asks when it stops something: a running `!` command, background shells or subagents.

`/clear` keeps the model, effort and permission mode of the session it clears. `/new`
does the same but starts in the Permission mode chosen in `/settings`, where one is.

The old session stays in `/resume`. When Shift+← or Shift+→ lands on another provider's model, the prompt shows it and
nothing switches yet. If the chat already has messages, YellowCode asks before it sends yours, says what will move, and
switches only on Switch and send.

For a model whose context window YellowCode does not know, it moves what fits in 128,000 tokens. [How it
works](how-it-works.md#models-of-other-providers) says where the windows come from.

## Shared MCP servers

YellowCode keeps one list of MCP servers and gives it to whichever provider runs the session, on top of the provider's
own. The list comes from two files, both in the `mcpServers` shape of Claude Code's `.mcp.json`:

- `~/.yellowcode/mcp.json`, for every project.
- The project's `.mcp.json`, the nearest one from the folder you start in up to the project's root. A server here
  replaces the global one of the same name.

Claude Code reads every `.mcp.json` from the folder up to `/` by itself. YellowCode switches the servers of all of
them off for Claude Code and asks only about the project's own.

`yellowcode mcp` writes them for you:

```text
yellowcode mcp add brave-search -e BRAVE_API_KEY -- npx -y @brave/brave-search-mcp-server --transport stdio
yellowcode mcp add docs --project --url https://example.com/mcp -H 'Authorization: Bearer ${DOCS_TOKEN}'
yellowcode mcp list
yellowcode mcp remove brave-search [--project]
```

`add` writes to the global file, or with `--project` to the project's `.mcp.json`. A command server takes `-e` for
each variable, a URL server `-H` for each header and `--transport http` (the default) or `sse`. `list` shows each
server with its program or URL and the names of its variables, never their values.

Secrets stay out of the files: write them as `${VAR}` or `${VAR:-default}`, and YellowCode fills them in from its own
environment when a session starts. `-e BRAVE_API_KEY` writes `${BRAVE_API_KEY}`. `add` refuses a literal value, such as
`-e BRAVE_API_KEY=BSA…`, and says how to write it. A server whose variable is not set is left out.

A project's `.mcp.json` comes with the code, so YellowCode asks before it uses its servers. The question about [the
folder](#trusting-a-folder) lists them the first time, and one yes covers both. A file that is new or has changed since
gets a question of its own in the chat when a session starts. For each server it shows the command line or URL as the
file has it, the folder it runs in, the names of the variables it sets and of yours it reads, and which of yours a URL
server sends to which host. A server that sets a variable that changes what a program loads, such as `PATH`,
`NODE_OPTIONS` or `LD_PRELOAD`, gets a warning line. `v` shows the whole list. Yes uses them, and No leaves them out.
Esc leaves the question for the next start. If you say yes to a changed file, Claude Code gets its servers at once.
Another provider gets them in a new session, which starts at once if you have not sent a message yet.

A name has 1 to 32 letters, digits, `-` or `_`. `yellowcode`, `yellowcode-sessions`, `yellowcode-agents`,
`yellowcode-memory` and names that start with `mod-` are YellowCode's own, in any letter case. A project server with
another name, or an entry YellowCode can't read, is left out, for Claude Code too. Servers with different names are
never merged or dropped. When a shared server has the name of one of your provider's own, the shared one wins and the
provider's own is off for the session. When Claude Code's, Codex's, Copilot's or fx's own runs another program or URL,
a notice says so, once for each name.

Providers' own MCP servers in `/settings` decides what else runs. On, the default, each provider also runs the servers
of its own config. Off, it runs only the shared servers, the mods' and YellowCode's own tools. It applies from the next
session.

`/mcp` lists the shared servers first, under Shared, with the state the provider reports. A server that couldn't be
given shows why in place of its state. `→` opens a server's actions, where the provider has them: log in, restart or
reconnect, turn on or off. `Space` turns one of the provider's own servers on or off and `Ctrl+R` reconnects. A shared
server can't be turned off there. The footer shows the keys that work for the selected row.

What each provider does with them:

| Provider       | Shared servers                                                                                                                                                                                                                                                                                                                                                                    |
| -------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Claude Code    | Takes them at any time. A command server that sets its own folder (`cwd`) runs through `/bin/sh`, which goes into that folder first.                                                                                                                                                                                                                                              |
| Codex          | Takes them when a session starts. It can't connect to an SSE server, and can't replace one of its own of another kind, or with settings the shared one can't override; that server is off. When Codex does not say which servers it has, the shared ones are off for that session. With the setting Off, its plugins' servers stay on while [Providers' plugins](#plugins) is On. |
| opencode       | Takes them when a session starts, and can't connect to an SSE server. The servers it gets, and its own switched off, apply to the whole folder in opencode's running service, your other opencode screens there included, until it restarts or reloads the folder.                                                                                                                |
| Pi             | Takes them when a session starts, through a small extension YellowCode keeps in `~/.yellowcode/pi-extensions/`. It can't connect to an SSE server. With the setting On, Pi's own server of the same name wins, and `/mcp` says so.                                                                                                                                                |
| GitHub Copilot | Takes them when a session starts. Its own server of the same name is off, and the shared one is called `<name>-shared` there. With the setting Off, its built-in GitHub server is off too, and its plugins' servers stay on while Providers' plugins is On.                                                                                                                       |
| Grok Build     | Takes them when a session starts. It has no switch for its own servers, so the setting is not shown there and they run beside the shared ones; of two with one name the shared one answers.                                                                                                                                                                                       |
| fx             | Takes them when a session starts. It can't connect to an SSE server, or over plain `http` to another computer. Of two with one name the shared one answers.                                                                                                                                                                                                                       |

[Subagents](subagents.md#subagents) get the shared servers when they keep the provider's own: on Codex, Pi, Copilot
and fx, only with `plugins: true`.

### Why a server is off

| `/mcp` says                        | Why, and what to do                                                              |
| ---------------------------------- | -------------------------------------------------------------------------------- |
| `needs $NAME`                      | The variable is not set in the shell you started YellowCode from.                |
| `waiting for your answer`          | The project's `.mcp.json` is new or has changed. Answer its question.            |
| `off · you said no`                | You said no to the project's `.mcp.json`. `/trust` asks again.                   |
| `off · you have not trusted …`     | The [folder has no yes](#your-own-things-in-such-a-folder). `/trust` asks again. |
| `off · it runs from this folder …` | The same, for a server whose program or `cwd` is in the project.                 |
| `off · replaced by the shared …`   | A shared server has the same name as this one of your provider's.                |
| `starts with the next session`     | You said yes after the session started. `/clear` starts a new one.               |

Other reasons say what is wrong themselves, such as an SSE server on a provider that can't connect to one.

## Plugins

A provider's plugins are the extras installed in it: the plugins of Claude Code, Codex, opencode, Copilot and Grok, and
the extensions and packages Pi finds by itself. Providers' plugins in `/settings` decides whether your sessions load them.
Off, the default, a session starts without them, so their skills, commands, hooks, subagents and MCP servers are not
there. Your own skills, the hooks in your settings files, your own MCP servers and the shared ones stay. On, each
provider loads its plugins as it does by itself. It applies from the next session.

| Provider       | With the setting Off                                                                                                                                                             |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Claude Code    | Every installed plugin is off for the session, and the folders in `CLAUDE_CODE_PLUGIN_DIRS` are not loaded. Its built-in plugins and the skills synced with your account stay.   |
| Codex          | Plugins are off for the session. Your hooks and apps stay.                                                                                                                       |
| opencode       | Nothing changes. opencode loads plugins in its service, which your other opencode screens share, so YellowCode can't leave them off for one session. The row is not shown there. |
| Pi             | Pi starts with `--no-extensions`. Its built-in extensions (MCP, local models, codemode and tool search) and the skills of a package stay. Needs Pi 1.4 or later.                 |
| GitHub Copilot | Plugins are off for the session.                                                                                                                                                 |
| Grok Build     | Nothing changes, as Grok has no switch for it. The row is not shown there.                                                                                                       |
| fx             | Nothing changes, as fx has no plugins.                                                                                                                                           |

YellowCode has no list of plugins. Install, remove and update them in the provider's own CLI, such as `claude plugin`
or `pi install`. One installed while a session runs is left off from the next session on.

A [subagent](subagents.md#subagents) on Claude Code follows the setting unless its file says `plugins: true`.

## Skills on every provider

Each provider loads skills from its own folders, and YellowCode adds nothing to that. Codex, opencode, Pi, GitHub
Copilot, Grok Build and fx read `.agents/skills` in your project and `~/.agents/skills`. Claude Code reads only
`.claude/skills` and `~/.claude/skills`. To keep one copy of a skill for all seven, put it in `.agents/skills` and link it
for Claude Code:

```sh
mkdir -p .claude/skills
ln -s ../../.agents/skills/my-skill .claude/skills/my-skill
```

For skills you use in every project, link from `~/.agents/skills` to `~/.claude/skills` the same way.

Claude Code, opencode and Pi read a project's skills only in a [folder you trust](#trusting-a-folder).

In `/skills`, `Enter` puts the skill's command in the prompt, and `Space` turns the skill on or off (Claude Code and
Codex).

## Memory

YellowCode keeps one memory for each project, and every provider you run there uses it: what a Claude Code session
learned, a Codex or opencode session knows too. Your agent saves a memory when it learns something a later session
should know, such as how you like to work or a decision about the project, and when you tell it to remember something.
Each save, change and removal shows as a line in the chat.

- Every session starts with the list of memories, one line each, and reads a whole memory when it needs it.
- A project is its git repository, so its worktrees and subfolders share one memory. Outside git it is the folder.
- The memories are Markdown files in `~/.yellowcode/memory/`, one folder for each project. `/memory` lists
  them: Enter shows one, `e` opens its file in the app set by [Open files in](#settings) and `d` twice deletes it. `/`
  searches their names and descriptions.
- A memory that looks like it holds a key, token or password is not saved.
- A project's memory holds up to 200 entries. A save that brings it to 160 starts a tidy-up: the model of your session
  gets all of them in one request, without tools, and answers which to merge and which to drop. YellowCode applies
  that and the chat says what changed. `t` in `/memory` starts one by hand, and `u` takes the last one back, along
  with anything saved since. A tidy-up is the only request memory adds.

While this memory is on, the providers' own memories stay off in YellowCode's sessions, so nothing is kept twice. Their
files are left as they are, and a provider you run outside YellowCode works as before. Copilot's memory is kept by GitHub:
Copilot saves nothing to it, and may still know what is there. The first time you open a
project that Claude Code has memories for, YellowCode asks whether to copy them in. Your answer is kept for that
project.

Memory in `/settings` says who remembers, from the next session on:

| Memory         | What it does                                                                         |
| -------------- | ------------------------------------------------------------------------------------ |
| On             | YellowCode's memory. Claude Code's and Codex's own stay off in YellowCode.           |
| Provider's own | Each provider keeps its own memory, as you have it set up. YellowCode's is not used. |
| Off            | No memory, neither YellowCode's nor a provider's.                                    |

[Subagents](subagents.md#subagents) get no memory.

## Notifications

YellowCode asks your terminal for a notification, titled YellowCode, when the terminal is not focused or does not
report focus, and the agent finishes a turn you started, a turn ends in an error, or the agent waits on a permission or
a question. The end of a turn the agent started itself, such as a background task's, does not notify. A terminal
without notifications rings its bell instead, which most show as a sound or a mark on the tab. tmux reports focus only
with `set -g focus-events on`; without it, you are notified while you are at the window too.

Notifications in `/settings`, under Session, says which ones you get:

| Notifications     | What it does                                                                     |
| ----------------- | -------------------------------------------------------------------------------- |
| All               | Every one of the above. The default.                                             |
| Only when waiting | Not the one for a finished turn. Errors, permissions and questions still notify. |
| Off               | None.                                                                            |

The window title shows a spinner while the agent works, whatever the setting, and `(!)` in front after a notification or
a bell was sent, until you focus the terminal again. In a terminal that does not report focus, `(!)` stays until the
agent works again.

For a notification on your phone, run `yellowcode mod add notify`, start YellowCode again and type `/notify`.

## Files it writes

Everything YellowCode keeps is in one folder, `~/.yellowcode`. Set `YELLOWCODE_HOME` to an absolute path to keep it
somewhere else.

| In `~/.yellowcode`                         | Holds                                                                                                                                                                                                                                                                                                                        |
| ------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `settings.json`                            | Your settings from `/settings`, your providers and each one's start mode, favorite and hidden models, the model you used last, the mods you turned off and your keys. `settings.json.bak` is the backup of a settings file YellowCode couldn't read; later ones are numbered.                                                |
| `state.json`                               | Screen state, such as the sidebar width.                                                                                                                                                                                                                                                                                     |
| `mcp.json`                                 | Your [shared MCP servers](#shared-mcp-servers). A project's own are in its `.mcp.json`.                                                                                                                                                                                                                                      |
| `projects/`                                | The provider, model, effort and permission mode each project was last used with.                                                                                                                                                                                                                                             |
| `trust.json`                               | The [folders](#trusting-a-folder) you said yes or no to.                                                                                                                                                                                                                                                                     |
| `pins.json`                                | The sessions you pinned in `/resume`, by project folder.                                                                                                                                                                                                                                                                     |
| `copies.json`                              | The sessions that began as a copy, so `/resume` can mark them.                                                                                                                                                                                                                                                               |
| `mcp-trust.json`                           | Your yes or no to each project's `.mcp.json`, with a fingerprint of the servers it held then.                                                                                                                                                                                                                                |
| `themes/`, `mods/`, `mod-data/`, `agents/` | Your themes, mods, mod data and agent files. `mod-loading/` names a mod while it loads, so that one that hangs stays off.                                                                                                                                                                                                    |
| `models.json`                              | The models each provider listed last, with their names, effort levels and context windows.                                                                                                                                                                                                                                   |
| `logs/yellowcode.log`                      | The log, or the folder in `YELLOWCODE_LOG_DIR`. `YELLOWCODE_DEBUG=1` adds debug lines, which can contain session text. Past 5 MB it is moved to `yellowcode.log.1` and a new one starts.                                                                                                                                     |
| `sessions/`                                | One record and one socket for each open session, in a folder only you can read. A session removes its own when it closes. `opencode-mcp/` in it holds, for each open YellowCode, the names of the MCP servers it handed opencode or switched off there; one left by a crash is removed by a later session, or after 30 days. |
| `snapshots/`                               | Rewind snapshots: copies of files from your projects. They are deleted after 7 days in every project, except those of open sessions; Keep rewind backups in `/settings` changes the number. Past 5 GB in all, YellowCode asks at the next start whether to delete the oldest.                                                |
| `memory/`                                  | Each project's [memory](#memory): one Markdown file for each entry, and `MEMORY.md`, their list.                                                                                                                                                                                                                             |
| `pi-prompts/`                              | One small file per Pi session. Rewind snapshots are filed under a prompt id that Pi does not keep, so YellowCode saves it here.                                                                                                                                                                                              |
| `pi-extensions/`                           | The extension that gives Pi the shared MCP servers. While Pi starts, a file with those servers is here too, which only you can read.                                                                                                                                                                                         |
| `grok-asks/`                               | The small plugin that makes Grok Build ask. It holds the paths of your Claude Code settings files.                                                                                                                                                                                                                           |
| `copilot-instructions/`                    | What YellowCode tells GitHub Copilot about itself, one folder for each open session.                                                                                                                                                                                                                                         |
| `acp-prompts/`                             | One small file per GitHub Copilot, Grok Build or fx session, for the same reason as `pi-prompts/`.                                                                                                                                                                                                                           |
| `acp/`                                     | An empty folder in which GitHub Copilot, Grok Build and fx list their models, and the first two answer `/btw`.                                                                                                                                                                                                               |
| `skills/`                                  | YellowCode's own skills: these docs and the Mod API. Each start brings them up to date and deletes any other file here, so keep your own skills [elsewhere](#skills-on-every-provider).                                                                                                                                      |
| `cache/`                                   | The mod list and the release list. Safe to delete; they are fetched again.                                                                                                                                                                                                                                                   |
| `update-state.json`, `update-hold.json`    | The state of the last update. `update.lock/` is there while one installs.                                                                                                                                                                                                                                                    |
| `versions/`, `install.json`                | The versions the install script put there, and its channel.                                                                                                                                                                                                                                                                  |

`YELLOWCODE_SNAPSHOT_DIR` moves the rewind backups elsewhere, and `YELLOWCODE_SESSIONS_DIR` the `sessions/` folder.

A setting that is not in `settings.json` has its default. A read-only `settings.json` is left as it is, and a change
lasts until you quit. Another open window takes over a change when it starts a new
session or opens `/settings`, `/model` or `/providers`; the session it runs keeps its permission mode.

A few things go to the system's temporary folder instead, in folders whose names start with `yellowcode-`: pictures you
paste into an answer or open from the chat, the empty folder a title request runs in, and the copy of a Pi session a
`/btw` question reads. YellowCode removes the pictures when it quits, and the copy after the question. The prompt you
edit with Ctrl+G is there too while the editor is open, and `pi-extensions/` in `~/.yellowcode` holds for a moment the
MCP servers handed to Pi: both are removed when YellowCode quits, and at the next start if it was killed. When the
path of `~/.yellowcode` is too long for a socket, the `sessions/` folder is `/tmp/yellowcode-<uid>-<hash>` instead.

Your agent keeps its own sessions and settings where it always does: `~/.claude` for Claude Code, `~/.codex` for Codex,
opencode's own service for opencode, `~/.pi/agent` for Pi, `~/.copilot` for Copilot, `~/.grok` for Grok Build and `~/.fx`
for fx.
`/resume` lists the sessions of every installed provider.

## Updating and uninstalling

YellowCode updates itself in the background, however you installed it. At start it checks for a new version if the last
check was an hour ago or more, and then every hour while it runs. It installs what it finds, and the new version runs
from the next start. When an update can't be installed, for example because npm's global folder needs `sudo`, a note in
the bottom right shows the command to run by hand until the update goes through. Click the note to copy the command. Run
with `npx`, `bunx` or `pnpm dlx`, YellowCode installs nothing: the note names the new version and the command that runs
it.

The first start on a new version says so in the same place, once, with the address of the release notes. Click it to
open them.

There are two channels: Stable and Beta. Pick one in `/settings` under Updates. Beta also gets every stable release.
Moving back to Stable keeps the beta you have until a stable release is newer.

`yellowcode update` installs the newest version now. `yellowcode update 0.2.1` switches to that version. After going
back to an older version, YellowCode does not install the one you left again, and updates continue once a newer one is
out. The install script given a version (`bash -s 0.2.1`) holds it the same way, until a release newer than both the one
you left and the newest one then out. Set `YELLOWCODE_DISABLE_AUTOUPDATE=1` to turn the background updates off;
`yellowcode update` still works.

To remove YellowCode, uninstall it the way you installed it:

- Install script: `rm ~/.local/bin/yellowcode` and `rm -rf ~/.yellowcode/versions`
- npm, bun or pnpm: `npm uninstall -g yellowcode`, `bun remove -g yellowcode` or `pnpm remove -g yellowcode`

Then delete `~/.yellowcode`, the folder described in [Files it writes](#files-it-writes). Your agent and its sessions
are not touched.
