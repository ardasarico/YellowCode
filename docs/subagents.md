# Subagents and sessions

Two ways to spread work over more than one agent: subagents, which your session starts and waits on, and other open
sessions, which you or your agent hand work to. Both work across providers.

## Subagents

Your agent can run subagents: sessions of their own, on any provider you added, that work on a task while your session
continues. Ask for one, for example "have a Codex model write the tests for this". Your agent runs one of your [agent
files](#agent-files), or names a model directly; then you are asked first which model runs, if any. A model your
session's own provider has too runs there: in a Claude Code session, Opus runs on Claude Code even when Grok Build lists
it as well. To run it on another provider, say so or name it with `@`.

To name the model, type `@` and part of its name: the models and agents a subagent can run as show above the files,
favorites first. Picking one writes its shortest unique name, such as `@deepseek-v4-flash`, or the provider in front
when another row goes by it too (`@opencode/openrouter/deepseek-v4-flash`). The message still goes to your agent, which
decides what to run. A model you named this way in your latest message runs without asking you.

Claude Code asks for a permission of its own before it starts one, except in its auto and bypass modes: which agent or
model starts, and its task. That question is left out where YellowCode asks you anyway, so you get one question. It
stays for an agent file, for a model you named with `@`, and where a rule or a hook of yours asks.

Every provider's session gets the tools to run subagents but Pi's, and Pi can run as a subagent of another session.

- A subagent works in the same folder as your session. Its sessions are not saved and do not show in `/resume`. YellowCode
  can't delete one of Copilot's or fx's, so their own lists still show it.
- It never gets a wider permission mode than your session's. If its provider has no mode as narrow as your session's, as
  with Pi (which asks for nothing), you are asked once in your chat whether it may run. The question says what was asked
  for and what the provider has instead. With your session in auto or bypass and the agent's permissions on `inherit`,
  it runs without asking. An opencode subagent under a session that asks runs in build mode and asks you before each
  edit and shell command.
- A Codex subagent under manual or accept edits runs in Read Only, which asks you before it edits. It runs in Plan, where
  it changes nothing, only when your session plans. One that already runs in Read Only stays in it when your session goes
  to plan mode, and still asks you.
- An agent with `permissions: read-only` is held to that. YellowCode refuses at once when it asks to edit, to run a
  command its provider asks about, to get more access or to start its plan. The agent is told to report the change
  instead, and your chat has a line such as `explore tried to change a file and was refused`. On Claude Code it runs in
  plan mode with Auto mode in plan off, whatever you set, so that every command is asked about but those that only read
  and those your own rules allow. opencode's plan mode asks about no command and Pi asks about nothing, so on these two
  you are asked before such an agent starts.
- Its mode is worked out again for every message it gets, and it never goes past the mode it was given at first.
- When you or your agent narrows your session's mode, every open subagent that is now wider than it is switched, the
  idle ones at once. One that is working is stopped once the mode has held for about 1.5 seconds, so that Shift+Tab can
  pass through a mode on its way to another. What it does until then still runs in the mode it had. The stop ends its
  turn, its background commands and the subagents of its own, and its open asks close. It takes no turn on its own after
  that. It stays open: the next message runs in the new mode, and one already waiting runs right away. A subagent that
  will not stop within 5 seconds, or that starts turns by itself and can't be switched, is closed, which ends all it
  runs.
- The same happens to a subagent that goes past your session's mode on its own, as a Claude Code one may when you
  approve its plan: with your session in plan mode it is stopped and put back in plan mode.
- Where its provider can't switch an open subagent that far, as with Pi, a message is not sent: close it and start a new
  one. An opencode subagent that has been asking you keeps asking before shell commands in plan mode. A Codex subagent
  in plan mode also reads only.
- Its permission questions and other questions show in your chat, marked with its name. They offer no "always" option or
  other answer that would outlive the subagent; if you say yes for this session, that covers the subagent's own session.
  A Claude Code subagent's yes to all edits is left out while your session asks, as it would take it past your mode.
- When it finishes, its last message, the files it edited and how long it took come back to your agent as a message,
  with what it was refused, by you or as read-only. It stays open, so your agent can send it more work, until your agent
  closes it or your session ends.
- At most 6 run at once by default; more wait for a free slot. Subagents at once in `/settings` changes the number,
  from 1 to 10.
- Ctrl+T shows them in the agent panel, under Subagents, where you can follow one. There `m` sends it a message, `x`
  stops it (in its own view) and `c` closes it. It works while a question waits for you too, and shows what the subagent
  that asks has done; Esc goes back to the question. The answer to your message goes to your agent too, with the first
  2,000 characters of what you wrote. After an `x` your agent is told that you stopped it. A message still waiting for a
  subagent that stops or fails is not sent; its view shows the text. When your agent closes one before it answered you,
  your chat says so.
- `/fork` ends your session's subagents. When some still work, you are asked first, and the copy says which were stopped.

A subagent gets none of your session's own tools: no subagents of its own, no other sessions and no mod tools.

### How a subagent starts

The session you work in gets five tools, given the same way as the mods' tools: `agents` lists the agent files and
providers, `run` starts a subagent, `send` gives it more work, `stop` stops its task and `close` closes it. `run`
returns at once, and the result comes back later as a message, so no provider's tool timeout is hit.

A subagent is a new session of its provider, started in your project folder, with the task as its first message. What
differs by provider:

| Provider       | Instructions                               | Not saved as                          | Your plugins, hooks and MCP servers                                   |
| -------------- | ------------------------------------------ | ------------------------------------- | --------------------------------------------------------------------- |
| Claude Code    | Added to the system prompt                 | A session without a saved file        | Hooks and MCP servers kept; plugins as below                          |
| Codex          | Put ahead of the task in the first message | A thread that is not kept             | Left out unless the file says `plugins: true`                         |
| opencode       | Put ahead of the task in the first message | A session deleted when it closes      | Kept; there is no switch to leave them out                            |
| Pi             | Put ahead of the task in the first message | A run without a session file          | Left out unless the file says `plugins: true`                         |
| GitHub Copilot | Added to its instructions                  | A session no list of YellowCode shows | Hooks kept; the rest left out unless the file says `plugins: true`    |
| Grok Build     | Added to its rules                         | A session deleted when it closes      | Kept; there is no switch to leave them out                            |
| fx             | Added to its instructions                  | A session no list of YellowCode shows | Hooks kept; MCP servers left out unless the file says `plugins: true` |

On Codex, Pi, Copilot and fx, a subagent without `plugins: true` has neither your own MCP servers nor your
[shared ones](usage.md#shared-mcp-servers). On Claude Code, opencode and Grok, and with `plugins: true`, it gets the
shared servers, and your own ones as your session has them.

[Providers' plugins](usage.md#plugins) in `/settings` covers your own session, and the `plugins` field covers a
subagent. On Claude Code, a subagent without `plugins: true` has your plugins only when the setting is On. With
`plugins: true` it has them whatever the setting says.

Its permission mode is the widest one its provider has that is no wider than both your session's mode and the agent's
`permissions`. Codex has no mode between Plan and Default, so there a subagent gets Read Only under a session in manual
or accept edits. With `permissions: edits` it gets Default when your session is in auto or bypass, which also runs
commands in the folder without asking.

A subagent and your session share the working tree. The files its edits change count as changes of the turn that asked
for the work, also when it makes them after that turn ended: [What changed](usage.md#what-changed) shows them, and a
rewind undoes them. Files that changed while one of its shell commands ran and no turn of your session did are shown with
a `?`, as you may have changed them yourself. A rewind leaves those as they are and says so; `x` puts one back.

## Agent files

An agent file is a task description with a model. Three are built in:

- **general-purpose**: does a self-contained task end to end, with your session's permissions.
- **explore**: searches and reads the code to answer a question, and changes nothing.
- **worker**: makes a well-defined change and reports what it changed.

Add your own as Markdown files in `~/.yellowcode/agents/` or in your project's `.yellowcode/agents/`, the nearest one
from the folder you start in up to the project's root. The file name is the agent's name. A project's files count only
in a [folder you trust](usage.md#trusting-a-folder). A project file wins over a global one of the same name, and both
over a built-in one. A file with an error counts too: `/agents` shows what is wrong with it, and nothing runs by that name
until you fix it.

```markdown
---
description: Reviews a diff for bugs and says what it found.
provider: opencode
model: openrouter/deepseek-v4
permissions: read-only
---

Review the changes you are given. Reply with each bug, its file and line, and why it is one.
```

- `description`: what the agent is for. Your agent reads it to choose one.
- `provider`: `claude`, `codex`, `opencode`, `pi`, `copilot`, `grok` or `fx`.
- `model`: the model's id as that provider lists it, or the full id behind it, such as `claude-sonnet-5-6` for `sonnet`.
- `permissions`: `read-only`, `edits`, or `inherit`, the default, which goes up to your session's mode.
- `plugins`: `true` starts it with your plugins, hooks and MCP servers, the shared ones included, whatever
  [Providers' plugins](usage.md#plugins) says. Without it, it starts without them on Codex and Pi, and with your
  hooks alone on Copilot and fx. On Claude Code it keeps your hooks and MCP servers, and has your plugins only when that
  setting is On. opencode and Grok have no switch for this and keep them either way.

The body is the agent's instructions. An agent runs only once it has a model on a provider you added. `/agents` lists
every agent with its model: Enter picks a model, written into the agent's file (for a built-in, into a new file in
`~/.yellowcode/agents/`), and `e` opens the file.

## Sessions working together

Every YellowCode session open on your machine can see the others and send them messages, whichever provider each one
runs. Ask your agent to hand something over, for example "give the token tests to the session in ~/work/api", and it
does the rest.

Every provider's session can list and send but Pi's, which gets none of these tools and only receives.

- It lists the open sessions with their title, folder, provider and model, and whether each one is busy, those of the
  same project first. Two sessions share a project when one's folder holds the other's. Inside a git repository the
  repository's root folder counts, so `app/client` and `app/server` share one.
- It sends a message to one session, in any project, or to every session of the same project. A message to every
  session on the machine, such as "I'm shutting down", needs your OK each time. It can attach paths of files and
  folders, images, and, in a folder you trust, its project's `git diff`.
- The message runs in the other session as a new turn, after the current one if that session is busy. The sender does
  not wait. A reply comes back later as a message of its own.
- A session that handles a message sent to everyone can only reply to its sender.

Listing the sessions never asks for permission. On Claude Code, sending a message follows your permission rules, like
any other tool. On Codex, GitHub Copilot, Grok Build and fx it goes out without asking. A message to every session on
the machine always asks.

Two settings under Other sessions in `/settings` apply to the open session only:

- **Incoming messages**: Run right away, or Ask first. With Ask first, each message waits until you say yes.
  If you decline one, the session that sent it is told.
- **Show them this session**: No hides the session from the others, and it takes no messages. It can still send.

Only sessions open in YellowCode on this machine take part. Closed sessions, sessions started outside YellowCode and
other machines do not.
