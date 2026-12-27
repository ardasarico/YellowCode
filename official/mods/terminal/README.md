# Terminal

A [YellowCode](https://github.com/ardasarico/YellowCode) mod. It puts your shells in a pane next to the chat, in
tabs. `` Ctrl+` `` shows or hides the pane, `Ctrl+1` to `Ctrl+9` switch tabs, and `/terminal new` opens another shell.

The agent gets two read-only tools, `terminal_list` and `terminal_read`, so it can read what a dev server or a test
run printed. It cannot type into your terminals.

It works with every agent. Pi takes no tools from YellowCode, so there it cannot read your terminals.

## Settings

Change these in `/mods`:

| Setting      | Default      | Meaning                                                                                  |
| ------------ | ------------ | ---------------------------------------------------------------------------------------- |
| Position     | Bottom       | Under the chat or to its right.                                                          |
| Height       | 14 rows      | The pane's height at the bottom.                                                         |
| Width        | 80 columns   | The pane's width on the right.                                                           |
| Shell        | `$SHELL`     | A path, or `$SHELL` for your login shell.                                                |
| Keep running | On           | Shells keep running while the pane is hidden. Switching to another provider closes them. |
| Toggle key   | `` Ctrl+` `` | Shows or hides the pane.                                                                 |
| Tab keys     | `Ctrl+1…9`   | Switch to a tab while the pane has the focus.                                            |

## Install

```sh
yellowcode mod add terminal
```

The source lives in
[YellowCode's `official/mods/terminal`](https://github.com/ardasarico/YellowCode/tree/main/official/mods/terminal);
this repo is the published copy. Open issues and pull requests there.
