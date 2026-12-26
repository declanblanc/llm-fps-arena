// Game server entry. Serves the client, runs the GameRoom over WebSocket (/ws), and talks to the
// supervisor over Node IPC. The supervisor proxies public traffic here and restarts this process on deploy.

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { GameRoom } from './game.js';
import { MAP, MAPS } from '../shared/map.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.GAME_PORT || 4100);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg',
  '.webp': 'image/webp',
  '.jpg': 'image/jpeg',
  '.glb': 'model/gltf-binary',
  '.hdr': 'application/octet-stream',
  '.woff2': 'font/woff2',
};

const server = http.createServer((req, res) => {
  let p;
  try {
    p = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
  } catch {
    p = '\0';
  }
  if (p.includes('\0')) {
    res.writeHead(400);
    res.end('bad request');
    return;
  }
  if (p === '/health') {
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end('ok');
    return;
  }
  const isPage = p === '/play' || p === '/play/';
  if (isPage) p = '/client/index.html';
  if (!p.startsWith('/client/') && !p.startsWith('/shared/')) {
    res.writeHead(404);
    res.end('not found');
    return;
  }
  const file = path.join(ROOT, path.normalize(p));
  if (!file.startsWith(ROOT + path.sep)) {
    res.writeHead(403);
    res.end();
    return;
  }
  const notFound = () => {
    res.writeHead(404);
    res.end('not found');
  };
  fs.stat(file, (err, stat) => {
    if (err || !stat.isFile()) return notFound();
    // Assets are megabytes and the page reloads every round, so let browsers keep them and only ask if they changed.
    // Code is never cached: it's different after every deploy.
    const headers = { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' };
    if (p.startsWith('/client/assets/')) {
      headers['Cache-Control'] = 'no-cache';
      headers.ETag = `"${stat.size.toString(36)}-${Math.floor(stat.mtimeMs).toString(36)}"`;
      if (req.headers['if-none-match'] === headers.ETag) {
        res.writeHead(304, headers);
        res.end();
        return;
      }
    }
    fs.readFile(file, (readErr, data) => {
      if (readErr) return notFound();
      res.writeHead(200, headers);
      // The page has to load the same map as the server, see shared/map.js
      res.end(isPage ? String(data).replace('<head>', `<head><script>ARENA_MAP = ${JSON.stringify(MAP.id)}</script>`) : data);
    });
  });
});

const room = new GameRoom({ sendToSupervisor: (msg) => process.send?.(msg) });
const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 16 * 1024 });
wss.on('connection', (ws) => room.addClient(ws));

process.on('message', (msg) => room.onSupervisorMessage(msg));
process.on('disconnect', () => process.exit(0));

server.listen(PORT, '127.0.0.1', () => {
  console.log(`[game] listening on 127.0.0.1:${PORT}`);
  process.send?.({ type: 'ready', map: MAP.id, maps: MAPS.map(({ id, name, about }) => ({ id, name, about })) });
});
