# LLM Arena

A Krunker-style browser FPS that rewrites itself. At the start of every round, one player writes a feature request.
Claude Code implements it while everyone plays that round, and the change goes live in the next round.

## Quick start

Requirements: Node.js 20+ and the [Claude Code](https://claude.com/claude-code) CLI, logged in (`claude` on your PATH).

> [!WARNING]
> ## ⚠️ Read this before you host
>
> **Every round runs Claude Code on *your* machine, with *your* Claude account, on a prompt written by whoever you invited.**
>
> - Each round is a real Claude Code session and **counts against your usage limits**.
> - Players type whatever they want into the prompt box, and that text goes straight to the AI.
> - The AI is sandboxed to `runtime/staging` with shell, web, and notebook tools disabled — but it is still an
>   LLM running on your hardware at a stranger's request.
>
> **Only host games for people you trust.** Full details in [A note on trust](#a-note-on-trust).

```bash
npm install
npm start            # http://localhost:3000
npm run mock         # same, but with a fake AI (no Claude usage) and short timers, for testing
npm run reset        # throw away all AI changes and start over from the seed game
```

Open the URL, enter a name, and click **Start round** in the lobby.

## How a round works

1. **Prompting** (60s): the connected player with the fewest requests so far is asked to describe a feature. They can pass, and it moves to the next player.
2. **Playing** (up to 4 min): headless Claude Code edits a copy of the game in `runtime/staging`. Everyone sees a live ticker of what it's reading and editing. The round ends the moment the AI finishes, so a quick feature means a short round; if the clock runs out first, the round goes into overtime until the AI is done. Rounds where nobody made a request run the full 4 minutes.
3. **Checks**: every change must pass a syntax check, a link check of all browser modules, and a smoke test that boots the game server and runs two bots through a round. If a check fails, Claude gets the errors and up to two attempts to fix them.
4. **Intermission**: round scores and the AI result are shown. A passing change is committed to `runtime/live`, the game server restarts, and every player's game reloads.
5. **Safety net**: players' browsers report whether the new version boots cleanly. If it throws errors, or the server keeps crashing, the change is rolled back automatically.
6. **Vote-outs**: any shipped feature can be removed again. Open **Patch notes** (top right) and hit *Vote out* on a
   round's entry; when a majority of the players currently connected have voted for the same one, the supervisor
   reverts that commit out of `runtime/live`, keeping everything built after it. The reverted code runs the same
   deploy checks, and if the game can't run without it (or later features are built on top of it), the removal is
   refused and nothing changes. Otherwise the server restarts and everyone's game reloads without the feature.
7. **Retries**: if the AI never really got to run — the Claude account hit a usage limit, or the CLI died — the request isn't lost. It goes to the front of a queue and runs again in a later round (3 tries max), before anyone is asked for a new one. When the error names a reset time ("resets 12:10am"), the supervisor stops calling Claude until then and banks each round's request instead, up to 5. Changes that simply failed the deploy checks are not retried.

Every shipped feature is a git commit in `runtime/live` (`git -C runtime/live log`), and every vote-out is a revert
commit on top. Patch notes are in-game (top right).

## Controls

WASD move · Space jump (hold to bunny hop) · Shift/C crouch (slide while running) · 1/2/3 or mouse wheel to switch weapons
LMB shoot · RMB aim/scope · R reload · Tab scoreboard · T chat · Esc free the mouse

## Playing with friends

```bash
npm run share        # starts the game in the background + a public Cloudflare tunnel, prints the link
npm run stop         # stops both
```

`share` installs `cloudflared` into `~/.local/bin` if needed. The link is a random `https://….trycloudflare.com`
address that changes every time the tunnel restarts. The link is saved in `runtime/public-url.txt`, and logs are in
`runtime/logs/`. The game keeps running after you close the terminal, as long as the machine (and WSL) stays up.

## Configuration

Environment variables:

| Variable | Default | Meaning |
| --- | --- | --- |
| `PORT` | 3000 | Public port |
| `PROMPT_SECONDS` | 60 | Time the chosen player has to write a request |
| `ROUND_SECONDS` | 240 | Round length cap. The round ends early as soon as the AI finishes; overtime continues past the cap until it does |
| `INTERMISSION_SECONDS` | 12 | Results screen between rounds |
| `AI_MODEL` | CLI default | Model passed to `claude --model` (e.g. `sonnet` for faster rounds) |
| `AI_TIMEOUT_SECONDS` | 900 | Hard limit per AI job, including fix attempts |
| `AI_FIX_ATTEMPTS` | 2 | Retries when the automated checks fail |
| `AI_MOCK` | off | `1` uses a fake AI that only changes the sky color |
| `BOOT_CHECK_SECONDS` | 20 | How long to wait for browsers to confirm a deploy works |

## Layout

```
supervisor/   stable process the AI never edits: round loop, proxy, AI jobs, checks, deploy/rollback, overlay UI
game/         the seed game (three.js client + Node server) and CLAUDE.md, the AI's guide to the codebase
runtime/      created at startup: live/ (git repo that serves the game), staging/ (AI workspace), state.json, logs/
```

The supervisor serves the page shell and overlay at `/`, loads the game in an iframe from `/play`, and proxies all game traffic to the game server child process.

## A note on trust

Players' prompts go to Claude Code running on your machine, with your Claude account. The AI job runs in `runtime/staging` with shell, web, and notebook tools disabled. Claude Code blocks reads and writes outside that directory in this mode. Even so, only host games for people you trust, and remember that every round is a Claude Code session that counts against your usage.
