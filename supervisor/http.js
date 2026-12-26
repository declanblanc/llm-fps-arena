import http from 'node:http';
import fsp from 'node:fs/promises';
import path from 'node:path';
import httpProxy from 'http-proxy';
import { WebSocketServer } from 'ws';
import { handleLogin, isAuthed } from './auth.js';
import { config } from './config.js';
import { serveStatic } from './static.js';

const { paths } = config;
const MAX_MESSAGE_BYTES = 64 * 1024;
const THREE_MAX_AGE = 24 * 60 * 60;
const WS_COMPRESSION = { threshold: 1024, zlibDeflateOptions: { level: 1, memLevel: 7 }, serverMaxWindowBits: 13 };
const PRELOAD_FOLDERS = ['client', 'client/features', 'shared', 'shared/features', 'shared/maps'];
const HTML = { 'Content-Type': 'text/html; charset=utf-8' };
const RESTARTING_PAGE = `<!doctype html><body style="margin:0;background:#12151c;color:#fff;font:700 22px Trebuchet MS,sans-serif;display:grid;place-items:center;height:100vh">Game server is restarting…<script>setTimeout(()=>location.reload(),1500)</script></body>`;

const proxy = httpProxy.createProxyServer({ target: `http://127.0.0.1:${config.gamePort}`, ws: true, xfwd: true });
proxy.on('error', (err, req, res) => {
  if (typeof res?.writeHead !== 'function') return res?.destroy?.();
  if (!res.headersSent) res.writeHead(503, HTML);
  res.end(RESTARTING_PAGE);
});

async function preloadLinks() {
  const listings = await Promise.all(PRELOAD_FOLDERS.map((dir) => fsp.readdir(path.join(paths.live, dir)).catch(() => [])));
  const modules = listings.flatMap((names, i) => names.filter((n) => n.endsWith('.js')).map((n) => `/${PRELOAD_FOLDERS[i]}/${n}`));
  return ['/vendor/three/build/three.module.js', '/vendor/three/build/three.core.js', ...modules]
    .map((href) => `<link rel="modulepreload" href="${encodeURI(href)}">`)
    .join('');
}

function servePlay(req, res) {
  const preloads = preloadLinks();
  const upstream = http.get({ host: '127.0.0.1', port: config.gamePort, path: req.url, headers: { accept: 'text/html' } }, (up) => {
    let body = '';
    up.on('error', () => res.destroy());
    up.setEncoding('utf8');
    up.on('data', (d) => (body += d));
    up.on('end', async () => {
      if (up.statusCode !== 200) {
        res.writeHead(up.statusCode === 404 ? 502 : up.statusCode, HTML);
        return res.end(up.statusCode === 404 ? RESTARTING_PAGE : body);
      }
      const guard = '<script src="/__meta/guard.js"></script>';
      const guarded = /<head[^>]*>/i.test(body) ? body.replace(/<head[^>]*>/i, (m) => m + guard) : guard + body;
      const links = await preloads;
      res.writeHead(200, { ...HTML, 'Cache-Control': 'no-store' });
      res.end(guarded.replace(/<\/head>/i, (m) => links + m));
    });
  });
  upstream.on('error', () => {
    res.writeHead(503, HTML);
    res.end(RESTARTING_PAGE);
  });
}

function requestPath(req) {
  try {
    const p = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
    return p.includes('\0') ? null : p;
  } catch {
    return null;
  }
}

function handleRequest(req, res) {
  if (!isAuthed(req)) return handleLogin(req, res);
  if (req.url === '/__login') return res.writeHead(303, { Location: '/' }).end();
  const p = requestPath(req);
  if (p === null) return res.writeHead(400).end('bad request');
  if (p === '/' || p === '/index.html') return serveStatic(req, res, paths.public, 'index.html');
  if (p.startsWith('/__meta/')) return serveStatic(req, res, paths.public, p.slice('/__meta/'.length));
  if (p.startsWith('/vendor/three/')) return serveStatic(req, res, paths.three, p.slice('/vendor/three/'.length), { maxAge: THREE_MAX_AGE });
  if (p === '/play' || p === '/play/') return servePlay(req, res);
  const toGame = () => proxy.web(req, res);
  const [, folder, file] = /^\/(client|shared)\/(.+)/.exec(p) ?? [];
  if (folder) return serveStatic(req, res, path.join(paths.live, folder), file, { onMissing: toGame });
  toGame();
}

export function createServer({ onSocket }) {
  const overlay = new WebSocketServer({ noServer: true, maxPayload: MAX_MESSAGE_BYTES, perMessageDeflate: WS_COMPRESSION });
  const server = http.createServer(handleRequest);
  server.on('upgrade', (req, socket, head) => {
    socket.on('error', () => {});
    if (!isAuthed(req)) return socket.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
    if (req.url.startsWith('/__meta/ws')) overlay.handleUpgrade(req, socket, head, onSocket);
    else proxy.ws(req, socket, head);
  });
  return server;
}
