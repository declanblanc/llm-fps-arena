import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { sleep, startArena, until } from './arena.js';

describe('rounds', { concurrency: true }, () => {
  test('player ids are never broadcast in a form that lets someone else take their turn', async (t) => {
    const arena = await startArena(t);
    const alice = await arena.join('Alice', 'alice-secret');
    alice.send({ type: 'start' });
    const state = await alice.waitFor('state', (s) => s.phase === 'prompting');
    const mallory = await arena.join('Mallory', state.prompter.clientId);
    mallory.send({ type: 'pass' });
    await sleep(200);
    assert.equal(alice.last('state').prompter?.name, 'Alice');
    assert.ok(!JSON.stringify(mallory.messages).includes('alice-secret'));
  });

  test('a prompter who drops out briefly keeps their turn', async (t) => {
    const arena = await startArena(t);
    const alice = await arena.join('Alice');
    await arena.join('Bob');
    alice.send({ type: 'start' });
    const { prompter } = await alice.waitFor('state', (s) => s.phase === 'prompting');
    const name = prompter.name;
    const other = name === 'Alice' ? await arena.join('Bob', 'second-tab') : alice;
    const first = await arena.join(name);
    first.ws.terminate();
    const again = await arena.join(name);
    await sleep(4500);
    assert.equal(again.last('state').prompter?.name, name);
    other.ws.close();
  });

  test('a feature ships and survives a page refresh during the boot check', async (t) => {
    const arena = await startArena(t, { ROUND_SECONDS: '3', INTERMISSION_SECONDS: '1', BOOT_CHECK_SECONDS: '3' });
    const before = await arena.join('Alice');
    before.send({ type: 'start' });
    await before.waitFor('state', (s) => s.phase === 'prompting');
    before.send({ type: 'submitPrompt', text: 'a new sky' });
    await before.waitFor('reloadGame', (m) => m.reason === 'deploy', 60000);
    before.ws.terminate();

    const after = await arena.join('Alice');
    await sleep(3500);
    after.send({ type: 'boot', deployId: after.last('state').deployId, ok: true });
    await until(() => arena.output().includes('1 ok, 0 errors'), 'the boot check to pass');
    const [entry] = after.last('state').changelog;
    assert.equal(entry.ok, true);
    assert.ok(!arena.output().includes('rolled back'));
  });
});
