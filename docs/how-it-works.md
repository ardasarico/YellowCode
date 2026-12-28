# How it works

YellowCode is a screen for your coding agent. It has no model and no login of its own. When you start it in a
project, it starts your agent in the same folder, sends it what you type and draws what comes back. The agent runs on
your own account, with your own settings, MCP servers and skills. [Its plugins](usage.md#plugins) stay off until you turn
them on, where the agent can leave them off.

On screen, Claude Code, Codex, opencode, Pi, GitHub Copilot, Grok Build and fx are called providers. A session runs one of
them. Subagents can run others beside it, each through its own binary or service in the same way.

## Claude Code

YellowCode runs `claude -p --input-format=stream-json --output-format=stream-json`, with a few more flags, and talks to
it over that stream. Every request goes through the `claude` binary, signed in as you.

This stream is not a public API. Some of the messages YellowCode relies on are internal to Claude Code and can change in
any release. YellowCode is developed against Claude Code 2.1.x. If something breaks after a Claude Code update,
[open a bug report](https://github.com/ardasarico/YellowCode/issues/new?template=bug.yml).

In a [folder you have not trusted](usage.md#trusting-a-folder) every `claude` starts with `--setting-sources=user`.

## Codex

Each session gets its own `codex app-server`, started in the project folder, and YellowCode talks to it over JSON-RPC on
its stdin and stdout. Every request goes through the `codex` binary, signed in as you. YellowCode is developed against
Codex 0.165.x.

Your answer about [the folder](usage.md#trusting-a-folder) goes to each `codex app-server` as a config override on its
command line, so nothing about it is written to Codex's `config.toml`. The project's hooks need Codex's own approval
besides.

## opencode

opencode keeps one local service that its own screens share. YellowCode connects to it the way opencode's TUI does: to
the service that is already running, or else it starts `opencode serve --service`, which keeps running after YellowCode
quits. While opencode is not one of your [providers](usage.md#providers), YellowCode starts nothing of it. YellowCode
never stops the service, and does not start another one while a live one is registered. It needs opencode 2.4.3 or newer.

opencode can keep a project's files off only for a whole service. In a [folder you have not
trusted](usage.md#trusting-a-folder) YellowCode therefore runs an opencode server of its own with project config off,
which ends with YellowCode, and the shared service is not told of the folder. Sessions are the same on both.

## Pi

Each session gets its own `pi --mode rpc`, started in the project folder, and YellowCode talks to it over JSON lines on
its stdin and stdout. Every request goes through the `pi` binary, with your own models and keys. YellowCode is developed
against pi 1.4.x.

> [!WARNING]
> Pi runs every tool without asking first, file edits and shell commands included, and YellowCode does not ask either.
> The prompt shows `no approvals` while a Pi session runs, and the first Pi session says so once.

> [!WARNING]
> Pi does not lock its session files. Do not open the same session in Pi's own screen and in YellowCode at the same
> time, or both write to it and the file can break.

Pi loads a project's own skills and `.pi` files only in a folder you trust. YellowCode gives it [your
answer](usage.md#trusting-a-folder) with `--approve` or `--no-approve` at each start, which Pi does not keep.

Pi has no plan mode or subagents of its own, so those screens do not show, and a Pi session gets no tools to run
subagents or to message other sessions. It does take MCP servers: the mods' and the
[shared ones](usage.md#shared-mcp-servers), which `/mcp` lists. Pi can run as another session's subagent and receive
messages. Questions from your Pi extensions open in YellowCode's own dialog, and their notices show as lines in the
chat.

`/compact` summarizes a Pi session, with anything you type after it as instructions for Pi. What you send meanwhile is
sent once it is done, and Esc stops it.

## GitHub Copilot and Grok Build

Both speak the [Agent Client Protocol](https://agentclientprotocol.com) over stdin and stdout. Each session gets its own
`copilot --acp --stdio` or `grok agent stdio`, started in the project folder, and ends with it. YellowCode tells them
about itself where each takes instructions: Grok as rules of the session, Copilot as a file in a folder of
`~/.yellowcode` that goes away with the session. Neither gets anything written into its own settings.

Grok takes its permission mode from your Claude Code settings. YellowCode turns that off with a variable for `auto` and
with a small plugin of its own for the wider modes, whose hook looks at those settings before each edit and command.
What else differs in a session is in [Usage](usage.md#github-copilot-and-grok-build).

fx speaks the same protocol, as `fx acp`. It gets YellowCode's text as the session's `systemPrompt`, and its permission mode
as an option of the command, since a mode set in a session is written to your fx settings. Its diffs are made by
YellowCode, from what the model asked for and the file itself. [Usage](usage.md#fx) has the rest.

Their saved sessions are listed and read by a short run of the same command in an empty folder of `~/.yellowcode`, so
nothing of a project runs for it. Only fx's are read in the project, as fx moves a session to the folder it opens in.
Neither keeps YellowCode's id of a message, which rewind snapshots are filed under, so
that is kept beside a hash of the message in `~/.yellowcode/acp-prompts`.

YellowCode's own tools, such as its questions, the memory, subagents and the tools of mods, reach them from a small server
in YellowCode itself. It listens on this computer only, on a free port, and takes only calls with the key that session's
agent was given; it ends with the session.

## Models of other providers

`/model` and the subagents need the models of providers that are not running. YellowCode keeps the list each provider
gave last in `~/.yellowcode/models.json`: each model's id, name, effort levels, context window and image support, and
the provider's name, version and when it listed them. Nothing else. The running session fills it. When a provider has
no list there yet, a new version, or a list without context windows, YellowCode starts that provider briefly in the
background, the same way it starts a session, and asks for its models. That sends no request to a model. It happens when
`/model`, Shift+←→, `/agents`, a subagent or `--model` first needs the list.

A chat moves to another provider as plain text. A new session starts there and gets the text ahead of your next message,
marked as earlier context and not a request. The text has the whole chat, also what moved before, and each message once.
Your newest four images go with that message, if YellowCode still has them. The new provider's session file keeps this
text, and YellowCode reads the older part of the chat back from it when you resume the session.
The text is cut to fit the new model's context window, which comes from the provider's model list (opencode, Pi and Grok
Build), from Claude Code for each model as the list is made, from Codex's own `~/.codex/models_cache.json`, or from a
turn on that model that YellowCode has seen. For a model with none of these, the text is cut to fit 128,000 tokens.

## Subagents

Your session gets tools to run subagents on the providers you added, unless it is a Pi session. How they start, which
providers keep your plugins and how permissions work are in [Subagents and sessions](subagents.md#subagents).

## What YellowCode adds to your session

- A short note added to the agent's own instructions that says it runs in YellowCode and what this screen can draw:
  local images, mermaid diagrams, callouts and a few code blocks of its own. The text is in
  [`src/agent/yellowcode-prompt.ts`](../src/agent/yellowcode-prompt.ts). A provider that can run subagents is also told
  that `@` may name one (`SUBAGENTS_NOTE` in [`src/subagents/tool.ts`](../src/subagents/tool.ts)).
- Two skills of YellowCode's, for this session only: `yellowcode-docs`, these docs, which the agent reads when you ask
  about YellowCode, and `yellowcode-mods`, the Mod API and the example mods, for writing a mod. They are written to
  `~/.yellowcode/skills/` and given to each provider its own way:
  - Claude Code gets the folder as a plugin of the session, with `--plugin-dir`, and may read it without asking.
  - Codex gets it as an extra skills folder of its app-server.
  - opencode takes skills folders only in its service's settings, which would reach your own opencode screen too, so
    it gets the skills' names and paths in the session's instructions and reads the files itself.
  - Pi gets it with `--skill`.
  - Copilot gets it in `COPILOT_SKILLS_DIRS`.
  - Grok Build and fx get the skills' names and paths with their instructions, and read the files themselves.
- Its own question tool in place of the agent's, such as Claude Code's `AskUserQuestion`, so questions show in
  YellowCode's own dialog. Pi has no question tool, so it gets none.
- Permission questions come to YellowCode, and you answer them there. Pi asks none.
- Session titles. After your first message, YellowCode asks the agent for a title in a separate request, with that
  message cut to 300 characters. When no title comes, it asks again after the next one, with up to your last 12 messages.
  The title and the line under it in the sidebar then stay. A title that another open session of the project has gets a
  number. Set Session title to your agent's name in `/settings` to turn the request off. Copilot, Grok Build and fx title
  their sessions themselves, so there is no such request. The request for each provider:

  | Provider    | Title request                                                                                             |
  | ----------- | --------------------------------------------------------------------------------------------------------- |
  | Claude Code | `claude -p --model=haiku` with no tools and no saved session                                              |
  | Codex       | A short thread that is not saved, can change nothing and has no tools, on your model at its lowest effort |
  | opencode    | opencode's own text generation on the session's model, or its default one if that fails, in no session    |
  | Pi          | `pi --print` on its default model with no tools, extensions, thinking or saved session                    |

- With Claude Code, the `auto` permission mode the first time in a project. The others start in their own default mode.
  Later sessions start in the mode you last used there, and `/settings` can pick one for every project.
- With Claude Code and Codex, thinking shown as a summary, or hidden if you set Thinking to hidden in `/settings`.
- The tool rows of a finished turn folded into one line, three or more in a row, which opens again with Enter or a
  click. Set Finished turns to Show tools in `/settings` to keep every row.
- Three tools for your other open sessions, `list`, `send` and `broadcast`, given to the agent the same way as the mods'
  tools. See [Sessions working together](subagents.md#sessions-working-together). Pi does not get them.
- Five tools to run [subagents](subagents.md#subagents) on the providers you added. Pi does not get them.
- The tools of the [mods](mods.md) you have turned on, and their MCP servers. Claude Code takes a change to either at
  once, and opencode a change to the tools. Otherwise a change reaches a provider in its next session. Pi takes no tools
  from YellowCode.
- The [shared MCP servers](usage.md#shared-mcp-servers), with each provider's own:
  - Claude Code gets them as servers set for the session over its stream, the same way as the mods'. Claude Code
    reads every `.mcp.json` from the folder up to `/` by itself, so whenever there is one, trusted or not, it is told
    to leave off every server those files name, by name and with no file written. With Providers' own MCP servers
    Off, it starts with `--strict-mcp-config`.
  - Codex gets them as config overrides of the thread it starts. A shared server of the same name as one of Codex's
    own overrides each of the own one's fields. Of the own one, YellowCode keeps only the names of its fields and what
    program or URL it runs. Off switches Codex's own off the same way.
  - opencode gets them added to its running service for the folder, and Off disconnects its own there. Nothing is
    written to opencode's files. YellowCode keeps only the names of what it handed over or switched off, in
    `~/.yellowcode/sessions/opencode-mcp/`, so a later session can take back what one that crashed left. When the
    session closes, YellowCode takes back what no other session of it in the folder still needs.
  - Pi gets them through a small extension of YellowCode's, loaded with `-e`, which reads them once from a file only you
    can read. The file is deleted as soon as Pi has started. With Off, on Pi 1.4 and later, Pi starts with `--no-mcp`,
    and the extension stands in for Pi's own MCP extension, with none of Pi's own servers.
  - Copilot, Grok Build and fx get them with the session, over the Agent Client Protocol.
- The project's [memory](usage.md#memory), unless Memory in `/settings` says otherwise: its rules and the list of
  memories, added to the agent's instructions, and three tools, `remember`, `forget` and `recall`.
  - Every provider but Pi gets the tools the same way as the mods' tools. On Claude Code they run without asking for
    permission.
  - Pi takes no tools from YellowCode, so it gets them from a small MCP server: YellowCode started again as
    `yellowcode memory-server`, which reads and writes only the project's memory folder.
  - Claude Code starts with `CLAUDE_CODE_DISABLE_AUTO_MEMORY=1`, so that process neither reads nor writes its auto
    memory in `~/.claude/projects`. It keeps the list it got at its start through a `/clear`, and the agent can ask
    for the list as it is now.
  - Codex gets `features.memories` and `memories.generate_memories` off as config overrides of the thread. A thread
    opened again is marked the same way, so Codex draws no memories from it later.
  - Copilot starts without its two tools that write to the memory GitHub keeps, and Grok with `GROK_MEMORY=0`.
  - opencode and Pi have no memory of their own. A memory plugin or extension you installed yourself keeps running.
- The output of your `!` shell commands, with your next message. Claude Code also reads it at once when it is idle.

## What it never does

- Read your logins, or keep your keys. To find your MCP servers it looks into config that can hold keys, takes the
  names, programs and URLs from there and drops the rest. The values in a shared MCP server's `${VAR}` come from
  YellowCode's own environment and go only to the provider that runs the server.
- Write your providers' settings itself. A provider setting you change in the Config tab of `/settings` is saved by the
  provider in its own config. With opencode, it does switch servers on and off inside opencode's running service for
  the folder, which your other opencode screens there see, until the service restarts or reloads the folder.
- Talk to a model provider itself.
- Send your prompts, files or sessions anywhere but to your agent. When your agent messages another open session, the
  message goes to that session on your machine and nowhere else. A moved chat or a subagent's task goes only to a
  provider you added.

The only requests YellowCode makes on its own are for updates and mods. It reads `release/channels.json` from the repo
on GitHub when it starts, if the last check was an hour ago or more, and every hour after, and downloads a new
version from GitHub, or runs your package manager, which downloads it from npm. `YELLOWCODE_DISABLE_AUTOUPDATE=1` turns
off this update check only. YellowCode also fetches the [mod list](mods.md) from GitHub at most once a day and updates
listed mods in the background. When a mod is installed or updated, its code comes from GitHub and its dependencies, if
it has any, from npm. `yellowcode theme` and `/theme` read the theme list from GitHub, and the theme you add, only when
you run them. Mods are code you chose to run, so they can do more. See [Mods](mods.md).

## What it keeps on your machine

Settings, your shared MCP servers and your answers about each project's, the model lists, logs, each project's memory
and rewind snapshots, which are copies of files from your projects. To bring in Claude Code's memories of a project it
reads them from `~/.claude/projects` once, when you say yes.
[Usage](usage.md#files-it-writes) lists where each one lives. For `/resume`, YellowCode reads the session lists your
providers keep: Claude Code's `~/.claude/projects`, what Codex's app-server and opencode's service list for the project,
Pi's session files in `~/.pi/agent/sessions`, and what Copilot, Grok Build and fx list.
