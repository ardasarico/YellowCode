# Git

A [YellowCode](https://github.com/ardasarico/YellowCode) mod. It adds a Git section to the sidebar that lists the
tracked files that differ from the last commit, and shows a file's diff on click. Untracked files are not listed until
they are staged. `/git` opens the same list for the keyboard.

In a diff, `n` writes a note on the selected line and `s` puts every note in the prompt, so you can tell the agent
what to change line by line.

It works with every agent.

## Install

```sh
yellowcode mod add git
```

The source lives in [YellowCode's `official/mods/git`](https://github.com/ardasarico/YellowCode/tree/main/official/mods/git);
this repo is the published copy. Open issues and pull requests there.
