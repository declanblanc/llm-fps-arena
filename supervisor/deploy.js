// Git-backed runtime copies of the game (live + staging), validation, promote and rollback.

import fs from 'node:fs/promises';
import path from 'node:path';
import { execFile, fork } from 'node:child_process';
import { promisify } from 'node:util';
import WebSocket from 'ws';
import { config } from './config.js';
import { readMaps } from './gameProcess.js';

const exec = promisify(execFile);
const { live, staging, seed, runtime } = config.paths;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function git(cwd, ...args) {
  const { stdout } = await exec('git', ['-c', 'user.name=Arena AI', '-c', 'user.email=arena-ai@localhost', ...args], {
    cwd,
    maxBuffer: 10 * 1024 * 1024,
  });
  return stdout.trim();
}

async function exists(p) {
  return fs.access(p).then(() => true, () => false);
}

// Makes `dir` a new game from the seed in game/. Returns which version of the seed that was, null if it isn't in git.
export async function seedGame(dir) {
  await fs.rm(dir, { recursive: true, force: true });
  await fs.cp(seed, dir, { recursive: true });
  await git(dir, 'init', '-q', '-b', 'main');
  await git(dir, 'add', '-A');
  await git(dir, 'commit', '-q', '-m', 'Seed game');
  try {
    const commit = await git(seed, 'rev-parse', 'HEAD');
    const changes = await git(seed, '--no-optional-locks', 'status', '--porcelain', '--', '.');
    return { commit, uncommittedChanges: !!changes };
  } catch {
    return null;
  }
}

// Makes the live game if there isn't one yet.
export async function ensureLive() {
  await fs.mkdir(runtime, { recursive: true });
  await fs.mkdir(config.paths.logs, { recursive: true });
  if (await exists(path.join(live, '.git'))) return { created: false };
  return { created: true, seed: await seedGame(live) };
}

export async function liveHead() {
  return git(live, 'rev-parse', 'HEAD');
}

export async function prepareStaging() {
  await fs.rm(staging, { recursive: true, force: true });
  await git(runtime, 'clone', '-q', live, staging);
  return git(staging, 'rev-parse', 'HEAD');
}

export async function commitStaging(message) {
  await git(staging, 'add', '-A');
  const status = await git(staging, 'status', '--porcelain');
  if (!status) return { changed: false };
  await git(staging, 'commit', '-q', '-m', message.slice(0, 500));
  const sha = await git(staging, 'rev-parse', 'HEAD');
  const stat = await git(staging, 'diff', '--shortstat', 'HEAD~1', 'HEAD');
  const files = (await git(staging, 'diff', '--name-only', 'HEAD~1', 'HEAD')).split('\n').filter(Boolean);
  return { changed: true, sha, stat, files };
}

// Applies the staging commit on top of live. Returns the live sha from before the deploy.
export async function promote() {
  const before = await liveHead();
  await git(live, 'fetch', '-q', staging, 'HEAD');
  const base = await git(live, 'rev-parse', 'FETCH_HEAD~1');
  if (base === before) {
    await git(live, 'merge', '-q', '--ff-only', 'FETCH_HEAD');
  } else {
    try {
      await git(live, 'cherry-pick', 'FETCH_HEAD');
    } catch (err) {
      await git(live, 'cherry-pick', '--abort').catch(() => {});
      throw new Error(`Could not apply change on top of live code: ${err.message}`);
    }
  }
  return before;
}

export async function rollbackTo(sha) {
  await git(live, 'reset', '-q', '--hard', sha);
}

// True if `sha` is still part of live history (i.e. it hasn't been rolled back or reverted already).
export async function liveHas(sha) {
  if (!sha) return false;
  return git(live, 'merge-base', '--is-ancestor', sha, 'HEAD').then(() => true, () => false);
}

// Undoes one shipped commit with a revert commit on top of live, keeping everything built after it.
// Returns the live sha from before the revert, so the caller can undo it if the result doesn't work.
export async function revertCommit(sha, message) {
  const before = await liveHead();
  try {
    await git(live, 'revert', '--no-edit', sha);
  } catch (err) {
    await git(live, 'revert', '--abort').catch(() => {});
    await git(live, 'reset', '-q', '--hard', before);
    const conflict = /conflict/i.test(err.stdout || err.stderr || err.message);
    throw new Error(conflict ? 'later features are built on top of it' : `git revert failed: ${(err.stderr || err.message).trim().slice(0, 300)}`);
  }
  return before;
}

async function listJs(dir) {
  const out = [];
  for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...(await listJs(full)));
    else if (entry.name.endsWith('.js')) out.push(full);
  }
  return out;
}

export async function validate(dir = staging) {
  const errors = [];
  const files = await listJs(dir);

  for (const file of files) {
    try {
      await exec(process.execPath, ['--check', file]);
    } catch (err) {
      errors.push(`Syntax error in ${path.relative(dir, file)}:\n${(err.stderr || err.message).trim().slice(0, 1500)}`);
    }
  }
  if (errors.length) return { ok: false, errors };

  const clientFiles = files.filter((f) => /^(client|shared)[\\/]/.test(path.relative(dir, f)));
  try {
    const { stdout } = await exec(
      process.execPath,
      ['--experimental-vm-modules', '--no-warnings', path.join(config.paths.root, 'supervisor', 'linkcheck.js'), dir, ...clientFiles],
      { timeout: 30000, maxBuffer: 5 * 1024 * 1024 },
    );
    const result = JSON.parse(stdout);
    for (const e of result.errors) errors.push(`Browser module error: ${e}`);
  } catch (err) {
    errors.push(`Module link check crashed: ${(err.stderr || err.message).slice(0, 1500)}`);
  }
  if (errors.length) return { ok: false, errors };

  // Every map gets a run: players can switch to any of them later, when nothing would roll this change back.
  const first = await smokeTest(dir);
  errors.push(...first.errors);
  for (const { id } of first.maps) {
    if (errors.length) break;
    if (id !== first.map) errors.push(...(await smokeTest(dir, id)).errors.map((e) => `On map "${id}": ${e}`));
  }
  return { ok: errors.length === 0, errors };
}

// Boots the game server from `dir` on a spare port and pokes it with two bots.
// Returns the errors, the map it ran on and all the maps it offers.
export async function smokeTest(dir, map = '') {
  const errors = [];
  const port = 4300 + Math.floor(Math.random() * 600);
  let output = '';
  const child = fork(path.join(dir, 'server', 'index.js'), [], {
    cwd: dir,
    env: { ...process.env, GAME_PORT: String(port), GAME_MAP: map, SMOKE_TEST: '1' },
    execArgv: [],
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  });
  const capture = (d) => {
    output = (output + d).slice(-6000);
  };
  child.stdout.on('data', capture);
  child.stderr.on('data', capture);
  let exitCode = null;
  child.on('exit', (code, signal) => {
    exitCode = code ?? signal;
  });
  const ipc = [];
  child.on('message', (m) => ipc.push(m));

  const bots = [];
  try {
    const t0 = Date.now();
    while (!ipc.some((m) => m?.type === 'ready')) {
      if (exitCode !== null) throw new Error(`Game server exited during startup (code ${exitCode}).`);
      if (Date.now() - t0 > 15000) throw new Error('Game server did not send {type:"ready"} over IPC within 15s.');
      await sleep(50);
    }

    for (const url of ['/play', '/client/main.js']) {
      const res = await fetch(`http://127.0.0.1:${port}${url}`);
      if (res.status !== 200) throw new Error(`GET ${url} returned ${res.status}`);
    }

    const connectBot = (name) =>
      new Promise((resolve, reject) => {
        const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
        const bot = { ws, msgs: [] };
        const timer = setTimeout(() => reject(new Error(`Bot ${name} got no "welcome" within 5s`)), 5000);
        ws.on('message', (d) => {
          let m;
          try {
            m = JSON.parse(d);
          } catch {
            return;
          }
          bot.msgs.push(m);
          if (m.type === 'welcome') {
            bot.id = m.id;
            clearTimeout(timer);
            resolve(bot);
          }
        });
        ws.on('error', (e) => reject(new Error(`Bot ${name} websocket error: ${e.message}`)));
        ws.on('open', () => ws.send(JSON.stringify({ type: 'hello', name })));
      });

    const a = await connectBot('SmokeA');
    const b = await connectBot('SmokeB');
    bots.push(a, b);
    child.send({ type: 'phase', phase: 'playing', round: 1 });
    const send = (bot, m) => bot.ws.readyState === 1 && bot.ws.send(JSON.stringify(m));
    const sawKill = () => a.msgs.some((m) => m.type === 'kill');
    for (let i = 0; i < 10 || (i < 50 && !sawKill() && exitCode === null); i++) {
      send(a, { type: 'state', p: [i * 0.3, 0, 0], v: [1, 0, 0], yaw: 0.1, pitch: 0, crouch: false, weapon: 'rifle' });
      send(b, { type: 'state', p: [5, 0, i * 0.3], v: [0, 0, 1], yaw: 1, pitch: 0.2, crouch: i % 2 === 0, weapon: 'rifle' });
      send(a, { type: 'shoot', weapon: 'rifle', origin: [0, 1.6, 0], ends: [[5, 1, 0]], hits: [{ id: b.id, head: i % 3 === 0 }] });
      send(b, { type: 'ping', t: Date.now() });
      await sleep(120);
    }
    send(a, { type: 'chat', text: 'smoke test' });
    await sleep(1500);
    child.send({ type: 'phase', phase: 'intermission', round: 1 });
    await sleep(600);

    if (exitCode !== null) throw new Error(`Game server crashed during the bot test (code ${exitCode}).`);
    if (!a.msgs.some((m) => m.type === 'snap')) errors.push('Clients never received a "snap" message.');
    if (!ipc.some((m) => m?.type === 'roundResults')) errors.push('Game server did not send {type:"roundResults"} over IPC when the phase left "playing".');
    if (/\b(TypeError|ReferenceError|SyntaxError|RangeError)\b/.test(output)) errors.push('Errors were logged by the game server.');
  } catch (err) {
    errors.push(err.message);
  } finally {
    for (const bot of bots) bot.ws.terminate();
    child.kill('SIGKILL');
  }
  if (errors.length && output.trim()) errors.push(`Game server output:\n${output.trim()}`);
  const ready = ipc.find((m) => m?.type === 'ready') || {};
  return { errors, map: ready.map, maps: readMaps(ready) };
}
