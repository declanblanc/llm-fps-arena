import assert from 'node:assert/strict';
import http from 'node:http';
import test from 'node:test';
import { startArena } from './arena.js';

const get = (url, headers = {}) =>
  new Promise((resolve, reject) => {
    const { hostname, port } = new URL(url);
    const path = url.slice(`http://${hostname}:${port}`.length);
    http.get({ hostname, port, path, headers }, (res) => {
      const chunks = [];
      res.on('data', (d) => chunks.push(d));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, bytes: Buffer.concat(chunks).length }));
    }).on('error', reject);
  });

test('game files are compressed, revalidated and confined to their folders', async (t) => {
  const arena = await startArena(t);
  const plain = await get(arena.url('/client/main.js'));
  const small = await get(arena.url('/client/main.js'), { 'accept-encoding': 'gzip, br' });
  assert.equal(small.headers['content-encoding'], 'br');
  assert.ok(small.bytes < plain.bytes / 2);

  const again = await get(arena.url('/client/main.js'), { 'if-none-match': small.headers.etag });
  assert.equal(again.status, 304);

  for (const base of [arena.url(''), `http://127.0.0.1:${arena.gamePort}`]) {
    const escaped = await get(`${base}/client/..%2fserver/game.js`);
    assert.ok([403, 404].includes(escaped.status), `${base} answered ${escaped.status}`);
  }
});
