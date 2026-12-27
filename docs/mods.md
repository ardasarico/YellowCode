# Mods

A mod adds something to YellowCode: a slash command, a shortcut, a pane beside the chat, a sidebar section, a tool your
agent can call, or a new way to draw part of the screen. Mods are written in TypeScript. To write one, see the
[Mod API](mod-api.md).

> [!WARNING]
> Mods run inside YellowCode as trusted code, with no sandbox. A mod can read and write your files, start programs and
> reach the network, like any program you run. Only install mods you have read or trust.

## Installing

| Command                                      | What it does                                                                                                        |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `yellowcode mod add <id>`                    | Installs a mod from the [mod list](mod-api.md#getting-a-mod-listed), at the commit the list has reviewed.           |
| `yellowcode mod add github:owner/repo[@ref]` | Installs a mod that is not on the list, from a branch, tag or commit. It shows the commit and asks first.           |
| `yellowcode mod update [id]`                 | Updates one mod, or all of them without an id. A mod from GitHub asks before it moves.                              |
| `yellowcode mod remove <id>`                 | Asks, then deletes the mod. Its settings and data stay in `mod-data/`. Delete a mod you copied in by hand yourself. |
| `yellowcode mod list`                        | Lists the installed mods, then the mods on the list you have not installed, under Available.                        |

You can also install a listed mod from `/mods`, under Available. A new mod loads on the next start.

Mods live in `~/.yellowcode/mods/` (under `$YELLOWCODE_HOME` when that is set), one folder each. There are no mods per
project, so cloning a repo never runs its code.

## Updates

Mods from the list update themselves. When it starts, YellowCode checks the list in the background, at most once a day,
and an update takes effect on the next start. It skips a mod whose files you have edited, and a mod copied in by hand,
which is never updated. Update a mod installed from GitHub with `yellowcode mod update`, which asks first.

A mod taken off the list is turned off as soon as YellowCode fetches the list, and `/mods` shows why. Its folder stays
on disk.

## Managing mods

`/mods`, the Mods tab of `/settings`, lists your mods with a mark:

| Mark | Meaning                                                 |
| ---- | ------------------------------------------------------- |
| ●    | On.                                                     |
| ◯    | Off.                                                    |
| ✕    | Failed.                                                 |
| !    | Needs a newer YellowCode or a newer version of the mod. |
| ⊘    | Taken off the list.                                     |

A mod from GitHub that is not on the list is tagged "Unlisted", and one you copied in by hand "Local". The selected mod
shows what it adds, its settings and its last error.

Each mod names the providers it is made for, or works with any provider. With a provider it was not made for, it stays
off and `/mods` shows it as "not for this provider"; a listed mod shows its providers under Available before you install
it, and `yellowcode mod add` installs it all the same but says so when the provider YellowCode opens with is not one of
them. A mod made for an older YellowCode does not load until it is updated; one from the list updates itself, and the
new version loads on the start after.

- `Space` turns a mod on or off.
- `→` opens its settings.
- `Ctrl+R` reloads it.
- `Ctrl+O` opens its folder.

In the chat, `Ctrl+G` or `Ctrl+]` leaves a mod pane that has focus.

When a mod fails, YellowCode turns it off, keeps going and says so under the prompt. `/mods` shows why. It
loads again on the next start, or when you reload it with `Ctrl+R`.

| When                  | The line under the prompt                        |
| --------------------- | ------------------------------------------------ |
| At start              | `! Mod <id> did not load, see /mods: <reason>`   |
| While YellowCode runs | `! Mod <id> was turned off, see /mods: <reason>` |

A mod that hangs while it loads keeps YellowCode from opening. Press `Ctrl+C` and start again: YellowCode leaves that mod
off from then on, until you reload it or it is updated. You can also run `yellowcode --no-mods`. That run loads no mods, so `/mods` lists none:
remove the mod with `yellowcode mod remove <id>`, or move its folder out of the mods folder, then start normally.

## Examples

Install the official mods, in [`official/mods/`](../official/mods), with `yellowcode mod add <id>`, so that they get
updates. Copy an example from [`examples/`](../examples) into your mods folder:

- `terminal`: shells in a pane.
- `notify`: a notification on your phone, through [ntfy](https://ntfy.sh), when the agent needs an answer or a long
  turn ends while you are away. `/notify` sets it up.
- `csv`, an example: draws `csv` and `tsv` blocks as tables.
- `git`, an example: the changed files in the sidebar, with a diff on click and notes on its lines for the agent.
  YellowCode does this [by itself](usage.md#what-changed); with the mod in place, its section stands in for the
  built-in one.
