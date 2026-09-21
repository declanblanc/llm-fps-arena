// Client bootstrap: renderer, systems, network message handling, and the frame loop.

import * as THREE from 'three';
import { INTERP_DELAY_MS, RESPAWN_MS } from '../shared/constants.js';
import { WEAPONS } from '../shared/weapons.js';
import { buildWorld } from './world.js';
import { Effects } from './effects.js';
import { Avatars } from './avatars.js';
import { Hud } from './hud.js';
import { Input } from './input.js';
import { Net } from './net.js';
import { ViewModel } from './viewmodel.js';
import { LocalPlayer } from './player.js';
import { sfx } from './audio.js';

const canvas = document.getElementById('game');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
// Render at CSS pixel resolution. Up to 1.5x on high-DPI screens meant up to 2.25x the pixels (plus MSAA) for a
// blocky art style that barely benefits.
renderer.setPixelRatio(Math.min(devicePixelRatio, 1));
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFShadowMap;
renderer.autoClear = false;

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(75, 1, 0.05, 500);
camera.rotation.order = 'YXZ';
scene.add(camera);

const world = buildWorld(scene);
const effects = new Effects(scene);
const avatars = new Avatars(scene);
const hud = new Hud();
const input = new Input(canvas);
const viewmodel = new ViewModel();
const net = new Net(onMessage);
const player = new LocalPlayer({ camera, input, net, effects, avatars, hud, viewmodel });

let name = null;
try {
  name = localStorage.getItem('arena.name');
} catch {}
name ||= `Player${Math.floor(Math.random() * 1000)}`;

// Global handle for debugging and for new features to plug into.
// hooks.update: (dt, now) => void each frame. hooks.message: (msg) => void for every server message.
const game = {
  THREE, scene, camera, renderer, world, effects, avatars, hud, input, net, player, viewmodel, sfx,
  localId: null,
  phase: 'lobby',
  round: 0,
  hooks: { update: [], message: [] },
};
window.game = game;

const STREAKS = { 3: 'TRIPLE KILL', 5: 'RAMPAGE', 7: 'UNSTOPPABLE', 10: 'GODLIKE' };

function playerInfo(id) {
  return avatars.latestPlayers().find((p) => p.id === id);
}

function onMessage(msg) {
  for (const hook of game.hooks.message) hook(msg);
  switch (msg.type) {
    case 'welcome':
      game.localId = msg.id;
      player.id = msg.id;
      hud.setConnection(true);
      setPhase(msg.phase, msg.round);
      break;
    case 'respawn':
      player.respawn(msg.p, msg.yaw);
      hud.setDead(false);
      break;
    case 'snap': {
      avatars.pushSnapshot(msg);
      const me = msg.players.find((p) => p.id === game.localId);
      if (me) {
        player.hp = me.hp;
        hud.setHealth(me.hp);
        hud.setSpawnShield(me.alive && me.prot);
      }
      break;
    }
    case 'hit':
      hud.hitmarker(msg.head);
      sfx.hit(msg.head);
      avatars.flash(msg.target);
      break;
    case 'damaged':
      hud.damageFlash(msg.dmg);
      sfx.hurt();
      break;
    case 'kill': {
      const meVictim = msg.victim === game.localId;
      const meKiller = msg.killer === game.localId;
      hud.killfeed({ ...msg, isMe: meVictim || meKiller });
      const pos = meVictim ? null : avatars.get(msg.victim)?.p;
      if (pos) effects.deathBurst([pos[0], pos[1] + 1, pos[2]], playerInfo(msg.victim)?.color ?? 0xffffff);
      if (meVictim) {
        player.die();
        hud.setDead(true, msg.killer !== msg.victim ? msg.killerName : '', Date.now() + RESPAWN_MS);
        sfx.death();
      } else if (meKiller) {
        sfx.kill();
        if (STREAKS[msg.streak]) hud.streak(STREAKS[msg.streak]);
        else if (msg.head) hud.streak('HEADSHOT');
      }
      break;
    }
    case 'shot': {
      const def = WEAPONS[msg.weapon];
      const o = [msg.origin[0], msg.origin[1] - 0.25, msg.origin[2]];
      for (const end of msg.ends) effects.tracer(o, end, def?.tracerColor);
      const dist = camera.position.distanceTo(new THREE.Vector3(...msg.origin));
      sfx.shoot(msg.weapon, Math.max(0.06, Math.min(1, 1 - dist / 90)));
      break;
    }
    case 'chat':
      hud.chatMessage(msg.name, msg.text, playerInfo(msg.id)?.color);
      break;
    case 'join':
      hud.system(`${msg.name} joined`);
      break;
    case 'leave':
      hud.system(`${msg.name} left`);
      break;
    case 'phase':
      setPhase(msg.phase, msg.round);
      break;
    case '_disconnected':
      hud.setConnection(false);
      break;
  }
}

function setPhase(phase, round) {
  game.phase = phase;
  game.round = round;
  hud.setPhase(phase === 'playing' ? `ROUND ${round}` : 'WARMUP');
}

function resize() {
  const w = innerWidth;
  const h = innerHeight;
  renderer.setSize(w, h, false);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  viewmodel.setAspect(w / h);
}
addEventListener('resize', resize);
resize();

addEventListener('click', () => {
  sfx.unlock();
  if (!input.locked && !hud.chatOpen) input.requestLock();
});
input.onLockChange = (locked) => hud.setClickToPlay(!locked);

addEventListener('keydown', (e) => {
  if (hud.chatOpen || !input.locked) return;
  if (e.code === 'KeyT' || e.code === 'Enter') {
    e.preventDefault();
    input.enabled = false;
    input.held.clear();
    document.exitPointerLock();
    hud.openChat(
      (text) => net.send({ type: 'chat', text }),
      () => {
        input.enabled = true;
        input.requestLock();
      },
    );
  }
});

net.connect(name);

let last = performance.now();
let booted = false;
function frame(t) {
  requestAnimationFrame(frame);
  const dt = Math.min(0.05, (t - last) / 1000);
  last = t;
  const now = Date.now();

  player.update(dt, now);
  avatars.update(net.serverNow() - INTERP_DELAY_MS, game.localId, dt);
  effects.update(dt);
  for (const hook of game.hooks.update) hook(dt, now);
  hud.showScoreboard(input.held.has('Tab'), avatars.latestPlayers(), game.localId);
  hud.update(dt);
  input.endFrame();

  renderer.clear();
  renderer.render(scene, camera);
  renderer.clearDepth();
  renderer.render(viewmodel.scene, viewmodel.camera);

  if (!booted) {
    booted = true;
    window.__arenaBooted = true;
    if (window.parent !== window) window.parent.postMessage({ type: 'game-booted' }, '*');
  }
}
requestAnimationFrame(frame);
