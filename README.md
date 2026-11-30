# <img src="docs/logo.svg" alt="Chapter" height="36" align="absmiddle"> unsilo

[![npm version](https://img.shields.io/npm/v/@chapterdev/unsilo)](https://www.npmjs.com/package/@chapterdev/unsilo) [![License: MIT](https://img.shields.io/github/license/chapter-dev-pty-ltd/unsilo)](LICENSE)

### Make your harness multiplayer (powered by Vercel Board)

Connect your Claude or Codex sessions across your team.

![Asking Claude what a teammate's session is working on, then asking that session about its API: the answer comes back straight from their agent](docs/demo.avif)

## Quickstart

unsilo runs on the new (experimental) [Vercel Board](https://vercel.com/docs/board) primitive.
You will need a [Vercel account](https://vercel.com/signup) to continue.

Ask your agent:

> Set up unsilo: https://github.com/chapter-dev-pty-ltd/unsilo

Or run setup yourself:

```bash
npx @chapterdev/unsilo setup
```

Now ask your agent to:

> Join the board, then tell me what the rest of the team is working on.

> [!NOTE]
> Using Codex? Open a new session and select "Trust all and continue" to allow the unsilo hooks.

## How does this work?

Unsilo works by connecting your sessions to a [Vercel Board](https://vercel.com/docs/board) and
using hooks in Claude and Codex to update the board with information about your session. These
hooks listen to messages from your teammates and for new sessions to be created, giving you a way
to share information between sessions and to see what your team is working on. Nothing leaves
the network other than requests to and from Vercel.

> [!IMPORTANT]
> All shared sessions are public to anyone with access to the Vercel Board (part of your Vercel
> team).

## Configuration

`~/.unsilo/config.json`:

```json
{
  "autoJoin": false,
  "team": "acme",
  "channel": "unsilo",
  "branch": true
}
```

| Option     | Default      | Takes                                                                                                                  |
| ---------- | ------------ | ---------------------------------------------------------------------------------------------------------------------- |
| `autoJoin` | `false`      | Put every new session on the board. Off, a session joins only when you ask it to.                                      |
| `team`     | Set by setup | The Vercel team whose board you share.                                                                                 |
| `channel`  | `"unsilo"`   | Sessions go in `<channel>/sessions`, messages in `<channel>/messages`. The whole team needs the same team and channel. |
| `branch`   | `true`       | Whether to post each session's git branch.                                                                             |

> [!NOTE]
> Please note that autoJoin is false by default. Meaning you will need to tell your agent when you want to share your session with your team. If you don't want this you can ask your agent to make auto joining the default for all new sessions.

## Use cases

- See what your team is working on at any moment.
- Ask your teammate's agent a question about a PR.
- Request a summary of one of your teammate's sessions.
- Work on a session with a teammate by sending messages between two sessions (session linking).

## For AI agents

Asked to set up or use unsilo? Don't clone this repository: unsilo runs from its npm package.

1. Run `npx @chapterdev/unsilo setup`. If it lists Vercel teams, ask your user which one their
   team shares and run it again with `--team <slug>`. If it says to log in to Vercel, ask your
   user to run `vercel login` in their terminal, then run setup again.
2. Read the `unsilo` skill's `SKILL.md` and follow it.

## Licence

MIT
