import assert from 'node:assert/strict';
import test from 'node:test';
import { LOADOUT, WEAPONS, addWeapon } from '../game/shared/weapons.js';

test('weapons from separate features never share a key or replace each other', () => {
  addWeapon({ id: 'rocket', key: '4' });
  addWeapon({ id: 'smg', key: '4' });
  assert.equal(WEAPONS.rocket.key, '4');
  assert.equal(WEAPONS.smg.key, '5');
  assert.deepEqual(LOADOUT.slice(-2), ['rocket', 'smg']);
  assert.throws(() => addWeapon({ id: 'rifle' }), /already a weapon/);
});
