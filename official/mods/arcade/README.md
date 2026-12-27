# Arcade

A [YellowCode](https://github.com/ardasarico/YellowCode) mod with a small game for while the agent works. YellowCode's
cat runs through a desert, past cacti, birds and the odd cucumber, in a pane under the chat. `/play` opens and closes it.

| Key            | What it does                                                  |
| -------------- | ------------------------------------------------------------- |
| `Space` or `↑` | Starts, jumps, and plays again                                |
| `↓`            | Ducks under a bird; in the air it brings the cat down at once |
| `Esc`          | Closes the game. Your run is still there when you come back   |

The game stops by itself when the agent asks you something or is done, and says so. The keys stay with the game until
you close it, so a jump never answers the agent's question.

It works with every agent, in the colors of your theme, and keeps your best score. The game is drawn as an image, so it
needs a terminal with the kitty graphics protocol, such as [Ghostty](https://ghostty.org) or
[kitty](https://sw.kovidgoyal.net/kitty/), outside tmux.

## Settings

Change these in `/mods`, or drag the pane's edge:

| Setting | Default | Meaning            |
| ------- | ------- | ------------------ |
| Height  | 15 rows | The pane's height. |

## Install

```sh
yellowcode mod add arcade
```

The source lives in
[YellowCode's `official/mods/arcade`](https://github.com/ardasarico/YellowCode/tree/main/official/mods/arcade);
this repo is the published copy. Open issues and pull requests there.
