import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, test } from 'node:test';
import { CappedLog, duration, log } from '../supervisor/log.js';
import { sleep, startArena, until } from './arena.js';

describe('logs', { concurrency: true }, () => {
  test('the game log gets timestamps and never outgrows its cap', async (t) => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'arena-log-'));
    t.after(() => fs.rm(dir, { recursive: true, force: true }));
    const [file, old] = [path.join(dir, 'game.log'), path.join(dir, 'game.old.log')];
    const capped = new CappedLog(file, old, 500);
    capped.write('one\ntw');
    capped.write('o\n');
    assert.match(await fs.readFile(file, 'utf8'), /^\[\d{4}-[^\]]+Z\] one\n\[[^\]]+Z\] two\n$/);
    for (let i = 0; i < 50; i++) capped.write(`line ${i}\n`);
    assert.ok((await fs.stat(file)).size <= 500);
    assert.ok((await fs.stat(old)).size <= 500);
    assert.match(await fs.readFile(file, 'utf8'), /line 49\n$/);
  });

  test('text from players cannot start a new log line', (t) => {
    const print = t.mock.method(console, 'log', () => {});
    log('boot', 'oops\n[auth] fake');
    assert.deepEqual(print.mock.calls[0].arguments, ['[boot] oops [auth] fake']);
  });

  test('durations are short', () => {
    assert.deepEqual([4000, 141000, 7500000].map(duration), ['4s', '2m21s', '2h5m']);
  });

  test('players, rounds, deploys and shutdown are logged', async (t) => {
    const arena = await startArena(t, { ROUND_SECONDS: '3', INTERMISSION_SECONDS: '1', BOOT_CHECK_SECONDS: '3' });
    const logged = (pattern) => until(() => pattern.test(arena.output()), `${pattern} in the log`, 60000);
    const alice = await arena.join('Alice');
    await arena.play('Alice', 'session-alice');
    const bob = await arena.join('Bob');
    bob.ws.terminate();
    await arena.join('Bob').then((again) => again.ws.close());
    await logged(/\[player\] Bob left after \d+s \(1 online\)/);
    assert.equal(arena.output().match(/\[player\] Bob joined \(2 online\)/g).length, 1);

    alice.send({ type: 'start' });
    await alice.waitFor('state', (s) => s.phase === 'prompting');
    alice.send({ type: 'submitPrompt', text: 'a new sky' });
    await logged(/\[round\] 1 ended by (time|overtime) after \d+s, kills\/deaths: Alice 0\/0/);
    await logged(/\[deploy\] round 1 live: "a new sky" \(AI \d+s\)/);
    arena.child.kill('SIGTERM');
    await logged(/\[arena\] stopping \(SIGTERM\), 1 online/);
  });

  test('wrong passwords are logged with a count, without the password', async (t) => {
    const arena = await startArena(t, { ARENA_PASSWORD: 'right' });
    const login = (password) => fetch(arena.url('/__login'), { method: 'POST', body: new URLSearchParams({ password }), headers: { 'cf-connecting-ip': '203.0.113.7' }, redirect: 'manual' });
    for (let i = 0; i < 11; i++) await login('hunter2');
    await sleep(100);
    const lines = arena.output().split('\n').filter((l) => l.startsWith('[auth]'));
    assert.equal(lines.length, 10);
    assert.equal(lines[0], '[auth] wrong password from 203.0.113.7 (1/10)');
    assert.match(lines[9], /\(10\/10\), locked out/);
    assert.ok(!arena.output().includes('hunter2'));
  });
});
