import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import { duration, log } from './log.js';

const DEPARTURE_GRACE_MS = 4000;
const HEARTBEAT_MS = 30000;

const idSalt = crypto.randomBytes(16);
const publicId = (secret) => crypto.createHash('sha256').update(idSalt).update(String(secret || crypto.randomUUID())).digest('hex').slice(0, 24);
export const cleanName = (n) => String(n || '').replace(/[^\w \-.!?]/g, '').trim().slice(0, 20) || 'Player';

export function send(client, msg) {
  if (client.ws.readyState === 1) client.ws.send(JSON.stringify(msg));
}

export class Clients extends EventEmitter {
  constructor() {
    super();
    this.all = new Set();
    this.arrivals = new Map(); // clientId -> when they came, kept through short reconnects
  }

  start() {
    setInterval(() => this.dropDead(), HEARTBEAT_MS);
  }

  players() {
    const seen = new Map();
    for (const c of this.all) if (c.clientId && !seen.has(c.clientId)) seen.set(c.clientId, c);
    return [...seen.values()].sort((a, b) => a.joinedAt - b.joinedAt);
  }

  majority() {
    return Math.floor(this.players().length / 2) + 1;
  }

  broadcast(msg) {
    const data = JSON.stringify(msg);
    for (const c of this.all) if (c.clientId && c.ws.readyState === 1) c.ws.send(data);
  }

  toast(text, kind = 'info') {
    log('toast', text);
    this.broadcast({ type: 'toast', text, kind });
  }

  attach(ws) {
    const client = { ws, clientId: null, name: null, joinedAt: Date.now(), responsive: true };
    this.all.add(client);
    ws.on('pong', () => {
      client.responsive = true;
    });
    ws.on('error', () => {});
    ws.on('message', (raw) => this.receive(client, raw));
    ws.on('close', () => {
      this.all.delete(client);
      this.emit('disconnect', client);
      setTimeout(() => {
        if (this.players().some((p) => p.clientId === client.clientId)) return;
        this.logLeave(client);
        this.emit('leave', client);
      }, DEPARTURE_GRACE_MS);
    });
  }

  receive(client, raw) {
    let msg;
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'hello') {
      client.clientId = publicId(msg.clientId);
      client.name = cleanName(msg.name);
      this.logJoin(client);
      send(client, { type: 'you', clientId: client.clientId });
      this.emit('join', client);
    } else if (client.clientId) {
      this.emit('message', client, msg);
    }
  }

  logJoin({ clientId, name }) {
    if (this.arrivals.has(clientId)) return;
    this.arrivals.set(clientId, Date.now());
    log('player', `${name} joined (${this.players().length} online)`);
  }

  logLeave({ clientId, name }) {
    const arrived = this.arrivals.get(clientId);
    if (!this.arrivals.delete(clientId)) return;
    log('player', `${name} left after ${duration(Date.now() - arrived)} (${this.players().length} online)`);
  }

  rename(client, name) {
    const before = client.name;
    client.name = cleanName(name);
    if (client.name !== before) log('player', `${before} is now called ${client.name}`);
  }

  dropDead() {
    for (const client of this.all) {
      if (!client.responsive) client.ws.terminate();
      client.responsive = false;
      if (client.ws.readyState === 1) client.ws.ping();
    }
  }
}
