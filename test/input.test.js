import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SpikeFilter } from '../game/client/input.js';

// Feeds horizontal movements to a filter, `gap` ms apart. Returns the total turn and what was dropped.
function run(moves, gap = 8) {
  const dropped = [];
  const filter = new SpikeFilter((x) => dropped.push(x));
  let time = 1000;
  let total = 0;
  for (const move of moves) {
    const [x, ms] = Array.isArray(move) ? move : [move, gap];
    time += ms;
    total += filter.push(x, 0, time)[0];
  }
  return { total, dropped };
}

test('a lone mouse jump is ignored', () => {
  assert.deepEqual(run([5, 6, 500, 7, 5]), { total: 23, dropped: [500] });
  assert.deepEqual(run([5, 6, -500, 7, 5]), { total: 23, dropped: [-500] });
});

test('a mouse jump after a pause is ignored', () => {
  assert.deepEqual(run([5, [600, 2000], 4, 5]), { total: 14, dropped: [600] });
});

test('a jump there and back is ignored', () => {
  assert.deepEqual(run([5, 500, -500, 5]), { total: 10, dropped: [500, -500] });
});

test('fast flicks keep all of their movement', () => {
  for (const flick of [[2, 40, 250, 600, 700, 400, 90, 5], [3, 300, 500, 200, 20], [-3, -300, -500, -200, -20]]) {
    assert.deepEqual(run(flick, 16), { total: flick.reduce((a, b) => a + b), dropped: [] });
  }
});

test('movement added up during a slow frame is kept', () => {
  assert.deepEqual(run([30, 30, [400, 100], 30, 30]), { total: 520, dropped: [] });
});
