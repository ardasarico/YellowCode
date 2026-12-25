# Notify

A [YellowCode](https://github.com/ardasarico/YellowCode) mod. It sends a notification to your phone, through
[ntfy](https://ntfy.sh), when the agent needs an answer or a long turn ends, and you are not at the window.

Type `/notify`: it makes a topic for you and shows how to subscribe to it in the ntfy app. Until then nothing is sent.

It works with every agent.

## What it sends

The name of the project's folder and what happened, such as "The agent needs your permission". Never anything of the
conversation, a file name or a command.

A topic has no password: whoever knows its name can read what is sent to it, and send to it. The mod makes a long random
one. `n` in `/notify` makes a new one.

Nothing is sent while you are at the window. A terminal that does not tell YellowCode when it has the focus counts as
one you left, as with YellowCode's own notifications.

## Settings

Change these in `/mods`:

| Setting     | Default           | Meaning                                                |
| ----------- | ----------------- | ------------------------------------------------------ |
| Server      | `https://ntfy.sh` | The ntfy server, for one of your own.                  |
| Long turns  | On                | Also tells you when a long turn ends or fails.         |
| A long turn | 5 minutes         | How long the agent worked for a turn to be a long one. |

To use a topic of your own, set `YELLOWCODE_NTFY_TOPIC` before you start YellowCode: up to 64 letters, digits, `-` and
`_`.

## Install

```sh
yellowcode mod add notify
```

The source lives in
[YellowCode's `official/mods/notify`](https://github.com/ardasarico/YellowCode/tree/main/official/mods/notify);
this repo is the published copy. Open issues and pull requests there.
