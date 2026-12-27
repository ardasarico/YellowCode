# Cat

A [YellowCode](https://github.com/ardasarico/YellowCode) mod. YellowCode's cat sits in the sidebar, on the line above your
usage, and shows how the session goes:

| When                                                | The cat                       |
| --------------------------------------------------- | ----------------------------- |
| The agent works                                     | Watches the chat              |
| The agent asks you something                        | Waves a paw                   |
| One of the agent's tools failed a moment ago        | Ducks                         |
| The agent is done                                   | Stretches, and hearts come up |
| The turn ended in an error, until your next message | Lies down under a rain cloud  |
| Nothing happened for three minutes                  | Sleeps                        |

Its coat has the color of the model at work: oranges for Claude, a shade each for Opus, Sonnet and Haiku, blue for GPT, a
black cat for Grok, and more. A model it does not know gets YellowCode's own yellow.

It works with every agent and needs YellowCode 0.9.2 or newer. In a terminal that draws no images it is a small face made
of text. Ctrl+S shows and hides the sidebar.

## Settings

Change these in `/mods`:

| Setting | Default | Meaning                                          |
| ------- | ------- | ------------------------------------------------ |
| Moves   | On      | Off keeps the cat still. Its mood still changes. |

## Install

```sh
yellowcode mod add cat
```

The source lives in
[YellowCode's `official/mods/cat`](https://github.com/ardasarico/YellowCode/tree/main/official/mods/cat);
this repo is the published copy. Open issues and pull requests there.
