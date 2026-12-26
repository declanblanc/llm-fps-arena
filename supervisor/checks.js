import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import WebSocket from 'ws';
import { config } from './config.js';
import { readMaps } from './gameProcess.js';
import { freePort } from './ports.js';
import { forkGame } from './sandbox.js';

const exec = promisify(execFile);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const MAX_PARALLEL_MAPS = 4;
const LOGGED_ERROR = /^\[feature\]|\b(TypeError|ReferenceError|SyntaxError|RangeError|ERR_ACCESS_DENIED)\b/m;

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

async function checkSyntax(dir, file) {
  try {
    await exec(process.execPath, ['--check', file]);
    return [];
  } catch (err) {
    return [`Syntax error in ${path.relative(dir, file)}:\n${(err.stderr || err.message).trim().slice(0, 1500)}`];
  }
}

async function checkModules(dir, files) {
  const linkcheck = path.join(config.paths.root, 'supervisor', 'linkcheck.js');
  try {
    const { stdout } = await exec(process.execPath, ['--experimental-vm-modules', '--no-warnings', linkcheck, dir, ...files], {
      timeout: 30000,
      maxBuffer: 5 * 1024 * 1024,
    });
    return JSON.parse(stdout).errors.map((e) => `Browser module error: ${e}`);
  } catch (err) {
    return [`Module link check crashed: ${(err.stderr || err.message).slice(0, 1500)}`];
  }
}

async function smokeTestAllMaps(dir) {
  let remaining = [];
  const errors = [];
  const worker = async () => {
    for (let map = remaining.shift(); map && !errors.length; map = remaining.shift()) {
      errors.push(...(await smokeTest(dir, map)).map((e) => `On map "${map}": ${e}`));
    }
  };
  const workers = [];
  const first = await smokeTest(dir, '', (ready) => {
    remaining = readMaps(ready).map((m) => m.id).filter((id) => id !== ready.map);
    for (let i = 1; i < MAX_PARALLEL_MAPS; i++) workers.push(worker());
  });
  workers.push(worker());
  await Promise.all(workers);
  return first.length ? first : errors;
}

export async function validate(dir) {
  const files = await listJs(dir);
  const inBrowser = files.filter((f) => /^(client|shared)[\\/]/.test(path.relative(dir, f)));
  const serverOnly = files.filter((f) => !inBrowser.includes(f));
  const errors = (await Promise.all([checkModules(dir, inBrowser), ...serverOnly.map((f) => checkSyntax(dir, f))])).flat();
  if (!errors.length) errors.push(...(await smokeTestAllMaps(dir)));
  return { ok: errors.length === 0, errors };
}

async function smokeTest(dir, map = '', onMaps = () => {}) {
  const errors = [];
  const port = await freePort();
  let output = '';
  let firstError = '';
  const child = forkGame(dir, { port, map });
  const capture = (d) => {
    const all = output + d;
    if (!firstError && LOGGED_ERROR.test(all)) firstError = all.slice(Math.max(0, all.search(LOGGED_ERROR) - 200)).slice(0, 3000);
    output = all.slice(-6000);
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
    onMaps(ipc.find((m) => m?.type === 'ready'));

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
    if (firstError) errors.push('Errors were logged by the game server.');
  } catch (err) {
    errors.push(err.message);
  } finally {
    for (const bot of bots) bot.ws.terminate();
    child.kill('SIGKILL');
  }
  if (firstError && !output.includes(firstError)) errors.push(`First error logged by the game server:\n${firstError.trim()}`);
  if (errors.length && output.trim()) errors.push(`Game server output:\n${output.trim()}`);
  return errors;
}
