import assert from 'node:assert/strict';
import test from 'node:test';
import { Hooks } from '../game/shared/hooks.js';

function setup() {
  const errors = [];
  const hooks = new Hooks((err, where) => errors.push(`${where}: ${err.message}`));
  const load = (features) => hooks.load(Object.keys(features), async (name) => ({ default: features[name] }), hooks);
  return { hooks, errors, load };
}

test('a handler that fails while triggering its own event does not switch off another feature', async () => {
  const { hooks, errors, load } = setup();
  let healthy = 0;
  await load({
    'thorns.js': (game) => game.on('damage', (depth) => {
      if (depth < 3) game.emit('damage', depth + 1);
      throw new Error('boom');
    }),
    'shield.js': (game) => game.on('damage', () => healthy++),
  });
  hooks.emit('damage', 0);
  healthy = 0;
  hooks.emit('damage', 0);
  assert.equal(healthy, 1);
  assert.deepEqual(errors, ['thorns.js, on "damage": boom']);
});

test('an async handler that rejects is switched off like any other', async () => {
  const { hooks, errors, load } = setup();
  let runs = 0;
  await load({ 'slow.js': (game) => game.on('tick', async () => {
    runs++;
    throw new Error('late');
  }) });
  hooks.emit('tick');
  await new Promise(setImmediate);
  hooks.emit('tick');
  assert.equal(runs, 1);
  assert.deepEqual(errors, ['slow.js, on "tick": late']);
});

test('an event caused by one feature loading reaches features loaded after it', async () => {
  const { load } = setup();
  const seen = [];
  await load({
    'bots.js': (game) => game.emit('join', 'bot'),
    'shield.js': (game) => game.on('join', (name) => seen.push(name)),
  });
  assert.deepEqual(seen, ['bot']);
});

test('an error in a delayed action is reported instead of stopping the game', async () => {
  const { hooks, errors } = setup();
  hooks.after(0, () => {
    throw new Error('fuse');
  });
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.deepEqual(errors, ['delayed action: fuse']);
});
