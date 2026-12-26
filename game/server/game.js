// Authoritative game state: players, health, damage, kills, respawns. Movement and hit detection are
// client-side (it's a game among friends); the server validates loosely and owns health/score.

import { SERVER_TICK_HZ, RESPAWN_MS, SPAWN_PROTECTION_MS, PLAYER, MOVE, COLORS } from '../shared/constants.js';
import { Hooks } from '../shared/hooks.js';
import { MAP } from '../shared/map.js';
import { addWeapon, weaponById, LOADOUT } from '../shared/weapons.js';

const finite = (n) => typeof n === 'number' && Number.isFinite(n);
const vec3 = (a) => Array.isArray(a) && a.length === 3 && a.every(finite);

const HEARTBEAT_MS = 5000;
const MAX_BUFFERED_BYTES = 64 * 1024;
const REJOIN_MS = 60000;
const SHOT_JITTER_MS = 300;
const ALONE_SNAPSHOT_EVERY = 6;
const MESSAGE_LIMITS = { chat: { perSecond: 2, burst: 5 }, fx: { perSecond: 60, burst: 120 } };
const FEATURE_MESSAGE_LIMIT = { perSecond: 60, burst: 120 };
const CORE_MESSAGES = new Set(['hello', 'state', 'shoot', 'chat', 'fx', 'ping']);

export class GameRoom {
  constructor({ sendToSupervisor }) {
    this.sendToSupervisor = sendToSupervisor;
    this.players = new Map();
    this.nextId = 1;
    this.phase = 'lobby';
    this.round = 0;
    this.colorIndex = 0;
    this.hooks = new Hooks((err, where) => console.error(`[feature] ${where}:`, err));
    this.shared = {};
    this.departed = new Map();
    this.ticks = 0;
    this.interval = setInterval(() => this.tick(), 1000 / SERVER_TICK_HZ);
    this.heartbeat = setInterval(() => this.dropDeadConnections(), HEARTBEAT_MS);
  }

  on(event, handler) {
    this.hooks.on(event, handler);
  }

  after(ms, run) {
    return this.hooks.after(ms, run);
  }

  share(name, value) {
    this.shared[name] = value;
    this.broadcast({ type: 'shared', name, value });
  }

  addWeapon(def) {
    addWeapon(def);
  }

  addBot(name) {
    const bot = this.addPlayer({ name, bot: true, joined: true });
    this.broadcast({ type: 'join', id: bot.id, name });
    this.hooks.emit('join', bot);
    this.respawn(bot);
    return bot;
  }

  removePlayer(p) {
    if (!this.players.delete(p.id) || !p.joined) return;
    this.broadcast({ type: 'leave', id: p.id, name: p.name });
    this.hooks.emit('leave', p);
  }

  addPlayer(fields) {
    const id = this.nextId++;
    const player = {
      id,
      ws: null,
      bot: false,
      name: `Player${id}`,
      color: COLORS[this.colorIndex++ % COLORS.length],
      pos: [0, 0, 0],
      vel: [0, 0, 0],
      yaw: 0,
      pitch: 0,
      crouch: false,
      weapon: LOADOUT[0],
      hp: PLAYER.maxHealth,
      alive: false,
      joined: false,
      kills: 0,
      deaths: 0,
      streak: 0,
      session: null,
      responsive: true,
      buckets: {},
      regenAt: 0,
      respawnAt: 0,
      spawnProtectUntil: 0,
      ...fields,
    };
    this.players.set(id, player);
    return player;
  }

  addClient(ws) {
    const player = this.addPlayer({ ws });
    ws.on('error', () => {});
    ws.on('pong', () => {
      player.responsive = true;
    });
    ws.on('message', (raw) => {
      let msg;
      try {
        msg = JSON.parse(raw);
      } catch {
        return;
      }
      if (!msg || typeof msg !== 'object') return;
      try {
        this.handle(player, msg);
      } catch (err) {
        console.error('[game] error handling message', msg?.type, err);
      }
    });
    ws.on('close', () => {
      if (player.session) {
        const { kills, deaths, streak } = player;
        this.departed.set(player.session, { kills, deaths, streak, until: Date.now() + REJOIN_MS });
      }
      this.removePlayer(player);
    });
  }

  dropDeadConnections() {
    for (const p of this.players.values()) {
      if (!p.ws) continue;
      if (!p.responsive) p.ws.terminate();
      p.responsive = false;
      if (p.ws.readyState === 1) p.ws.ping();
    }
    const now = Date.now();
    for (const [session, stats] of this.departed) if (stats.until < now) this.departed.delete(session);
  }

  restoreStats(p, session) {
    if (typeof session !== 'string' || !session) return;
    p.session = session.slice(0, 64);
    const stats = this.departed.get(p.session);
    if (!stats || stats.until < Date.now()) return;
    this.departed.delete(p.session);
    p.kills = stats.kills;
    p.deaths = stats.deaths;
    p.streak = stats.streak;
  }

  allow(p, action, perSecond, burst) {
    const now = Date.now();
    const bucket = (p.buckets[action] ||= { tokens: burst, at: now });
    bucket.tokens = Math.min(burst, bucket.tokens + ((now - bucket.at) / 1000) * perSecond);
    bucket.at = now;
    if (bucket.tokens < 1) return false;
    bucket.tokens--;
    return true;
  }

  handle(p, msg) {
    const custom = !CORE_MESSAGES.has(msg.type);
    const limit = custom ? FEATURE_MESSAGE_LIMIT : MESSAGE_LIMITS[msg.type];
    if (limit && !this.allow(p, custom ? 'feature' : msg.type, limit.perSecond, limit.burst)) return;
    switch (msg.type) {
      case 'hello': {
        if (p.joined) return;
        this.restoreStats(p, msg.session);
        p.name = String(msg.name || p.name).replace(/[^\w \-.!?]/g, '').slice(0, 20) || p.name;
        p.joined = true;
        this.send(p, {
          type: 'welcome',
          id: p.id,
          color: p.color,
          phase: this.phase,
          round: this.round,
          map: MAP.id,
          serverTime: Date.now(),
          shared: this.shared,
        });
        this.broadcast({ type: 'join', id: p.id, name: p.name }, p.id);
        this.hooks.emit('join', p);
        this.respawn(p);
        break;
      }
      case 'state': {
        if (!p.alive || !vec3(msg.p)) return;
        p.pos = msg.p;
        if (vec3(msg.v)) p.vel = msg.v;
        if (finite(msg.yaw)) p.yaw = msg.yaw;
        if (finite(msg.pitch)) p.pitch = msg.pitch;
        p.crouch = !!msg.crouch;
        p.weapon = weaponById(msg.weapon)?.id ?? p.weapon;
        if (p.pos[1] < MOVE.killY) this.kill(p, p, 'fall', false);
        break;
      }
      case 'shoot':
        this.handleShoot(p, msg);
        break;
      case 'chat': {
        const text = String(msg.text || '').slice(0, 140).trim();
        if (text) this.broadcast({ type: 'chat', id: p.id, name: p.name, text });
        break;
      }
      case 'fx':
        // Generic relay for cosmetic events (emotes, sounds, etc.)
        this.broadcast({ ...msg, from: p.id }, p.id);
        break;
      case 'ping':
        this.send(p, { type: 'pong', t: msg.t, serverTime: Date.now() });
        break;
      default:
        if (p.joined) this.hooks.emit(`msg:${msg.type}`, p, msg);
    }
  }

  handleShoot(p, msg) {
    const weapon = weaponById(msg.weapon);
    if (!p.alive || !weapon || !vec3(msg.origin)) return;
    const burst = 1 + SHOT_JITTER_MS / weapon.fireIntervalMs;
    if (!this.allow(p, `shoot:${weapon.id}`, 1050 / weapon.fireIntervalMs, burst)) return;
    p.spawnProtectUntil = 0;

    const ends = Array.isArray(msg.ends) ? msg.ends.filter(vec3).slice(0, weapon.pellets) : [];
    this.broadcast({ type: 'shot', id: p.id, weapon: weapon.id, origin: msg.origin, ends }, p.id);

    const hits = Array.isArray(msg.hits) ? msg.hits.slice(0, weapon.pellets) : [];
    for (const hit of hits) {
      const target = this.players.get(hit?.id);
      if (!target || target === p || !target.alive) continue;
      const dmg = Math.round(weapon.damage * (hit.head ? weapon.headshotMult : 1));
      this.damage(target, dmg, p, weapon.id, !!hit.head);
    }
  }

  damage(target, amount, attacker, weaponId, head) {
    if (!target.alive) return;
    if (attacker && attacker !== target && Date.now() < target.spawnProtectUntil) return;
    const hit = { target, attacker, weapon: weaponId, head, amount };
    this.hooks.emit('damage', hit);
    amount = hit.amount;
    if (!(amount > 0) || !target.alive) return;
    target.hp = Math.max(0, target.hp - amount);
    target.regenAt = Date.now() + PLAYER.regenDelayMs;
    const killed = target.hp <= 0;
    if (attacker && attacker !== target) {
      this.send(attacker, { type: 'hit', target: target.id, dmg: amount, head, killed });
    }
    this.send(target, { type: 'damaged', by: attacker?.id ?? null, dmg: amount, from: attacker?.pos ?? null });
    if (killed) this.kill(target, attacker, weaponId, head);
  }

  kill(victim, killer, weaponId, head) {
    if (!victim.alive) return;
    victim.alive = false;
    victim.hp = 0;
    victim.deaths++;
    victim.streak = 0;
    victim.respawnAt = Date.now() + RESPAWN_MS;
    let heal = 0;
    if (killer && killer !== victim) {
      killer.kills++;
      killer.streak++;
      if (killer.alive) {
        const before = killer.hp;
        killer.hp = Math.min(PLAYER.maxHealth, killer.hp + PLAYER.killHeal);
        heal = Math.round(killer.hp - before);
      }
    }
    this.broadcast({
      type: 'kill',
      killer: killer?.id ?? null,
      killerName: killer?.name ?? '',
      victim: victim.id,
      victimName: victim.name,
      weapon: weaponId,
      head,
      streak: killer?.streak ?? 0,
      heal,
    });
    this.hooks.emit('kill', { victim, killer, weapon: weaponId, head });
  }

  respawn(p) {
    p.pos = this.pickSpawn(p);
    p.vel = [0, 0, 0];
    p.hp = PLAYER.maxHealth;
    p.alive = true;
    p.spawnProtectUntil = Date.now() + SPAWN_PROTECTION_MS;
    this.hooks.emit('spawn', p);
    this.send(p, { type: 'respawn', p: p.pos, yaw: Math.atan2(p.pos[0], p.pos[2]) });
  }

  // Spawn point farthest from the nearest living enemy
  pickSpawn(p) {
    const enemies = [...this.players.values()].filter((o) => o !== p && o.alive);
    let best = MAP.spawns[Math.floor(Math.random() * MAP.spawns.length)];
    if (!enemies.length) return [...best];
    let bestScore = -1;
    for (const s of MAP.spawns) {
      const nearest = Math.min(...enemies.map((e) => Math.hypot(e.pos[0] - s[0], e.pos[2] - s[2])));
      const score = nearest + Math.random() * 6;
      if (score > bestScore) {
        bestScore = score;
        best = s;
      }
    }
    return [...best];
  }

  tick() {
    const now = Date.now();
    this.hooks.emit('tick', 1 / SERVER_TICK_HZ, now);
    const list = [];
    for (const p of this.players.values()) {
      if (!p.joined) continue;
      if (!p.alive && now >= p.respawnAt) this.respawn(p);
      if (p.alive && p.hp < PLAYER.maxHealth && now >= p.regenAt) {
        p.hp = Math.min(PLAYER.maxHealth, p.hp + PLAYER.regenPerSecond / SERVER_TICK_HZ);
      }
      list.push({
        id: p.id,
        name: p.name,
        color: p.color,
        p: p.pos,
        v: p.vel,
        yaw: p.yaw,
        pitch: p.pitch,
        c: p.crouch,
        w: p.weapon,
        hp: Math.ceil(p.hp),
        alive: p.alive,
        k: p.kills,
        d: p.deaths,
        prot: now < p.spawnProtectUntil,
      });
    }
    this.ticks++;
    if (!list.length || (list.length === 1 && this.ticks % ALONE_SNAPSHOT_EVERY)) return;
    const snapshot = JSON.stringify({ type: 'snap', t: now, players: list });
    for (const p of this.players.values()) {
      if (p.ws?.readyState === 1 && p.ws.bufferedAmount < MAX_BUFFERED_BYTES) p.ws.send(snapshot);
    }
  }

  onSupervisorMessage(msg) {
    if (msg?.type !== 'phase') return;
    const prev = this.phase;
    this.phase = msg.phase;
    this.round = msg.round;
    if (msg.phase === 'playing' && prev !== 'playing') {
      this.departed.clear();
      for (const p of this.players.values()) {
        p.kills = 0;
        p.deaths = 0;
        p.streak = 0;
        if (p.joined) this.respawn(p);
      }
    }
    if (prev === 'playing' && msg.phase !== 'playing') {
      const scores = [...this.players.values()]
        .filter((p) => p.joined && !p.bot)
        .map((p) => ({ name: p.name, kills: p.kills, deaths: p.deaths }))
        .sort((a, b) => b.kills - a.kills || a.deaths - b.deaths);
      this.sendToSupervisor({ type: 'roundResults', round: this.round, scores });
    }
    this.broadcast({ type: 'phase', phase: this.phase, round: this.round });
    this.hooks.emit('phase', this.phase, prev);
  }

  send(p, msg) {
    if (p.ws?.readyState === 1) p.ws.send(JSON.stringify(msg));
  }

  broadcast(msg, exceptId) {
    const data = JSON.stringify(msg);
    for (const p of this.players.values()) {
      if (p.id !== exceptId && p.ws?.readyState === 1) p.ws.send(data);
    }
  }
}
