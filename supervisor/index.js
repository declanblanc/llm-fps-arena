// Supervisor: the stable, non-AI-editable process. Owns the public port, the round loop
// (lobby -> prompting -> playing -> intermission), AI jobs, deploys, and rollbacks.
// Proxies all game traffic to the game server child process.

import crypto from 'node:crypto';
import http from 'node:http';
import os from 'node:os';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import httpProxy from 'http-proxy';
import { WebSocketServer } from 'ws';
import { serveStatic } from './static.js';
import { config } from './config.js';
import { authEnabled, handleLogin, isAuthed } from './auth.js';
import { ensureLive, liveHead, promote, rollbackTo, revertCommit, liveHas, git, seedGame } from './deploy.js';
import { validate } from './checks.js';
import { sandboxed } from './sandbox.js';
import { archiveGame, deleteArchive, clearGameLogs, swapIn, swapBack, dropPrevious } from './archive.js';
import { GameProcess } from './gameProcess.js';
import { AiJob, classifyFailure } from './ai.js';
import { UsageMonitor } from './usage.js';
import { assertPortFree } from './ports.js';

const { paths } = config;
const MAX_QUEUE = 5; // banked requests waiting for the AI
const MAX_ATTEMPTS = 3; // runs of the same request before giving up on it
const JOIN_MS = 60000; // someone who joins during a reset countdown gets at least this long to object
const EMPTY_MS = 15000; // how long the lobby can be empty before a reset is called off; page reloads look like that too
const DEPARTURE_GRACE_MS = 4000;
const HEARTBEAT_MS = 30000;
const BOOT_CHECK_EXTENSIONS = 2;
const MAX_MESSAGE_BYTES = 64 * 1024;
const THREE_MAX_AGE = 24 * 60 * 60;
const WS_COMPRESSION = { threshold: 1024, zlibDeflateOptions: { level: 1, memLevel: 7 }, serverMaxWindowBits: 13 };

// ---------- persistent state ----------

const byName = (entries = {}) => Object.assign(Object.create(null), entries);
// seed: the version of game/ this game started from, see seedGame()
const freshState = (seed = null) => ({ round: 0, changelog: [], promptCounts: byName(), leaderboard: byName(), queue: [], map: '', seed });

function loadState() {
  try {
    const saved = JSON.parse(fs.readFileSync(paths.state, 'utf8'));
    return { ...freshState(), ...saved, promptCounts: byName(saved.promptCounts), leaderboard: byName(saved.leaderboard) };
  } catch {
    return freshState();
  }
}
let state;
let saveQueued = false;
function saveState() {
  if (saveQueued) return;
  saveQueued = true;
  setTimeout(async () => {
    saveQueued = false;
    const tmp = `${paths.state}.tmp`;
    try {
      await fsp.writeFile(tmp, JSON.stringify(state, null, 2));
      await fsp.rename(tmp, paths.state);
    } catch (err) {
      console.error('[state] could not save:', err.message);
    }
  }, 200);
}

// ---------- runtime state ----------

const clients = new Map(); // ws -> { ws, clientId, name, joinedAt }
let phase = 'lobby';
let phaseEndsAt = null;
let overtime = false;
let prompter = null;
let passed = new Set();
let timers = [];
let job = null;
let currentRequest = null;
let lastRound = null;
let deployCheck = null;
let deployCounter = Date.now();
let deployPromise = null;
let lastDeploy = null;
let crashTimes = [];
let resultsWaiter = null;
const votes = new Map(); // sha of a shipped change -> Set of clientIds voting to remove it
const skipVotes = new Set(); // clientIds voting to end this round early, once the AI's change is ready
let removing = null; // { sha, round } while a vote-out is being applied
let mapSwitch = null; // promise while the game restarts on another map
let resetVote = null; // { by, endsAt, due, seen, timer } while a reset is counting down or waiting for the round to end
let resetCooldownUntil = 0;
let resetting = false; // while the game is being replaced

const game = new GameProcess();
const usage = new UsageMonitor({
  isActive: () => connectedPlayers().length > 0,
  onChange: () => pushState(),
  // Full after a MOCK_LIMIT request, until the reset time it named
  mockUsage: () => [
    usage.hit?.until > Date.now()
      ? { label: 'Session', percent: 100, resetsAt: usage.hit.until }
      : { label: 'Session', percent: (state.round * 20) % 100, resetsAt: Date.now() + 2 * 3600000 },
    { label: 'Week', percent: Math.min(100, state.round * 5), resetsAt: Date.now() + 4 * 86400000 },
  ],
});

const idSalt = crypto.randomBytes(16);
const publicId = (secret) => crypto.createHash('sha256').update(idSalt).update(String(secret || crypto.randomUUID())).digest('hex').slice(0, 24);
const cleanName = (n) => String(n || '').replace(/[^\w \-.!?]/g, '').trim().slice(0, 20) || 'Player';
const later = (ms, fn) => timers.push(setTimeout(fn, ms));
const clearTimers = () => {
  timers.forEach(clearTimeout);
  timers = [];
};

function connectedPlayers() {
  const seen = new Map();
  for (const c of clients.values()) {
    if (c.clientId && !seen.has(c.clientId)) seen.set(c.clientId, c);
  }
  return [...seen.values()].sort((a, b) => a.joinedAt - b.joinedAt);
}

function send(ws, msg) {
  if (ws.readyState === 1) ws.send(JSON.stringify(msg));
}

function broadcast(msg) {
  const data = JSON.stringify(msg);
  for (const c of clients.values()) if (c.clientId && c.ws.readyState === 1) c.ws.send(data);
}

function toast(text, kind = 'info') {
  console.log(`[toast] ${text}`);
  broadcast({ type: 'toast', text, kind });
}

// ---------- request queue ----------
// A request that never reached the AI (usage limit, dead CLI) is banked here instead of being lost,
// and runs in a later round in place of asking someone for a new one.

const pausedUntil = () => usage.blockedUntil;
const clockLabel = (at) => new Date(at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

function queueRequest({ prompt, requester, round, attempts = 0 }, front = false) {
  if (state.queue.length >= MAX_QUEUE) return false;
  const entry = { prompt, requester, round, attempts };
  if (front) state.queue.unshift(entry);
  else state.queue.push(entry);
  saveState();
  return true;
}

function takeQueued() {
  if (pausedUntil() || !state.queue.length) return null;
  const entry = state.queue.shift();
  saveState();
  return entry;
}

// ---------- map selection ----------
// state.map is the map players picked, game.map the one running. Anyone can pick; a pick made during a round waits
// until it's over, because switching restarts the game server.

const mapName = (id) => game.maps.find((m) => m.id === id)?.name ?? id;
const mapPending = () => game.maps.some((m) => m.id === state.map) && game.map !== state.map;

function selectMap(client, id) {
  if (resetting || !client.clientId || !game.maps.some((m) => m.id === id) || id === (mapPending() ? state.map : game.map)) return;
  state.map = id;
  saveState();
  if (!mapPending()) toast(`${client.name} kept the map: ${mapName(id)}.`);
  else toast(`${client.name} picked the map ${mapName(id)}${phase === 'playing' ? ' for the next round' : ''}.`);
  pushState();
  applyMap();
}

function applyMap() {
  mapSwitch ||= switchMap()
    .catch((err) => console.error('[map] switch failed:', err.message))
    .finally(() => {
      mapSwitch = null;
      pushState();
    });
  return mapSwitch;
}

async function switchMap() {
  while (mapPending()) {
    // Let a deploy settle first, so its boot check isn't cut short.
    if (deployPromise) await deployPromise.catch(() => {});
    if (deployCheck) await deployCheck.promise;
    // endRound() and removeFeature() call applyMap() again when they're done.
    if (phase === 'playing' || resultsWaiter || removing || resetting || !mapPending()) return;
    const from = game.map;
    const to = state.map;
    game.wantedMap = to;
    try {
      await game.restart();
    } catch (err) {
      console.error(`[map] game failed to start on ${to}:`, err.message);
      game.wantedMap = state.map = from;
      saveState();
      await game.restart();
      toast(`The game doesn't start on ${mapName(to)}, so the map stays the same.`, 'error');
    }
    game.send({ type: 'phase', phase, round: state.round });
    broadcast({ type: 'reloadGame', deployId: ++deployCounter, reason: 'map' });
  }
}

// ---------- vote to remove a feature ----------
// Any shipped change can be voted out by the players. When a majority of the people currently
// connected have voted for it, the commit is reverted out of live (later features are kept),
// re-checked, and the game restarts without it.

function votesNeeded() {
  const n = connectedPlayers().length;
  return n <= 1 ? 1 : Math.floor(n / 2) + 1;
}

const votable = (c) => c.ok && c.sha && !c.rolledBack && !c.reverted;

function tally(sha) {
  const here = new Set(connectedPlayers().map((p) => p.clientId));
  return [...(votes.get(sha) || [])].filter((id) => here.has(id)).length;
}

// Drops votes for changes that are gone, and votes from people who left.
function pruneVotes() {
  const here = new Set(connectedPlayers().map((p) => p.clientId));
  for (const [sha, voters] of votes) {
    for (const id of voters) if (!here.has(id)) voters.delete(id);
    const entry = state.changelog.find((c) => c.sha === sha);
    if (!voters.size || !entry || !votable(entry)) votes.delete(sha);
  }
}

function toggleVote(client, sha) {
  if (!client.clientId || removing || resetting) return;
  const entry = state.changelog.find((c) => c.sha === sha && votable(c));
  if (!entry) return;
  const voters = votes.get(sha) || new Set();
  votes.set(sha, voters);
  const removed = voters.delete(client.clientId);
  if (!removed) voters.add(client.clientId);
  pruneVotes();
  const count = tally(sha);
  const needed = votesNeeded();
  if (!removed) {
    toast(count >= needed
      ? `${client.name} cast the deciding vote to remove round ${entry.round}'s feature.`
      : `${client.name} voted to remove round ${entry.round}'s feature (${count}/${needed}) — vote in Patch notes.`);
  }
  pushState();
  if (count >= needed) removeFeature(entry);
}

// A player leaving can be what pushes a vote over the line, so re-check after every change in who's here.
function checkVotes() {
  if (removing || resetting) return;
  pruneVotes();
  const needed = votesNeeded();
  for (const [sha] of votes) {
    if (tally(sha) >= needed) {
      const entry = state.changelog.find((c) => c.sha === sha && votable(c));
      if (entry) return removeFeature(entry);
    }
  }
}

// ---------- vote to end the round early ----------
// Once the AI's change is ready to ship, a majority of the connected players can end the round to play it right away.

const canSkip = () => phase === 'playing' && !!job?.result?.ok;

function skipTally() {
  return connectedPlayers().filter((p) => skipVotes.has(p.clientId)).length;
}

function toggleSkipVote(client) {
  if (!client.clientId || !canSkip()) return;
  if (!skipVotes.delete(client.clientId)) {
    skipVotes.add(client.clientId);
    const count = skipTally();
    const needed = votesNeeded();
    toast(count >= needed
      ? `${client.name} cast the deciding vote to end the round. Here comes the new version!`
      : `${client.name} voted to end the round and play the new version (${count}/${needed}). Press F9 to vote.`);
  }
  pushState();
  checkSkipVote();
}

// Also called when someone leaves, which can push the vote over the line. Waits for a vote-out in progress, because
// ending the round deploys to the same git repo.
function checkSkipVote() {
  if (canSkip() && !removing && skipVotes.size && skipTally() >= votesNeeded()) endRound();
}

async function removeFeature(entry) {
  if (removing) return;
  removing = { sha: entry.sha, round: entry.round };
  const voters = tally(entry.sha);
  pushState();
  try {
    // Never fight a deploy for the git repo: let the round's change land (and settle) first.
    if (deployPromise) await deployPromise.catch(() => {});
    if (deployCheck) await deployCheck.promise;
    if (mapSwitch) await mapSwitch;
    // It may have gone away on its own while we waited (an automatic rollback, say).
    if (!(await liveHas(entry.sha))) {
      votes.delete(entry.sha);
      if (!entry.rolledBack) entry.reverted = true;
      saveState();
      return;
    }
    toast(`Vote passed — removing round ${entry.round}'s feature: “${entry.prompt}”`);

    let before;
    try {
      before = await revertCommit(entry.sha, `Revert round ${entry.round} (${entry.requester}) — voted out by players`);
    } catch (err) {
      entry.revertFailed = err.message;
      votes.delete(entry.sha);
      saveState();
      return toast(`Round ${entry.round}'s feature can't be removed: ${err.message}.`, 'error');
    }

    const { ok, errors } = await validate(paths.live);
    if (!ok) {
      console.error(`[vote] revert of ${entry.sha} failed checks:\n${errors.join('\n')}`);
      await rollbackTo(before);
      entry.revertFailed = 'removing it broke the game';
      votes.delete(entry.sha);
      saveState();
      return toast(`Round ${entry.round}'s feature can't be removed: the game doesn't run without it.`, 'error');
    }

    try {
      await game.restart();
    } catch (err) {
      console.error('[vote] restart after revert failed:', err.message);
      await rollbackTo(before);
      await game.restart().catch((e) => console.error('[vote] restart after undo failed', e));
      entry.revertFailed = 'the game server would not start without it';
      votes.delete(entry.sha);
      saveState();
      broadcast({ type: 'reloadGame', deployId: ++deployCounter, reason: 'restore' });
      return toast(`Round ${entry.round}'s feature can't be removed: the game server won't start without it.`, 'error');
    }
    game.send({ type: 'phase', phase, round: state.round });

    entry.reverted = true;
    entry.revertedAt = Date.now();
    entry.revertVotes = voters;
    delete entry.revertFailed;
    votes.delete(entry.sha);
    // The rollback safety net points at a sha from before this revert; don't let a later crash undo the vote.
    lastDeploy = null;
    crashTimes = [];
    saveState();
    toast(`Round ${entry.round}'s feature was voted out (${voters} vote${voters === 1 ? '' : 's'}): “${entry.prompt}”`, 'good');
    broadcast({ type: 'reloadGame', deployId: ++deployCounter, reason: 'revert' });
  } finally {
    removing = null;
    pushState();
    applyMap();
    checkSkipVote();
  }
}

// ---------- reset the whole game ----------
// Anyone can start a countdown to a brand-new game. Nobody has to agree: it goes through unless someone says no.
// A round in progress is finished first. The old game is archived, see archive.js.

function startReset(client) {
  if (!client.clientId || resetVote || resetting || Date.now() < resetCooldownUntil) return;
  resetVote = { by: client.name, endsAt: 0, due: false, seen: new Set(connectedPlayers().map((p) => p.clientId)), timer: null };
  scheduleReset(config.resetSeconds * 1000);
  toast(`${client.name} wants to reset the whole game. It happens when the countdown ends, unless someone says no (F10).`, 'error');
  pushState();
}

function scheduleReset(ms) {
  clearTimeout(resetVote.timer);
  resetVote.endsAt = Date.now() + ms;
  resetVote.timer = setTimeout(resetIsDue, ms);
}

function stopReset() {
  clearTimeout(resetVote?.timer);
  resetVote = null;
}

function objectToReset(client) {
  if (!client.clientId || !resetVote) return;
  stopReset();
  resetCooldownUntil = Date.now() + config.resetSeconds * 1000;
  toast(`${client.name} said no, so the game won't be reset.`, 'good');
  pushState();
}

// Newcomers count too, so they get time to object. Once each, or rejoining could hold a reset off forever.
function joinReset(client) {
  if (!resetVote || resetVote.seen.has(client.clientId)) return;
  resetVote.seen.add(client.clientId);
  if (!resetVote.due && resetVote.endsAt - Date.now() < JOIN_MS) scheduleReset(JOIN_MS);
}

// An empty lobby can't agree to anything.
function checkResetEmpty() {
  const vote = resetVote;
  if (!vote || connectedPlayers().length) return;
  setTimeout(() => {
    if (resetVote !== vote || connectedPlayers().length) return;
    console.log('[reset] called off: everyone left');
    stopReset();
  }, EMPTY_MS);
}

function resetIsDue() {
  if (!connectedPlayers().length) return stopReset();
  resetVote.due = true;
  // afterIntermission() takes over once the round is done
  if (phase === 'lobby' || phase === 'prompting') return resetGame();
  toast('No one objected. The game will be reset after this round.');
  pushState();
}

async function resetGame() {
  resetting = true;
  stopReset();
  goLobby();
  toast('Resetting the game…');
  let archive = null;
  let stopped = false;
  let swapped = false;
  try {
    // These all touch the live code or restart the game.
    while (deployPromise || deployCheck || removing || mapSwitch) await new Promise((r) => setTimeout(r, 200));
    // Nothing is replaced until the new game is known to work and the old one is safely stored.
    const seed = await seedGame(paths.next);
    const { ok, errors } = await validate(paths.next);
    if (!ok) throw new Error(`the seed game fails its checks:\n${errors.join('\n')}`);
    archive = await archiveGame(state);
    stopped = true;
    await game.stop();
    await swapIn();
    swapped = true;
    game.wantedMap = '';
    await game.start();
    state = freshState(seed);
  } catch (err) {
    console.error('[reset] failed:', err.message);
    await undoReset({ archive, stopped, swapped }).catch((e) => console.error('[reset] undo failed', e));
    resetting = false;
    toast("The reset didn't work, so the game stays as it was.", 'error');
    pushState();
    applyMap();
    return;
  }
  saveState();
  lastRound = null;
  lastDeploy = null;
  crashTimes = [];
  votes.clear();
  resetting = false;
  goLobby(); // tells the new game server the phase
  toast('Brand-new game! The old one is archived.', 'good');
  broadcast({ type: 'reloadGame', deployId: ++deployCounter, reason: 'reset' });
  await dropPrevious()
    .then(clearGameLogs)
    .then(() => game.openLog())
    .catch((err) => console.error('[reset] cleanup failed:', err.message));
}

async function undoReset({ archive, stopped, swapped }) {
  if (swapped) {
    await game.stop();
    await swapBack();
  }
  if (archive) await deleteArchive(archive);
  game.wantedMap = state.map;
  if (!stopped && game.ready) return;
  await game.restart();
  game.send({ type: 'phase', phase, round: state.round });
  broadcast({ type: 'reloadGame', deployId: ++deployCounter, reason: 'restart' });
}

function publicState() {
  const board = Object.entries(state.leaderboard)
    .map(([name, s]) => ({ name, ...s }))
    .sort((a, b) => b.kills - a.kills)
    .slice(0, 10);
  return {
    type: 'state',
    serverTime: Date.now(),
    phase,
    round: state.round,
    deployId: deployCounter,
    phaseEndsAt,
    overtime,
    prompter: prompter && { clientId: prompter.clientId, name: prompter.name },
    players: connectedPlayers().map((p) => ({ clientId: p.clientId, name: p.name })),
    request: currentRequest,
    job: job && { status: job.status, startedAt: job.startedAt, files: [...job.filesTouched] },
    lastRound,
    queue: state.queue.map((q) => ({ requester: q.requester, prompt: q.prompt, round: q.round })),
    aiPausedUntil: pausedUntil() || null,
    aiUsage: usage.limits,
    changelog: state.changelog.slice(-40),
    votes: [...votes].map(([sha, voters]) => ({ sha, voters: [...voters] })),
    votesNeeded: votesNeeded(),
    skipVote: canSkip() ? { voters: connectedPlayers().map((p) => p.clientId).filter((id) => skipVotes.has(id)) } : null,
    removing,
    reset: { vote: resetVote && { by: resetVote.by, endsAt: resetVote.endsAt, due: resetVote.due }, running: resetting, cooldownUntil: resetCooldownUntil },
    maps: game.maps,
    map: game.map,
    nextMap: mapPending() ? state.map : null,
    leaderboard: board,
    settings: { promptSeconds: config.promptSeconds, roundSeconds: config.roundSeconds, mock: config.aiMock },
  };
}

let pushQueued = false;
function pushState() {
  if (pushQueued) return;
  pushQueued = true;
  queueMicrotask(() => {
    pushQueued = false;
    broadcast(publicState());
  });
}

function setPhase(next, endsAt = null) {
  phase = next;
  phaseEndsAt = endsAt;
  game.send({ type: 'phase', phase, round: state.round });
  console.log(`[round] phase=${phase} round=${state.round}`);
  pushState();
}

// ---------- round loop ----------

function goLobby() {
  clearTimers();
  prompter = null;
  setPhase('lobby');
}

function startPrompting() {
  clearTimers();
  passed = new Set();
  pickPrompter();
}

function pickPrompter() {
  clearTimers();
  const everyone = connectedPlayers();
  if (!everyone.length) return goLobby();
  const queued = takeQueued();
  if (queued) return startRound(null, queued);
  const candidates = everyone.filter((p) => !passed.has(p.clientId));
  if (!candidates.length) return startRound(null);
  const count = (p) => state.promptCounts[p.name] || 0;
  const min = Math.min(...candidates.map(count));
  const pool = candidates.filter((p) => count(p) === min);
  prompter = pool[Math.floor(Math.random() * pool.length)];
  setPhase('prompting', Date.now() + config.promptSeconds * 1000);
  later(config.promptSeconds * 1000, () => {
    if (phase !== 'prompting' || !prompter) return;
    toast(`${prompter.name} ran out of time to write a request.`);
    passPrompter();
  });
}

function passPrompter() {
  if (phase !== 'prompting' || !prompter) return;
  passed.add(prompter.clientId);
  prompter = null;
  pickPrompter();
}

function startRound(promptText, queued = null) {
  clearTimers();
  state.round++;
  const requester = queued?.requester ?? prompter?.name ?? null;
  prompter = null;
  overtime = false;
  skipVotes.clear();
  job = null;
  currentRequest = null;

  let request = null;
  if (queued) {
    request = { prompt: queued.prompt, requester, round: state.round, attempts: queued.attempts, retryOf: queued.round };
  } else if (promptText) {
    state.promptCounts[requester] = (state.promptCounts[requester] || 0) + 1;
    request = { prompt: promptText, requester, round: state.round, attempts: 0 };
  }

  // No point spending a round on a call we know will bounce: bank it until the AI is back.
  const paused = pausedUntil();
  if (request && paused) {
    const banked = queueRequest(request, !!queued);
    toast(banked
      ? `The AI is out of usage until ${clockLabel(paused)}. ${requester}'s request is queued (${state.queue.length} waiting).`
      : `The AI is out of usage until ${clockLabel(paused)} and the queue is full, so ${requester}'s request was dropped.`, 'error');
    request = null;
  }

  if (request) {
    currentRequest = request;
    const j = new AiJob(currentRequest);
    job = j;
    j.on('log', (entry) => broadcast({ type: 'aiLog', entry }));
    j.on('status', () => pushState());
    j.on('done', (result) => {
      const { retryAfter } = result.ok ? {} : classifyFailure(result.error);
      if (retryAfter) usage.hitLimit(retryAfter);
      else usage.refresh();
      console.log(`[ai] round ${j.round} done ok=${result.ok} ${result.ok ? result.summary : result.error.split('\n')[0]}`);
      // Overtime is only waiting on the AI, so it ends here. Otherwise the round plays on unless players vote to end it.
      if (phase === 'playing' && job === j && overtime) return endRound();
      if (job === j && canSkip()) toast('The AI is done! Press F9 to vote to end the round and play the new version now.', 'good');
      pushState();
    });
    const waitFor = deployCheck?.promise ?? Promise.resolve();
    waitFor.then(() => j.run());
    toast(queued
      ? `Retrying ${requester}'s request from round ${queued.round}: "${request.prompt}"`
      : `${requester} asked the AI: "${promptText}"`);
  } else if (!paused) {
    toast('No feature request this round. Just play!');
  }

  saveState();
  setPhase('playing', Date.now() + config.roundSeconds * 1000);
  later(config.roundSeconds * 1000, () => {
    if (job && !job.result) {
      overtime = true;
      phaseEndsAt = null;
      toast('Time! Overtime until the AI finishes its feature.');
      pushState();
    } else {
      endRound();
    }
  });
}

async function endRound() {
  if (phase !== 'playing') return;
  clearTimers();
  overtime = false;
  if (pausedUntil()) usage.refresh(); // so the next round knows if the AI is back
  const j = job;
  const request = currentRequest;
  const result = j?.result ?? null;
  lastRound = {
    round: state.round,
    scores: null,
    request,
    ai: result ? { ok: result.ok, summary: result.summary, error: result.error } : null,
    deploy: result?.ok ? 'deploying' : null,
  };

  const results = new Promise((resolve) => {
    resultsWaiter = resolve;
    setTimeout(resolve, 1500);
  });
  setPhase('intermission', Date.now() + config.intermissionSeconds * 1000);
  later(config.intermissionSeconds * 1000, afterIntermission);
  await results;
  resultsWaiter = null;

  job = null;
  currentRequest = null;
  if (result?.ok) {
    if (mapPending()) game.wantedMap = state.map; // the deploy restarts the game anyway
    deployPromise = deploy(request, result).finally(() => {
      deployPromise = null;
    });
  } else if (request) {
    const error = result?.error ?? 'No result';
    const { retryable } = classifyFailure(error);
    const attempts = (request.attempts ?? 0) + 1;
    const retrying = retryable && attempts < MAX_ATTEMPTS && queueRequest({ ...request, attempts }, true);
    addChangelog({ ...request, ok: false, error, retrying });
    if (retrying) {
      lastRound.retrying = true;
      toast(pausedUntil()
        ? `${request.requester}'s request is queued for a retry when the AI is back at ${clockLabel(pausedUntil())}.`
        : `${request.requester}'s request will be retried next round.`);
    }
  }
  pushState();
  applyMap();
}

async function afterIntermission() {
  if (deployPromise) await deployPromise;
  if (phase !== 'intermission') return;
  if (resetVote?.due) {
    if (connectedPlayers().length) return resetGame();
    stopReset();
  }
  if (connectedPlayers().length) startPrompting();
  else goLobby();
}

function addChangelog(entry) {
  const full = { at: Date.now(), ...entry };
  state.changelog.push(full);
  if (state.changelog.length > 200) state.changelog.shift();
  saveState();
  return full;
}

// ---------- deploy / rollback ----------

async function startGame() {
  await game.start();
  game.send({ type: 'phase', phase, round: state.round });
}

async function deploy(request, result) {
  let prevSha = null;
  try {
    prevSha = await promote();
    await game.restart();
    game.send({ type: 'phase', phase, round: state.round });
  } catch (err) {
    console.error('[deploy] failed:', err.message);
    if (prevSha) {
      await rollbackTo(prevSha).catch((e) => console.error('[deploy] rollback failed', e));
    }
    await game.restart().catch((e) => console.error('[deploy] restart after failed deploy failed', e));
    game.send({ type: 'phase', phase, round: state.round });
    lastRound.deploy = 'failed';
    lastRound.ai = { ok: false, error: `Deploy failed: ${err.message}` };
    addChangelog({ ...request, ok: false, error: `Deploy failed: ${err.message.slice(0, 500)}` });
    broadcast({ type: 'reloadGame', deployId: ++deployCounter, reason: 'restore' });
    pushState();
    return;
  }
  const entry = addChangelog({
    ...request,
    ok: true,
    summary: result.summary,
    files: result.commit.files,
    stat: result.commit.stat,
    sha: await liveHead(),
  });
  lastDeploy = { prevSha, entry, rolledBack: false };
  lastRound.deploy = 'deployed';
  crashTimes = [];
  startBootCheck(prevSha, entry);
  pushState();
}

function startBootCheck(prevSha, entry) {
  const check = { id: ++deployCounter, prevSha, entry, reports: new Map(), extensions: 0, done: false };
  check.promise = new Promise((resolve) => {
    check.resolve = resolve;
  });
  deployCheck = check;
  broadcast({ type: 'reloadGame', deployId: check.id, reason: 'deploy' });
  const onDeadline = () => {
    if (!check.reports.size && connectedPlayers().length && check.extensions < BOOT_CHECK_EXTENSIONS) {
      check.extensions++;
      check.timer = setTimeout(onDeadline, config.bootCheckSeconds * 1000);
    } else {
      finishBootCheck(check);
    }
  };
  check.timer = setTimeout(onDeadline, config.bootCheckSeconds * 1000);
}

function onBootReport(client, msg) {
  const check = deployCheck;
  if (!check || check.done || msg.deployId !== check.id) return;
  check.reports.set(client.clientId, { ok: !!msg.ok, error: String(msg.error || '').slice(0, 500) });
  if (!msg.ok) console.log(`[boot] ${client.name} reported error: ${msg.error}`);
  if (check.reports.size >= connectedPlayers().length) finishBootCheck(check);
}

async function finishBootCheck(check) {
  if (check.done) return;
  check.done = true;
  clearTimeout(check.timer);
  const reports = [...check.reports.values()];
  const bad = reports.filter((r) => !r.ok);
  const good = reports.filter((r) => r.ok);
  const nobodyLoaded = connectedPlayers().length > 0 && reports.length === 0;
  console.log(`[boot] deploy ${check.id}: ${good.length} ok, ${bad.length} errors${nobodyLoaded ? ', no reports' : ''}`);
  try {
    if ((bad.length && bad.length >= good.length) || nobodyLoaded) {
      const error = bad[0]?.error || 'the game page never finished loading';
      await rollback(check.entry, `broke the game in the browser (${error})`);
    }
  } finally {
    if (deployCheck === check) deployCheck = null;
    check.resolve();
  }
}

async function rollback(entry, why) {
  if (!lastDeploy || lastDeploy.entry !== entry || lastDeploy.rolledBack) return;
  lastDeploy.rolledBack = true;
  await rollbackTo(lastDeploy.prevSha);
  entry.ok = false;
  entry.rolledBack = true;
  entry.error = `Rolled back: the change ${why}`;
  saveState();
  await game.restart().catch((e) => console.error('[rollback] restart failed', e));
  game.send({ type: 'phase', phase, round: state.round });
  toast(`Round ${entry.round}'s feature ${why}, so it was rolled back.`, 'error');
  broadcast({ type: 'reloadGame', deployId: ++deployCounter, reason: 'rollback' });
  pushState();
}

game.on('message', (msg) => {
  if (msg?.type !== 'roundResults' || !Array.isArray(msg.scores)) return;
  const scores = msg.scores
    .filter((s) => s && typeof s === 'object')
    .slice(0, 32)
    .map((s) => ({ name: cleanName(s.name), kills: Number(s.kills) || 0, deaths: Number(s.deaths) || 0 }));
  if (lastRound && lastRound.round === msg.round) lastRound.scores = scores;
  scores.forEach((s, i) => {
    const row = (state.leaderboard[s.name] ||= { kills: 0, deaths: 0, wins: 0 });
    row.kills += s.kills;
    row.deaths += s.deaths;
    if (i === 0 && s.kills > 0) row.wins++;
  });
  saveState();
  resultsWaiter?.();
  pushState();
});

game.on('crash', async ({ code, output }) => {
  console.error(`[game] crashed (${code})\n${output}`);
  const now = Date.now();
  crashTimes = crashTimes.filter((t) => now - t < 60000);
  crashTimes.push(now);
  if (crashTimes.length >= 3 && lastDeploy && !lastDeploy.rolledBack) {
    crashTimes = [];
    await rollback(lastDeploy.entry, 'kept crashing the game server');
    return;
  }
  toast('The game server crashed. Restarting…', 'error');
  await new Promise((r) => setTimeout(r, 500));
  if (resetting) return; // the reset starts it again
  try {
    await startGame();
  } catch (err) {
    console.error('[game] restart failed:', err.message);
    if (lastDeploy && !lastDeploy.rolledBack) await rollback(lastDeploy.entry, 'stopped the game server from starting');
    else setTimeout(() => startGame().catch(() => {}), 3000);
    return;
  }
  broadcast({ type: 'reloadGame', deployId: ++deployCounter, reason: 'restart' });
});

// ---------- HTTP + WebSocket ----------

const proxy = httpProxy.createProxyServer({ target: `http://127.0.0.1:${config.gamePort}`, ws: true, xfwd: true });
const RESTARTING_PAGE = `<!doctype html><body style="margin:0;background:#12151c;color:#fff;font:700 22px Trebuchet MS,sans-serif;display:grid;place-items:center;height:100vh">Game server is restarting…<script>setTimeout(()=>location.reload(),1500)</script></body>`;

proxy.on('error', (err, req, res) => {
  if (res && typeof res.writeHead === 'function') {
    if (!res.headersSent) res.writeHead(503, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(RESTARTING_PAGE);
  } else {
    res?.destroy?.();
  }
});

async function preloadLinks() {
  const folders = ['client', 'client/features', 'shared', 'shared/features', 'shared/maps'];
  const listings = await Promise.all(folders.map((dir) => fsp.readdir(path.join(paths.live, dir)).catch(() => [])));
  const modules = listings.flatMap((names, i) => names.filter((n) => n.endsWith('.js')).map((n) => `/${folders[i]}/${n}`));
  return ['/vendor/three/build/three.module.js', '/vendor/three/build/three.core.js', ...modules]
    .map((href) => `<link rel="modulepreload" href="${encodeURI(href)}">`)
    .join('');
}

function servePlay(req, res) {
  const preloads = preloadLinks();
  const upstream = http.get({ host: '127.0.0.1', port: config.gamePort, path: req.url, headers: { accept: 'text/html' } }, (up) => {
    let body = '';
    up.on('error', () => res.destroy());
    up.setEncoding('utf8');
    up.on('data', (d) => (body += d));
    up.on('end', async () => {
      if (up.statusCode !== 200) {
        res.writeHead(up.statusCode === 404 ? 502 : up.statusCode, { 'Content-Type': 'text/html; charset=utf-8' });
        return res.end(up.statusCode === 404 ? RESTARTING_PAGE : body);
      }
      const guard = '<script src="/__meta/guard.js"></script>';
      const guarded = /<head[^>]*>/i.test(body) ? body.replace(/<head[^>]*>/i, (m) => m + guard) : guard + body;
      const links = await preloads;
      const html = guarded.replace(/<\/head>/i, (m) => links + m);
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(html);
    });
  });
  upstream.on('error', () => {
    res.writeHead(503, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(RESTARTING_PAGE);
  });
}

function requestPath(req) {
  try {
    const p = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
    return p.includes('\0') ? null : p;
  } catch {
    return null;
  }
}

const server = http.createServer((req, res) => {
  if (!isAuthed(req)) return handleLogin(req, res);
  if (req.url === '/__login') return res.writeHead(303, { Location: '/' }).end();
  const p = requestPath(req);
  if (p === null) return res.writeHead(400).end('bad request');
  if (p === '/' || p === '/index.html') return serveStatic(req, res, paths.public, 'index.html');
  if (p.startsWith('/__meta/')) return serveStatic(req, res, paths.public, p.slice('/__meta/'.length));
  if (p.startsWith('/vendor/three/')) return serveStatic(req, res, paths.three, p.slice('/vendor/three/'.length), { maxAge: THREE_MAX_AGE });
  if (p === '/play' || p === '/play/') return servePlay(req, res);
  const toGame = () => proxy.web(req, res);
  const [, folder, file] = /^\/(client|shared)\/(.+)/.exec(p) ?? [];
  if (folder) return serveStatic(req, res, path.join(paths.live, folder), file, { onMissing: toGame });
  toGame();
});

const metaWss = new WebSocketServer({ noServer: true, maxPayload: MAX_MESSAGE_BYTES, perMessageDeflate: WS_COMPRESSION });
server.on('upgrade', (req, socket, head) => {
  socket.on('error', () => {});
  if (!isAuthed(req)) return socket.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
  if (req.url.startsWith('/__meta/ws')) {
    metaWss.handleUpgrade(req, socket, head, (ws) => metaWss.emit('connection', ws, req));
  } else {
    proxy.ws(req, socket, head);
  }
});

metaWss.on('connection', (ws) => {
  const client = { ws, clientId: null, name: null, joinedAt: Date.now(), responsive: true };
  clients.set(ws, client);
  ws.on('pong', () => {
    client.responsive = true;
  });
  ws.on('error', () => {});
  ws.on('message', (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }
    if (!msg || typeof msg !== 'object') return;
    const isPrompter = () => phase === 'prompting' && prompter && prompter.clientId === client.clientId;
    switch (msg.type) {
      case 'hello':
        client.clientId = publicId(msg.clientId);
        send(ws, { type: 'you', clientId: client.clientId });
        client.name = cleanName(msg.name);
        joinReset(client);
        send(ws, publicState());
        if (job) send(ws, { type: 'aiLogBacklog', entries: job.log.slice(-60) });
        pushState();
        usage.poll();
        checkVotes();
        break;
      case 'setName':
        client.name = cleanName(msg.name);
        pushState();
        break;
      case 'start':
        if (phase !== 'lobby' || resetting || !client.clientId) break;
        usage.refresh();
        startPrompting();
        break;
      case 'submitPrompt': {
        const text = String(msg.text || '').replace(/\s+/g, ' ').trim().slice(0, 600);
        if (isPrompter() && text.length >= 3) startRound(text);
        break;
      }
      case 'pass':
        if (isPrompter()) passPrompter();
        break;
      case 'voteRemove':
        toggleVote(client, String(msg.sha || '').slice(0, 64));
        break;
      case 'voteSkip':
        toggleSkipVote(client);
        break;
      case 'startReset':
        startReset(client);
        break;
      case 'objectToReset':
        objectToReset(client);
        break;
      case 'selectMap':
        selectMap(client, String(msg.id || '').slice(0, 40));
        break;
      case 'boot':
        onBootReport(client, msg);
        break;
    }
  });
  ws.on('close', () => {
    clients.delete(ws);
    pushState();
    checkResetEmpty();
    setTimeout(() => settleDeparture(client.clientId), DEPARTURE_GRACE_MS);
  });
});

function settleDeparture(clientId) {
  const here = connectedPlayers();
  if (here.some((p) => p.clientId === clientId)) return;
  if (phase === 'prompting' && prompter?.clientId === clientId) passPrompter();
  if (phase === 'prompting' && !here.length) goLobby();
  checkVotes();
  checkSkipVote();
}

function dropDeadConnections() {
  for (const client of clients.values()) {
    if (!client.responsive) client.ws.terminate();
    client.responsive = false;
    if (client.ws.readyState === 1) client.ws.ping();
  }
}

// ---------- boot ----------

async function main() {
  // Check before touching live code: a taken port must never look like broken code and trigger a rollback.
  await assertPortFree(config.port, '0.0.0.0');
  await assertPortFree(config.gamePort, '127.0.0.1');
  const { created, seed } = await ensureLive();
  state = loadState();
  if (created) {
    state.seed = seed;
    saveState();
  }
  delete state.aiPausedUntil; // older versions stored it; usage.js works it out from actual usage now
  game.wantedMap = state.map;

  // If live code can't start (e.g. the supervisor died mid-deploy), walk back through history.
  for (let attempt = 0; ; attempt++) {
    try {
      await startGame();
      break;
    } catch (err) {
      console.error(`[boot] game server failed to start: ${err.message}`);
      if (err.message.includes('EADDRINUSE')) throw err; // not the code's fault
      const count = Number(await git(paths.live, 'rev-list', '--count', 'HEAD'));
      if (count <= 1 || attempt >= 5) throw err;
      console.error('[boot] rolling live code back one commit');
      await rollbackTo('HEAD~1');
    }
  }

  usage.start();
  setInterval(dropDeadConnections, HEARTBEAT_MS);
  server.listen(config.port, '0.0.0.0', () => {
    const lan = Object.values(os.networkInterfaces()).flat().filter((i) => i && i.family === 'IPv4' && !i.internal).map((i) => i.address);
    console.log(`\n  LLM Arena running${config.aiMock ? ' (MOCK AI)' : ''}`);
    console.log(`  Local:   http://localhost:${config.port}`);
    for (const ip of lan) console.log(`  Network: http://${ip}:${config.port}`);
    console.log(`  Password: ${authEnabled ? 'required' : 'none (set ARENA_PASSWORD to require one)'}`);
    if (!sandboxed) console.log('  WARNING: AI-written server code can read and write your files. Update Node to 22.13 or newer to sandbox it.');
    console.log(`  Round ${state.round} so far · prompt ${config.promptSeconds}s · round ${config.roundSeconds}s\n`);
  });
}

const shutdown = async () => {
  job?.cancel('Supervisor shutting down');
  await game.stop();
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
process.on('unhandledRejection', (err) => console.error('[supervisor] unhandled rejection:', err));

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
