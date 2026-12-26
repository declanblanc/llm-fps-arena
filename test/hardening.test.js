import assert from 'node:assert/strict';
import net from 'node:net';
import { describe, test } from 'node:test';
import { connect, sleep, startArena } from './arena.js';

function rawRequest(port, text, { reset = false } = {}) {
  return new Promise((resolve) => {
    const socket = net.connect(port, '127.0.0.1', () => {
      socket.write(text);
      if (reset) setTimeout(() => socket.resetAndDestroy(), 20);
      else setTimeout(() => socket.destroy(), 200);
    });
    socket.on('error', () => {});
    socket.on('data', () => {});
    socket.on('close', resolve);
  });
}

const upgrade = (path) =>
  `GET ${path} HTTP/1.1\r\nHost: x\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n`;
const BAD_FRAME = Buffer.from([0xff, 0xff, 0, 0, 0, 0]);

describe('hardening', { concurrency: true }, () => {
  test('malformed input never takes down the supervisor or the game server', async (t) => {
    const arena = await startArena(t);
    const requests = ['/%', '//', '/__meta/%00', '/client/%'];
    for (const port of [arena.port, arena.gamePort]) {
      for (const p of requests) await rawRequest(port, `GET ${p} HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n`);
    }
    for (const p of ['/__meta/ws', '/ws']) {
      await rawRequest(arena.port, upgrade(p), { reset: true });
      const client = await connect(`ws://127.0.0.1:${arena.port}${p}`);
      client.ws.on('error', () => {});
      client.ws.send('null');
      client.ws._socket.write(BAD_FRAME);
    }
    await sleep(300);

    assert.equal(arena.child.exitCode, null);
    assert.ok(!arena.output().includes('crashed'), arena.output());
    assert.equal((await fetch(arena.url('/play'))).status, 200);
  });

  test('a player named after an object property can be asked for a request', async (t) => {
    const arena = await startArena(t);
    const player = await arena.join('constructor');
    player.send({ type: 'start' });
    const state = await player.waitFor('state', (s) => s.phase === 'prompting', 3000);
    assert.equal(state.prompter.name, 'constructor');
  });
});
