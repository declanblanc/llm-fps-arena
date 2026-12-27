# LLM Arena

A Krunker-style browser FPS that rewrites itself. At the start of every round, one player writes a feature request.
A coding agent (Claude Code by default, or OpenAI Codex) implements it while everyone plays that round, and the change
goes live in the next round.

## Quick start

Requirements: Node.js 20+ and the [Claude Code](https://claude.com/claude-code) CLI, logged in (`claude` on your PATH).
To use OpenAI's Codex CLI instead, see [Using Codex](#using-codex-untested).

> [!WARNING]
> ## ⚠️ Read this before you host
>
> **Every round runs a coding agent (Claude Code or Codex) on *your* machine, with *your* account, on a prompt written by whoever you invited.**
>
> - Each round is a real agent session and **counts against your usage limits**.
> - Players type whatever they want into the prompt box, and that text goes straight to the AI.
> - The AI is sandboxed to `runtime/staging` (Claude Code: file tools only; Codex: OS-level sandbox with no network), but
>   it is still an LLM running on your hardware at a stranger's request.
> - The code it writes runs on your machine too. With Node 22.13 or newer, the game server can't read other files, write
>   any, start programs or see your environment variables. It can still reach the network.
>
> **Only host games for people you trust.** Full details in [A note on trust](#a-note-on-trust).

```bash
npm install
npm start            # http://localhost:3000
npm run mock         # same, but with a fake AI (no AI usage) and short timers, for testing
npm run reset        # archive the current game and start over from the seed game
npm run restore      # list archived games; add "-- <name>" to bring one back
npm test             # run the test suite (no AI usage)
```

Open the URL, enter a name, and click **Start round** in the lobby.

## How a round works

1. **Prompting** (60s): the connected player with the fewest requests so far is asked to describe a feature. They can pass, and it moves to the next player.
2. **Playing** (5 min): the headless agent edits a copy of the game in `runtime/staging`. Everyone sees a live ticker of what it's reading and editing. If the AI finishes sooner, players can vote to end the round and play the change right away: press F9 or click *End round now* in the AI panel. It takes a majority of the connected players; without one, the round runs its full 5 minutes. If the clock runs out first, the round goes into overtime until the AI is done.
3. **Checks**: every change must pass a syntax check, a link check of all browser modules, and a smoke test that boots the game server and runs two bots through a round. Claude can run the same checks while it works. If one still fails at the end, the AI gets the errors and up to two attempts to fix them.
4. **Intermission**: round scores and the AI result are shown. A passing change is committed to `runtime/live`, the game server restarts, and every player's game reloads.
5. **Safety net**: players' browsers report whether the new version boots cleanly. If it throws errors, or the server keeps crashing, the change is rolled back automatically.
6. **Vote-outs**: any shipped feature can be removed again. Open **Patch notes** (top right) and hit *Vote out* on a
   round's entry; when a majority of the players currently connected have voted for the same one, the supervisor
   reverts that commit out of `runtime/live`, keeping everything built after it. The reverted code runs the same
   deploy checks, and if the game can't run without it (or later features are built on top of it), the removal is
   refused and nothing changes. Otherwise the server restarts and everyone's game reloads without the feature.
7. **Retries**: if the AI never really got to run — the account hit a usage limit, or the CLI died — the request isn't lost. It goes to the front of a queue and runs again in a later round (3 tries max), before anyone is asked for a new one. While the account's actual usage is at 100%, the supervisor doesn't call the AI and banks each round's request instead, up to 5. Usage is re-read every minute, so an early reset is picked up right away. If usage can't be read (Codex, API-key billing), it goes by the reset time in the error ("resets 12:10am"). Changes that simply failed the deploy checks are not retried.

**AI usage** (top right) shows how much of the host's Claude plan is used up, for the current session and the week, and
when it resets. Once a bar is full, requests are queued until then. It's hidden with Codex or API-key billing.

## Starting over

Any player can click *Reset the whole game* in the lobby or under **Patch notes**. That starts a 5-minute countdown, shown
to everyone. If someone says no (the button or F10), it's off, and the next try has to wait 5 minutes. If nobody does, the
old game is archived and a new one starts from the seed game. Not answering counts as a yes.

- Someone who joins in the last minute gets a full minute to object.
- A round in progress is finished first, and its feature is part of the archived game. Until the reset actually starts,
  saying no still works.
- If everyone leaves, the reset is off.
- The new game has to pass the deploy checks before it replaces the old one. If anything goes wrong, the old game stays.

The host can do the same from a terminal: `npm run reset` archives the current game and clears it, so the next start begins from the seed game in `game/`.
Archives are full copies in `runtime/archives/<date>-round-<n>/`: the code with its git history, patch notes, leaderboard,
queued requests and logs. The new game starts without any of those.

`npm run restore` lists the archives and `npm run restore -- <name>` brings one back. It archives the current game first,
so nothing is lost either way. Stop the arena before a reset or a restore; both refuse to run while it's up.

Archives are on the same disk as the game, so copy them elsewhere if you want a real backup.

## Logs

The supervisor prints one line per event: players joining and leaving, rounds and scores, requests, deploys, votes, crashes
and wrong passwords (with the visitor's IP address). Under systemd that goes to the journal: `npm run logs` follows it if the
service is called `llm-arena`. With `npm run share` it's in `runtime/logs/supervisor.log`.

`runtime/logs/game.log` has the game server's own output. At 5 MB it moves to `game.old.log`, replacing the previous one.
`runtime/logs/round-N-ai.log` has what the AI did in each round.

## Patch history

`runtime/logs/rounds.jsonl` has one line per AI request: whether it worked, how long it took, tokens, cost, files read and
failed checks.

Every shipped feature is a git commit in `runtime/live` (`git -C runtime/live log`), and every vote-out is a revert
commit on top. Patch notes are in-game (top right).

## Controls

WASD move · Space jump (hold to bunny hop) · Shift/C crouch (slide while running) · 1/2/3 or mouse wheel to switch weapons
LMB shoot · RMB aim/scope · R reload · Tab scoreboard · T chat · F8 graphics quality · F9 vote to end the round (once the AI is done) · F10 say no to a reset · Esc free the mouse

## Maps

- **Sandbox Arena**: the original freight yard around a central tower.
- **Dust Town**: a Counter-Strike style desert town with two bomb sites, tunnels, mid doors, long and a catwalk. Jump
  pads lead to the roof.

Anyone can pick the map, in the lobby or with the **Map** button (top right). A pick made during a round applies once the
round is over. The choice is kept between rounds and restarts. Every change by the AI is tested on all maps.

To add a map, put a file in `game/shared/maps/` and list it in `game/shared/map.js`.

## Graphics

The seed game renders in HDR with physically based materials, light baked on the GPU when the page loads, ambient
occlusion, light shafts, ray-traced puddle reflections and bloom. Quality starts at High, drops by itself if
the frame rate stays under 50 and comes back when there's room; F8 cycles Low / Medium / High / Ultra. It needs WebGL 2 with hardware acceleration.

Textures, models and fonts live in `game/client/assets` (about 5 MB, cached by the browser between rounds). They are
free to use: see [CREDITS.md](game/client/assets/CREDITS.md).

Changes to `game/` only reach a running arena after `npm run reset`, which archives the current game and starts a new one without the
features players have added.

## Playing with friends

New to this? Follow the step-by-step [setup guide](SETUP.md) for Linux, Mac and Windows.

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
| `ARENA_PASSWORD` | none | Shared password players must enter before they can see or join the game |
| `PROMPT_SECONDS` | 60 | Time the chosen player has to write a request |
| `ROUND_SECONDS` | 300 | Round length. Players can vote to end it early once the AI's change is ready; if the AI is still working when time is up, overtime runs until it finishes |
| `INTERMISSION_SECONDS` | 12 | Results screen between rounds |
| `AI_PROVIDER` | `claude` | Which agent implements requests: `claude` (Claude Code) or `codex` (OpenAI Codex, [untested](#using-codex-untested)) |
| `AI_MODEL` | `opus` for Claude, CLI default for Codex | Model passed to the agent CLI (`claude --model` / `codex --model`), e.g. `sonnet` for faster rounds |
| `AI_EFFORT` | `medium` | How hard Claude thinks: `low`, `medium`, `high`, `xhigh` or `max`. Lower is faster and uses less of your plan. Ignored by Codex |
| `AI_TIMEOUT_SECONDS` | 900 | Hard limit per AI job, including fix attempts |
| `AI_FIX_ATTEMPTS` | 2 | Retries when the automated checks fail |
| `AI_MOCK` | off | `1` uses a fake AI that only changes the sky color |
| `CLAUDE_BIN` | `claude` | Path to the Claude Code CLI |
| `CODEX_BIN` | `codex` | Path to the Codex CLI |
| `RESET_SECONDS` | 300 | Countdown before a reset goes through, and the wait after someone says no |
| `BOOT_CHECK_SECONDS` | 20 | How long to wait for browsers to confirm a deploy works. Tripled if none has answered yet |
| `RUNTIME_DIR` | `runtime` | Where the running game, its history and logs are kept. Must be inside the project folder |

## Layout

```
supervisor/   stable process the AI never edits: round loop, proxy, AI jobs, checks, deploy/rollback, overlay UI
  index.js    wires these together and builds the state players see
  rounds.js   the round loop, requests and the AI job      votes.js     removing features, ending rounds early, resets
  releases.js everything that changes or restarts the live game, one operation at a time
  clients.js  overlay connections and player identity      store.js     what's saved in state.json
  http.js     pages, files and the proxy to the game       log.js       event lines and the size-capped game log
  providers/  one module per agent CLI (claude.js, codex.js): how to spawn it, sandbox it, and read its event stream
game/         the seed game (three.js client + Node server) and CLAUDE.md, the AI's guide to the codebase.
              Features go in client/features/ and server/features/, which are loaded automatically
              (copied to AGENTS.md in staging when Codex is the provider)
runtime/      created at startup: live/ (git repo that serves the game), staging/ (AI workspace), state.json, logs/,
              archives/ (old games)
```

The supervisor serves the page shell and overlay at `/`, loads the game in an iframe from `/play`, and serves the game's client files itself, compressed and cached. Everything else, including the game's WebSocket, is proxied to the game server child process.

## Using Codex (untested)

> [!NOTE]
> **Codex support has not been tested.** It was written against the documented `codex exec` interface without a
> Codex install to run it on. The flags, the JSONL event names, and `codex exec resume` are the parts most likely
> to need adjusting; if a round fails, `runtime/logs/round-N-ai.log` and the CLI's stderr in the failure message are
> where to look. Issues and PRs welcome.

Install the [Codex CLI](https://github.com/openai/codex), log in (`codex login`), and start with:

```bash
AI_PROVIDER=codex npm start
```

What changes compared to Claude Code:

- The supervisor runs `codex exec --json --sandbox workspace-write` per round, with network access off, and reads
  Codex's JSONL events for the live ticker. Fix-up attempts use `codex exec resume`; if that fails, the errors are
  sent to a fresh session instead (the edits are still on disk).
- Codex reads `AGENTS.md` rather than `CLAUDE.md`, so each round the staging copy gets an `AGENTS.md` copy of
  `game/CLAUDE.md` (excluded from git, so it never ends up in `runtime/live`). Keep editing `CLAUDE.md`.
- Codex has no system-prompt flag, so the rules are prepended to the first prompt of each session.
- **The sandbox is different.** Codex has no file tools; it works entirely through shell commands, and its shell can't
  be turned off. Containment comes from the OS sandbox (Landlock/seccomp on Linux, Seatbelt on macOS): writes are
  confined to `runtime/staging` and the network is blocked. Reads elsewhere on the machine are *not* blocked.
  On WSL2 make sure the kernel supports Landlock (5.13+); if the sandbox can't engage, Codex should refuse to run
  rather than run unconfined, but verify that on your setup before inviting anyone.
- `AI_MODEL` is passed as `codex --model`. The ticker shows token counts instead of dollar cost.

## A note on trust

Players' prompts go to a coding agent running on your machine, with your account. With Claude Code (the default), the
AI job runs in `runtime/staging` with only file tools and the deploy checks, none of your MCP servers or connectors, and
Claude Code blocks reads and writes outside that directory in this mode. With Codex, the agent has a shell, and it is the OS sandbox that keeps writes
inside `runtime/staging` and the network off (see above). Either way, only host games for people you trust, and
remember that every round is an agent session that counts against your usage.
