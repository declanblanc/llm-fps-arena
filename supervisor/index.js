import os from 'node:os';
import { authEnabled } from './auth.js';
import { Clients, send } from './clients.js';
import { config } from './config.js';
import { ensureLive } from './deploy.js';
import { GameProcess } from './gameProcess.js';
import { createServer } from './http.js';
import { log } from './log.js';
import { assertPortFree } from './ports.js';
import { Releases } from './releases.js';
import { Rounds } from './rounds.js';
import { sandboxed } from './sandbox.js';
import { Store } from './store.js';
import { UsageMonitor } from './usage.js';
import { Votes } from './votes.js';

const store = new Store();
const clients = new Clients();
const game = new GameProcess();
const usage = new UsageMonitor({
  isActive: () => clients.players().length > 0,
  onChange: () => pushState(),
  mockUsage: () => [
    usage.hit?.until > Date.now()
      ? { label: 'Session', percent: 100, resetsAt: usage.hit.until }
      : { label: 'Session', percent: (store.state.round * 20) % 100, resetsAt: Date.now() + 2 * 3600000 },
    { label: 'Week', percent: Math.min(100, store.state.round * 5), resetsAt: Date.now() + 4 * 86400000 },
  ],
});
const releases = new Releases({ store, clients, game });
const rounds = new Rounds({ store, clients, game, releases, usage });
const votes = new Votes({ store, clients, releases, rounds });

function publicState() {
  const { state } = store;
  const { job, prompter } = rounds;
  const { reset } = votes;
  return {
    type: 'state',
    serverTime: Date.now(),
    phase: rounds.phase,
    round: state.round,
    deployId: releases.deployId,
    phaseEndsAt: rounds.endsAt,
    overtime: rounds.overtime,
    prompter: prompter && { clientId: prompter.clientId, name: prompter.name },
    players: clients.players().map((p) => ({ clientId: p.clientId, name: p.name })),
    request: rounds.request,
    job: job && { status: job.status, startedAt: job.startedAt, files: [...job.filesTouched] },
    lastRound: rounds.last,
    queue: state.queue.map((q) => ({ requester: q.requester, prompt: q.prompt, round: q.round })),
    aiPausedUntil: usage.blockedUntil || null,
    aiUsage: usage.limits,
    changelog: state.changelog.slice(-40),
    votes: [...votes.removal].map(([sha, voters]) => ({ sha, voters: [...voters] })),
    votesNeeded: clients.majority(),
    skipVote: rounds.canEndEarly() ? { voters: votes.present(votes.skip) } : null,
    removing: releases.removing,
    reset: { vote: reset && { by: reset.by, endsAt: reset.endsAt, due: reset.due }, running: releases.resetting, cooldownUntil: votes.resetCooldownUntil },
    maps: game.maps,
    map: game.map,
    nextMap: releases.pendingMap(),
    leaderboard: store.topPlayers(),
    settings: { promptSeconds: config.promptSeconds, roundSeconds: config.roundSeconds, mock: config.aiMock },
  };
}

let pushQueued = false;
function pushState() {
  if (pushQueued) return;
  pushQueued = true;
  queueMicrotask(() => {
    pushQueued = false;
    clients.broadcast(publicState());
  });
}
for (const source of [releases, rounds, votes]) source.on('change', pushState);

const actions = {
  setName(client, msg) {
    clients.rename(client, msg.name);
    pushState();
  },
  start() {
    if (rounds.phase !== 'lobby' || releases.resetting) return;
    usage.refresh();
    rounds.start();
  },
  submitPrompt: (client, msg) => rounds.isPrompter(client) && rounds.submit(msg.text),
  pass: (client) => rounds.isPrompter(client) && rounds.pass(),
  voteRemove: (client, msg) => votes.toggleRemoval(client, String(msg.sha || '')),
  voteSkip: (client) => votes.toggleSkip(client),
  startReset: (client) => votes.startReset(client),
  objectToReset: (client) => votes.objectToReset(client),
  selectMap: (client, msg) => releases.pickMap(client, String(msg.id || '')),
  boot: (client, msg) => releases.reportBoot(client, msg),
};

clients.on('message', (client, msg) => {
  if (Object.hasOwn(actions, msg.type)) actions[msg.type](client, msg);
});
clients.on('join', (client) => {
  send(client, publicState());
  if (rounds.job) send(client, { type: 'aiLogBacklog', entries: rounds.job.log.slice(-60) });
  pushState();
  usage.poll();
});
clients.on('disconnect', pushState);

async function main() {
  await assertPortFree(config.port, '0.0.0.0');
  await assertPortFree(config.gamePort, '127.0.0.1');
  const { created, seed } = await ensureLive();
  store.load();
  if (created) {
    store.state.seed = seed;
    store.save();
  }
  await releases.boot();
  usage.start();
  clients.start();
  createServer({ onSocket: (ws) => clients.attach(ws) }).listen(config.port, '0.0.0.0', () => {
    const lan = Object.values(os.networkInterfaces()).flat().filter((i) => i && i.family === 'IPv4' && !i.internal).map((i) => i.address);
    console.log(`\n  LLM Arena running${config.aiMock ? ' (MOCK AI)' : ''}`);
    console.log(`  Local:   http://localhost:${config.port}`);
    for (const ip of lan) console.log(`  Network: http://${ip}:${config.port}`);
    console.log(`  Password: ${authEnabled ? 'required' : 'none (set ARENA_PASSWORD to require one)'}`);
    if (!sandboxed) console.log('  WARNING: AI-written server code can read and write your files. Update Node to 22.13 or newer to sandbox it.');
    console.log(`  Round ${store.state.round} so far · prompt ${config.promptSeconds}s · round ${config.roundSeconds}s\n`);
  });
}

async function shutdown(signal) {
  log('arena', `stopping (${signal}), ${clients.players().length} online`);
  rounds.job?.cancel('Supervisor shutting down');
  await game.close();
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
process.on('unhandledRejection', (err) => console.error('[supervisor] unhandled rejection:', err));

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
