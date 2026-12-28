# Contributing

Thanks for helping. Bug reports, fixes and new mods are all welcome.

## Reporting a bug

Open a [bug report](https://github.com/ardasarico/YellowCode/issues/new?template=bug.yml). The form asks for what
`yellowcode --report` prints, so have that ready.

## Before you start

For a bug fix, open a pull request. For a new feature or a bigger change, open a
[feature request](https://github.com/ardasarico/YellowCode/issues/new?template=feature.yml) first so we can agree on it
before you spend time on code.

## Setting up

You need [Bun](https://bun.sh) and a supported provider, installed and logged in.

```sh
git clone https://github.com/ardasarico/YellowCode
cd YellowCode
bun install
bun run dev
```

`bun run dev` starts YellowCode in the repo folder. To try it in another project, run `bin/yellowcode` from this repo
while you are in that project, or put it on your PATH.

### Without an agent

The repo has recorded Claude Code sessions in `fixtures/sessions/`. A replay plays one back without starting the
agent, so it needs no login and costs nothing:

```sh
bun run dev --replay fixtures/sessions/chat.jsonl
```

Enter sends the next recorded message or answer. `--speed <number|instant>` changes the playback speed. `Ctrl+C` twice
quits.

## Making a change

- Write everything in English: code, comments, docs and commit messages.
- Keep code plain. Add a comment only when the code cannot explain itself.
- Add tests where they guard a real risk, and keep them small.
- Run `bun run check` before you push. It runs the type check, lint, format check, the mod API types check and the
  tests.
- If you change the mod API, run `bun run types` and update [the Mod API guide](docs/mod-api.md).
- Code blocks are highlighted with the grammars in `src/ui/markdown/parsers/`. To add or update one, edit
  `tools/parsers-config.json` and run `bun run parsers`.

What passes between YellowCode and an agent is not a public API, so a change that reads or sends new messages needs a
recorded session that shows them.

| Provider    | Scenarios                   | Record with                           | Recordings go to     |
| ----------- | --------------------------- | ------------------------------------- | -------------------- |
| Claude Code | `tools/record/scenarios.ts` | `bun run record <name>`               | `fixtures/sessions/` |
| Codex       | `tools/codex/scenarios/`    | `bun tools/codex/record.ts <name>`    | `fixtures/codex/`    |
| opencode    | `tools/opencode/scenarios/` | `bun tools/opencode/record.ts <name>` | `fixtures/opencode/` |
| Pi          | `tools/pi/scenarios/`       | `bun tools/pi/record.ts <name>`       | `fixtures/pi/`       |

GitHub Copilot, Grok Build and fx share `tools/acp/scenarios.ts`: record with
`bun tools/acp/record.ts <copilot|grok|fx> <name>` into `fixtures/acp/`.

Add a scenario and record it. Claude Code runs a live `claude` on your account, and Copilot your own `copilot` login,
where every prompt counts against its quota. Codex, opencode, Pi, Grok and fx run your installed binary (`opencode` from
`~/.opencode/bin`) in a throwaway home against a local stand-in for the model API, so they need no login and cost
nothing. With Codex, opencode and Pi, `--check` records again and compares the result with the committed one.

Tests replay these recordings, and many compare the result with the expected results in `fixtures/goldens/`. When a
change alters them on purpose, run the tests with `UPDATE_GOLDENS=1` (Claude Code), `UPDATE_CODEX_GOLDENS=1`,
`UPDATE_OPENCODE_GOLDENS=1` or `UPDATE_PI_GOLDENS=1` to write them again, and read the diff before you commit.

## Builds and releases

`bun run build` makes the standalone binaries for macOS and Linux in `dist/`, and `bun run build:check` checks that a
mod loads in the one for your machine.

Releases are made by the maintainer, on a Mac, with `bun run release beta` and `bun run release stable`. The command
runs the tests on that Mac and starts the release on GitHub, which runs the tests on Linux and builds the binaries. It
then starts the macOS binaries on the Mac and, if they work, approves the job on GitHub that publishes everything. If it
stops on the way, `bun run release --run <id>` goes on with the same run.

## Commits and pull requests

Commit messages follow [Conventional Commits](https://www.conventionalcommits.org/): `type(scope): subject`, for
example `fix(ui): keep the sidebar width after a resize`. Keep to the subject line, and add at most one short sentence
of body.

Keep a pull request to one change. Say what it fixes or adds, and how you checked it.

## Mods

To get a mod on the mod list, see [Getting a mod listed](docs/mod-api.md#getting-a-mod-listed).

When YellowCode runs from the repo, it links its own `solid-js`, `@opentui/*` and `yellowcode` into
`mods/node_modules/` instead of giving them to mods at load time. A mod must then not install `solid-js`, `@opentui/*`
or `yellowcode` itself, and does not need the types package `@yellowcode/mod`. A mod kept in another folder can link
its `node_modules` to YellowCode's, which also gives the API's types. That folder is made the first time YellowCode
starts with a mod in place:

```sh
ln -s ~/.yellowcode/mods/node_modules ~/my-mods/hello/node_modules
```

## License

By contributing, you agree that your work is released under the [GPL-3.0](LICENSE), the same license as the project.
