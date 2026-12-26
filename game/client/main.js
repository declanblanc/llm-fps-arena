// Client bootstrap: renderer, systems, network message handling, and the frame loop.

import * as THREE from 'three';
import { INTERP_DELAY_MS, RESPAWN_MS } from '../shared/constants.js';
import { WEAPONS, addWeapon } from '../shared/weapons.js';
import { MAP } from '../shared/map.js';
import { buildWorld } from './world.js';
import { Effects } from './effects.js';
import { Avatars } from './avatars.js';
import { BUILDERS } from './gunmodels.js';
import { Hud } from './hud.js';
import { Input } from './input.js';
import { Net } from './net.js';
import { ViewModel } from './viewmodel.js';
import { LocalPlayer } from './player.js';
import { Graphics } from './graphics.js';
import { assetProgress } from './assets.js';
import { sfx } from './audio.js';
import { Hooks } from '../shared/hooks.js';

const canvas = document.getElementById('game');
// Antialiasing, resolution and tone mapping are handled by graphics.js, which draws into its own HDR targets.
const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, stencil: false, powerPreference: 'high-performance' });
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFShadowMap;
renderer.autoClear = false;

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(75, 1, 0.05, 500);
camera.rotation.order = 'YXZ';
scene.add(camera);

const hooks = new Hooks((err, where) => {
  console.error(`[feature] ${where}:`, err);
  reportError(err);
});

const world = buildWorld(scene);
const effects = new Effects(scene);
const avatars = new Avatars(scene);
const hud = new Hud();
const input = new Input(canvas);
const viewmodel = new ViewModel(scene, camera);
const graphics = new Graphics(renderer, scene, camera, viewmodel, world);
const net = new Net((msg) => {
  onMessage(msg);
  hooks.emit(`msg:${msg.type}`, msg);
});
const player = new LocalPlayer({ camera, input, net, effects, avatars, hud, viewmodel, hooks });

let name = null;
try {
  name = localStorage.getItem('arena.name');
} catch {}
name ||= `Player${Math.floor(Math.random() * 1000)}`;

const game = {
  THREE, scene, camera, renderer, world, effects, avatars, hud, input, net, player, viewmodel, graphics, sfx,
  localId: null,
  phase: 'lobby',
  round: 0,
  shared: {},
  on: (event, handler) => hooks.on(event, handler),
  addWeapon(def, buildModel) {
    addWeapon(def);
    if (buildModel) BUILDERS[def.id] = buildModel;
    viewmodel.addGun(def.id);
    player.addWeapon(def.id);
  },
};
window.game = game;

await hooks.load(globalThis.ARENA_FEATURES ?? [], (file) => import(`./features/${file}`), game);

const STREAKS = { 3: 'TRIPLE KILL', 5: 'RAMPAGE', 7: 'UNSTOPPABLE', 10: 'GODLIKE' };

function playerInfo(id) {
  return avatars.latestPlayers().find((p) => p.id === id);
}

function onMessage(msg) {
  switch (msg.type) {
    case 'welcome':
      if (msg.map && msg.map !== MAP.id) return location.reload(); // reconnected to a server that has switched maps
      game.localId = msg.id;
      player.id = msg.id;
      hud.setConnection(true);
      setPhase(msg.phase, msg.round);
      for (const [key, value] of Object.entries(msg.shared ?? {})) setShared(key, value);
      break;
    case 'shared':
      setShared(msg.name, msg.value);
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
      graphics.hurt = Math.min(1, graphics.hurt + msg.dmg / 60);
      sfx.hurt();
      break;
    case 'kill': {
      const meVictim = msg.victim === game.localId;
      const meKiller = msg.killer === game.localId;
      hud.killfeed({ ...msg, isMe: meVictim || meKiller });
      const pos = meVictim ? null : avatars.get(msg.victim)?.p;
      if (pos) effects.deathBurst([pos[0], pos[1] + 1, pos[2]]);
      if (meVictim) {
        player.die();
        hud.setDead(true, msg.killer !== msg.victim ? msg.killerName : '', Date.now() + RESPAWN_MS);
        sfx.death();
      } else if (meKiller) {
        hud.killmarker();
        if (msg.head) sfx.headshotKill();
        else sfx.kill();
        if (STREAKS[msg.streak]) hud.streak(STREAKS[msg.streak]);
        else if (msg.head) hud.streak('HEADSHOT');
      }
      break;
    }
    case 'shot': {
      const def = WEAPONS[msg.weapon];
      const o = avatars.shoot(msg.id) || [msg.origin[0], msg.origin[1] - 0.25, msg.origin[2]];
      for (const end of msg.ends) effects.tracer(o, end, def?.tracerColor);
      if (msg.ends.length) {
        const aim = new THREE.Vector3(...msg.ends[0]).sub(new THREE.Vector3(...o)).normalize().toArray();
        effects.muzzle(o, aim, def?.muzzleScale);
        effects.spray(o, aim, { count: 5, speed: 9, size: 0.03, life: 0.07, gravity: 0 });
      }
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

function setShared(key, value) {
  game.shared[key] = value;
  hooks.emit(`shared:${key}`, value);
}

function setPhase(phase, round) {
  game.phase = phase;
  game.round = round;
  hud.setPhase(phase === 'playing' ? `ROUND ${round}` : 'WARMUP');
}

function resize() {
  const w = innerWidth;
  const h = innerHeight;
  graphics.resize();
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

const sensSlider = document.getElementById('sens-slider');
const sensValue = document.getElementById('sens-value');
sensSlider.value = input.sensitivityScale;
sensValue.textContent = input.sensitivityScale.toFixed(2);
sensSlider.addEventListener('input', () => {
  input.sensitivityScale = Number(sensSlider.value);
  sensValue.textContent = input.sensitivityScale.toFixed(2);
});
sensSlider.addEventListener('change', () => sensSlider.blur()); // so game keys don't move the slider
document.getElementById('sens').addEventListener('click', (e) => e.stopPropagation()); // adjusting isn't "click to play"

input.onLockChange = (locked) => hud.setClickToPlay(!locked);

addEventListener('keydown', (e) => {
  if (e.code === 'F8') {
    e.preventDefault();
    graphics.cycleLevel();
  }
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

graphics.onChange = (level, manual) => hud.system(`Graphics: ${level}${manual ? '' : ' (lowered automatically, F8 to change)'}`);

net.connect(name);

let last = performance.now();
let booted = false;
function frame(t) {
  requestAnimationFrame(frame);
  const rawDt = (t - last) / 1000;
  const dt = Math.min(0.05, rawDt);
  last = t;
  const now = Date.now();

  player.update(dt, now);
  avatars.update(net.serverNow() - INTERP_DELAY_MS, game.localId, dt);
  effects.update(dt);
  hooks.emit('update', dt, now);
  hud.showScoreboard(input.held.has('Tab'), avatars.latestPlayers(), game.localId);
  hud.update(dt);
  input.endFrame();

  graphics.render(dt, now);
  const loaded = assetProgress();
  hud.setLoading(loaded);
  // Judge the frame rate only during play, once loading and light baking are out of the way
  graphics.monitor(rawDt, loaded >= 1 && world.lightmap.done && input.locked);

  if (!booted) {
    booted = true;
    window.__arenaBooted = true;
    if (window.parent !== window) window.parent.postMessage({ type: 'game-booted' }, '*');
  }
}
avatars.prewarm();
graphics.prepare().then(() => {
  last = performance.now();
  requestAnimationFrame(frame);
});
