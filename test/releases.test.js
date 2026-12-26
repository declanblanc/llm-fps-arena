import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import path from 'node:path';
import { describe, test } from 'node:test';
import { sleep, startArena, until } from './arena.js';

const FAST = { ROUND_SECONDS: '2', INTERMISSION_SECONDS: '60', BOOT_CHECK_SECONDS: '2', RESET_SECONDS: '1' };

function gamePid(arena) {
  try {
    return Number(execFileSync('pgrep', ['-P', String(arena.child.pid), '-f', 'server/index.js'], { encoding: 'utf8' }).trim().split('\n')[0]);
  } catch {
    return null;
  }
}

const gameIsUp = (arena) => fetch(arena.url('/play')).then((r) => r.ok, () => false);

async function crash(arena) {
  await until(() => gameIsUp(arena), 'the game to be up');
  const pid = await until(() => gamePid(arena), 'a game server to crash');
  process.kill(pid, 'SIGKILL');
  await until(() => gamePid(arena) !== pid, 'the game server to die');
}

async function stop(arena) {
  arena.child.kill('SIGTERM');
  await once(arena.child, 'exit');
}

async function deployFeature(arena) {
  const alice = await arena.join('Alice');
  alice.send({ type: 'start' });
  await alice.waitFor('state', (s) => s.phase === 'prompting');
  alice.send({ type: 'submitPrompt', text: 'a new sky' });
  const { deployId } = await alice.waitFor('reloadGame', (m) => m.reason === 'deploy', 60000);
  return { alice, deployId };
}

async function shipFeature(arena) {
  const { alice, deployId } = await deployFeature(arena);
  alice.send({ type: 'boot', deployId, ok: true });
  await until(() => arena.output().includes('1 ok, 0 errors'), 'the boot check');
  return alice;
}

describe('releases', { concurrency: true }, () => {
  test('changing the map right after a crash still leaves one working game server', async (t) => {
    const arena = await startArena(t, FAST);
    const alice = await arena.join('Alice');
    const { maps, map } = alice.last('state');
    const other = maps.find((m) => m.id !== map).id;
    await crash(arena);
    alice.send({ type: 'selectMap', id: other });
    await alice.waitFor('state', (s) => s.map === other);
    await sleep(1500);
    assert.ok(await gameIsUp(arena));
    assert.ok(!arena.output().includes('EADDRINUSE'));
  });

  test('a feature that keeps crashing the server is rolled back, even after the arena restarted', async (t) => {
    const first = await startArena(t, FAST);
    await shipFeature(first);
    await sleep(300);
    await stop(first);
    const arena = await startArena(t, { ...FAST, RUNTIME_DIR: first.runtime });
    const alice = await arena.join('Alice');
    for (let i = 0; i < 3; i++) await crash(arena);
    const { changelog } = await alice.waitFor('state', (s) => s.changelog[0]?.rolledBack);
    assert.match(changelog[0].error, /kept crashing/);
    await until(() => gameIsUp(arena), 'the game to come back');
    await stop(arena);
  });

  test('browsers can still confirm a deploy after the server crashed once and came back', async (t) => {
    const arena = await startArena(t, FAST);
    const { alice } = await deployFeature(arena);
    await crash(arena);
    const { deployId } = await alice.waitFor('reloadGame', (m) => m.reason === 'restart');
    alice.send({ type: 'boot', deployId, ok: true });
    await until(() => /\[boot\] deploy \d+: /.test(arena.output()), 'the boot check');
    assert.match(arena.output(), /1 ok, 0 errors/);
  });

  test('players can vote a feature out', async (t) => {
    const arena = await startArena(t, FAST);
    const alice = await shipFeature(arena);
    const { sha } = alice.last('state').changelog[0];
    alice.send({ type: 'voteRemove', sha });
    await alice.waitFor('state', (s) => s.changelog[0]?.reverted && !s.removing);
    assert.ok(await gameIsUp(arena));
  });

  test('a reset archives the old game and starts a new one', async (t) => {
    const arena = await startArena(t, FAST);
    const alice = await arena.join('Alice');
    alice.send({ type: 'startReset' });
    await alice.waitFor('reloadGame', (m) => m.reason === 'reset', 30000);
    await alice.waitFor('state', (s) => !s.reset.running && s.phase === 'lobby');
    assert.equal((await fs.readdir(path.join(arena.runtime, 'archives'))).length, 1);
    assert.ok(await gameIsUp(arena));
  });
});
