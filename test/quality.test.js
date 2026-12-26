import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { AutoQuality } from '../game/client/quality.js';

let clock;
beforeEach(() => (clock = 1e12));
const auto = (level = 2, saved) => new AutoQuality({ level, best: 2, saved, now: () => clock });

function play(quality, seconds, fpsAt) {
  const levels = [quality.level];
  for (let t = 0; t < seconds; ) {
    const dt = 1 / fpsAt(quality.level);
    t += dt;
    clock += dt * 1000;
    const level = quality.sample(dt);
    if (level !== null) levels.push(level);
  }
  return levels;
}

test('a slow computer settles on a level it can run', () => {
  assert.deepEqual(play(auto(), 300, (level) => [70, 40, 20][level]), [2, 1, 0]);
});

test('a display capped at 30 fps keeps its quality, also after a reload', () => {
  const quality = auto();
  assert.deepEqual(play(quality, 300, () => 30), [2, 1, 2]);
  const saved = JSON.parse(JSON.stringify(quality.memory));
  assert.deepEqual(play(auto(2, saved), 60, () => 30), [2]);
});

test('quality comes back after a temporary slowdown', () => {
  assert.deepEqual(play(auto(0), 120, () => 60), [0, 1, 2]);
});
