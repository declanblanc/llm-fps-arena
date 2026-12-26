// Optional shared password (ARENA_PASSWORD) in front of everything the supervisor serves, WebSockets included.
// A correct password sets a cookie derived from it, so changing the password signs everyone out.

import crypto from 'node:crypto';
import { log } from './log.js';

const COOKIE = 'arena_auth';
const LOGIN_PATH = '/__login';
const MAX_FAILS = 10; // wrong guesses per address per window
const FAIL_WINDOW_MS = 10 * 60 * 1000;

const password = process.env.ARENA_PASSWORD || '';
delete process.env.ARENA_PASSWORD; // child processes (AI-written game server, agent CLI) inherit our env

const sha = (s) => crypto.createHash('sha256').update(s).digest();
const same = (a, b) => crypto.timingSafeEqual(sha(a), sha(b));
const token = password ? crypto.scryptSync(password, 'llm-arena-cookie', 32).toString('hex') : '';
const fails = new Map(); // address -> { count, resetAt }

export const authEnabled = !!password;

// cloudflared connects from this machine and reports the real visitor in a header; nobody else's header is trusted.
function addressOf(req) {
  const remote = req.socket.remoteAddress || '';
  const local = /^(::1|(::ffff:)?127\.)/.test(remote);
  return (local && req.headers['cf-connecting-ip']) || remote;
}

function isLockedOut(address) {
  const now = Date.now();
  for (const [key, f] of fails) if (f.resetAt <= now) fails.delete(key);
  return (fails.get(address)?.count ?? 0) >= MAX_FAILS;
}

function recordFail(address) {
  const f = fails.get(address) ?? { count: 0, resetAt: Date.now() + FAIL_WINDOW_MS };
  f.count++;
  fails.set(address, f);
  log('auth', `wrong password from ${address} (${f.count}/${MAX_FAILS})${f.count >= MAX_FAILS ? ', locked out for up to 10 minutes' : ''}`);
}

// True if the request may proceed. Also removes our cookie so it never reaches the game server.
export function isAuthed(req) {
  if (!password) return true;
  let ok = false;
  const rest = [];
  for (const part of (req.headers.cookie || '').split(';')) {
    const c = part.trim();
    if (c.startsWith(`${COOKIE}=`)) ok ||= same(c.slice(COOKIE.length + 1), token);
    else if (c) rest.push(c);
  }
  if (rest.length) req.headers.cookie = rest.join('; ');
  else delete req.headers.cookie;
  return ok;
}

function sendLogin(res, status, error = '') {
  res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex"><title>LLM Arena</title><style>
body{margin:0;background:#12151c;color:#fff;font:16px system-ui,sans-serif;display:grid;place-items:center;height:100vh}
form{display:grid;gap:12px;width:260px}h1{margin:0;font-size:26px}p{margin:0;color:#ff8a80}
input,button{font:inherit;padding:10px;border-radius:6px;border:1px solid #3a4152;background:#1c212c;color:#fff}
button{background:#ff9f1c;color:#12151c;border:0;font-weight:700;cursor:pointer}</style></head><body>
<form method="post" action="${LOGIN_PATH}" target="_top"><h1>LLM Arena</h1>${error ? `<p role="alert">${error}</p>` : ''}
<input type="password" name="password" aria-label="Password" placeholder="Password" autocomplete="current-password" required autofocus>
<button>Enter</button></form></body></html>`);
}

// Answers a request that isn't signed in: the login form, or the form being submitted.
export function handleLogin(req, res) {
  if (req.method !== 'POST' || req.url !== LOGIN_PATH) {
    req.resume();
    return sendLogin(res, 401);
  }
  let body = '';
  req.setEncoding('utf8');
  req.on('data', (d) => {
    body += d;
    if (body.length > 4096) req.destroy();
  });
  req.on('end', () => {
    const address = addressOf(req);
    if (isLockedOut(address)) return sendLogin(res, 429, 'Too many wrong passwords. Try again in 10 minutes.');
    if (!same(new URLSearchParams(body).get('password') || '', password)) {
      recordFail(address);
      return sendLogin(res, 401, 'Wrong password.');
    }
    const secure = req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '';
    res.writeHead(303, {
      Location: '/',
      'Set-Cookie': `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000${secure}`,
      'Cache-Control': 'no-store',
    });
    res.end();
  });
}
