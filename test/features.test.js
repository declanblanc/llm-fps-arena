import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { describe, test } from 'node:test';
import { validate } from '../supervisor/checks.js';
import { config } from '../supervisor/config.js';
import { sleep, startArena } from './arena.js';

const { root, seed } = config.paths;

async function gameWith(t, files) {
  const dir = await fs.mkdtemp(path.join(root, 'runtime-test-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  await fs.cp(seed, dir, { recursive: true });
  for (const [file, source] of Object.entries(files)) await fs.writeFile(path.join(dir, file), source);
  return dir;
}

async function guideExample() {
  const guide = await fs.readFile(path.join(seed, 'CLAUDE.md'), 'utf8');
  const [, server, client] = /(\/\/ server\/features\/medkits\.js[\s\S]*?)(\/\/ client\/features\/medkits\.js[\s\S]*?)```/.exec(guide);
  return { 'server/features/medkits.js': server, 'client/features/medkits.js': client };
}

describe('features', { concurrency: true }, () => {
  test('the example in the guide passes the deploy checks', async (t) => {
    assert.deepEqual(await validate(await gameWith(t, await guideExample())), { ok: true, errors: [] });
  });

  test('a feature that throws in a handler fails the deploy checks', async (t) => {
    const dir = await gameWith(t, { 'server/features/bad.js': `export default (room) => {
      room.on('tick', () => { throw new Error('boom'); });
      room.on('tick', () => console.log('x'.repeat(500)));
    };` });
    const { ok, errors } = await validate(dir);
    assert.equal(ok, false);
    assert.match(errors.join('\n'), /bad\.js, on "tick".*boom/s);
  });

  test('a client file without a feature in it fails the deploy checks', async (t) => {
    const { ok, errors } = await validate(await gameWith(t, { 'client/features/helper.js': 'export const helper = 1;' }));
    assert.equal(ok, false);
    assert.match(errors.join('\n'), /helper\.js.*export default/);
  });

  test('a client feature that imports server code fails the deploy checks', async (t) => {
    const { ok, errors } = await validate(await gameWith(t, {
      'server/features/rocket.js': 'export const SPEED = 5;\nexport default () => {};',
      'client/features/rocket.js': "import { SPEED } from '../../server/features/rocket.js';\nexport default () => SPEED;",
    }));
    assert.equal(ok, false);
    assert.match(errors.join('\n'), /rocket\.js.*server\/features\/rocket\.js/);
  });

  test('features can add bots and weapons, change damage, share state and handle messages without touching core files', async (t) => {
    const arena = await startArena(t, {
      SEED_DIR: await gameWith(t, {
        'server/features/broken.js': "export default (room) => room.on('join', () => { throw new Error('ignored'); });",
        'server/features/duel.js': `export default (room) => {
          const bot = room.addBot('Target');
          room.share('duel', { bot: bot.id });
          room.addWeapon({ id: 'zapper', name: 'Zapper', key: '1', damage: 30, headshotMult: 1, pellets: 1, fireIntervalMs: 500, magSize: 5 });
          room.on('damage', (hit) => { if (hit.target === bot) hit.amount = 1; });
          room.on('msg:taunt', (p, msg) => room.send(p, { type: 'taunted', text: msg.text }));
        };`,
      }),
    });
    const player = await arena.play('Alice');
    const { shared } = player.last('welcome');
    player.send({ type: 'taunt', text: 'hey' });
    assert.equal((await player.waitFor('taunted')).text, 'hey');
    await sleep(1300);
    player.send({ type: 'shoot', weapon: 'zapper', origin: [0, 1, 0], ends: [], hits: [{ id: shared.duel.bot }] });
    assert.equal((await player.waitFor('hit')).dmg, 1);
  });
});
