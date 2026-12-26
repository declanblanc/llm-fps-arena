import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import { GameRoom } from '../game/server/game.js';
import { SPAWN_PROTECTION_MS } from '../game/shared/constants.js';

class FakeSocket extends EventEmitter {
  readyState = 1;
  bufferedAmount = 0;
  sent = [];
  pings = 0;
  send(data) {
    this.sent.push(JSON.parse(data));
  }
  ping() {
    this.pings++;
  }
  terminate() {
    this.readyState = 3;
    this.emit('close');
  }
}

function setup(t) {
  t.mock.timers.enable({ apis: ['setInterval', 'Date'], now: 1_000_000 });
  const room = new GameRoom({ sendToSupervisor: () => {} });
  const join = (name, session) => {
    const ws = new FakeSocket();
    room.addClient(ws);
    const say = (msg) => ws.emit('message', JSON.stringify(msg));
    say({ type: 'hello', name, session });
    return { ws, say, player: [...room.players.values()].at(-1) };
  };
  const advance = (ms) => {
    for (let left = ms; left > 0; left -= 10) t.mock.timers.tick(Math.min(10, left));
  };
  return { room, join, advance };
}

const shoot = (weapon, target) => ({ type: 'shoot', weapon, origin: [0, 1, 0], ends: [], hits: [{ id: target.player.id }] });

test('a shot right after switching weapons counts, but firing faster than the weapon allows does not', (t) => {
  const { join, advance } = setup(t);
  const a = join('a');
  const b = join('b');
  advance(SPAWN_PROTECTION_MS + 1);

  a.say(shoot('rifle', b));
  advance(300);
  a.say(shoot('sniper', b));
  assert.equal(b.player.alive, false);

  advance(3000);
  for (let i = 0; i < 20; i++) a.say(shoot('sniper', b));
  assert.equal(b.ws.sent.filter((m) => m.type === 'damaged').length, 3);
});

test('weapon names inherited from Object are ignored', (t) => {
  const { join, advance } = setup(t);
  const a = join('a');
  const b = join('b');
  advance(SPAWN_PROTECTION_MS + 1);
  a.say(shoot('constructor', b));
  a.say({ type: 'state', p: [0, 0, 0], weapon: 'constructor' });
  assert.equal(b.player.hp, 100);
  assert.equal(a.player.weapon, 'rifle');
});

test('repeating hello does not heal', (t) => {
  const { join } = setup(t);
  const a = join('a');
  a.player.hp = 10;
  a.say({ type: 'hello', name: 'a' });
  assert.equal(a.player.hp, 10);
});

test('features hear that a player joined before that player spawns', (t) => {
  const { room, join } = setup(t);
  const events = [];
  for (const event of ['join', 'spawn']) room.on(event, () => events.push(event));
  join('a');
  room.addBot('bot');
  assert.deepEqual(events, ['join', 'spawn', 'join', 'spawn']);
});

test('a feature can choose where a player spawns', (t) => {
  const { room, join } = setup(t);
  room.on('spawn', (p) => (p.pos = [7, 0, 7]));
  const { ws } = join('a');
  assert.deepEqual(ws.sent.find((m) => m.type === 'respawn').p, [7, 0, 7]);
});

test('spawn protection also covers damage dealt by features', (t) => {
  const { room, join, advance } = setup(t);
  const a = join('a');
  const b = join('b');
  room.damage(b.player, 50, a.player, 'rocket', false);
  assert.equal(b.player.hp, 100);
  advance(SPAWN_PROTECTION_MS + 1);
  room.damage(b.player, 50, a.player, 'rocket', false);
  assert.equal(b.player.hp, 50);
});

test('a player who reconnects during a round keeps their score', (t) => {
  const { room, join } = setup(t);
  const a = join('a', 'session-a');
  a.player.kills = 4;
  a.ws.terminate();
  assert.equal(join('a', 'session-a').player.kills, 4);

  room.onSupervisorMessage({ type: 'phase', phase: 'playing', round: 1 });
  assert.equal(join('a', 'session-a').player.kills, 0);
});

test('connections that stop answering are dropped, and slow ones skip snapshots', (t) => {
  const { room, join, advance } = setup(t);
  const dead = join('dead');
  const slow = join('slow');
  slow.ws.bufferedAmount = 10_000_000;
  const before = slow.ws.sent.length;
  advance(5000);
  slow.ws.emit('pong');
  advance(5000);
  assert.deepEqual([...room.players.values()].map((p) => p.name), ['slow']);
  assert.equal(slow.ws.sent.slice(before).filter((m) => m.type === 'snap').length, 0);
  assert.equal(dead.ws.readyState, 3);
});
