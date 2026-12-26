// The local player: mouse look, movement (shared physics), weapons, client-side hit detection.

import * as THREE from 'three';
import { CLIENT_SEND_HZ, PLAYER } from '../shared/constants.js';
import { createMoveState, stepPlayer, eyeHeight } from '../shared/physics.js';
import { raycastBoxes, rayBox, pointAlong } from '../shared/raycast.js';
import { WEAPONS, LOADOUT } from '../shared/weapons.js';
import { MAP } from '../shared/map.js';
import { sfx } from './audio.js';

const r3 = (v) => v.map((n) => Math.round(n * 1000) / 1000);
const BASE_FOV = 75;

export class LocalPlayer {
  constructor({ camera, input, net, effects, avatars, hud, viewmodel, hooks }) {
    Object.assign(this, { camera, input, net, effects, avatars, hud, viewmodel, hooks });
    this.id = null;
    this.alive = false;
    this.hp = PLAYER.maxHealth;
    this.move = createMoveState([0, 2, 0]);
    this.yaw = 0;
    this.pitch = 0;
    this.loadout = [...LOADOUT];
    this.weapon = this.loadout[0];
    this.ammo = {};
    this.refillAmmo();
    this.reloadStart = 0;
    this.reloadEnd = 0;
    this.nextFireAt = 0;
    this.ads = 0;
    this.eye = PLAYER.eyeHeight;
    this.lastSend = 0;
    this.stepDist = 0;
    this.viewmodel.setWeapon(this.weapon);
  }

  addWeapon(id) {
    this.loadout.push(id);
    this.ammo[id] = WEAPONS[id].magSize;
  }

  refillAmmo() {
    for (const id of this.loadout) this.ammo[id] = WEAPONS[id].magSize;
  }

  respawn(pos, yaw = 0) {
    this.move = createMoveState(pos);
    this.yaw = yaw;
    this.pitch = 0;
    this.alive = true;
    this.hp = PLAYER.maxHealth;
    this.refillAmmo();
    this.reloadEnd = 0;
    this.nextFireAt = Date.now() + 200;
  }

  die() {
    this.alive = false;
    this.ads = 0;
  }

  get def() {
    return WEAPONS[this.weapon];
  }

  get reloading() {
    return this.reloadEnd > 0;
  }

  switchWeapon(id) {
    if (id === this.weapon || !WEAPONS[id]) return;
    this.weapon = id;
    this.reloadEnd = 0;
    this.nextFireAt = Math.max(this.nextFireAt, Date.now() + 250);
    this.viewmodel.setWeapon(id);
  }

  startReload(now) {
    if (this.reloading || this.ammo[this.weapon] >= this.def.magSize) return;
    this.reloadStart = now;
    this.reloadEnd = now + this.def.reloadMs;
    sfx.reload();
  }

  horizontalSpeed() {
    return Math.hypot(this.move.vel[0], this.move.vel[2]);
  }

  currentSpread() {
    const def = this.def;
    const moving = !this.move.onGround || this.horizontalSpeed() > 1.5;
    const base = def.spread + (def.adsSpread - def.spread) * this.ads;
    return base * (moving ? def.moveSpreadMult : 1);
  }

  update(dt, now) {
    this.frameMs = dt * 1000;
    const input = this.input;
    const active = input.locked && input.enabled;
    const [dx, dy] = input.consumeLook();
    const def = this.def;

    if (this.alive) {
      const zoomScale = this.camera.fov / BASE_FOV;
      this.yaw -= dx * zoomScale;
      this.pitch = Math.max(-1.55, Math.min(1.55, this.pitch - dy * zoomScale));

      const key = (c) => (active && input.isHeld(c) ? 1 : 0);
      const wasGround = this.move.onGround;
      const wasSliding = this.move.slideTime > 0;
      const wish = {
        forward: key('KeyW') - key('KeyS'),
        right: key('KeyD') - key('KeyA'),
        jump: !!key('Space'),
        crouch: !!(key('ShiftLeft') || key('KeyC') || key('ControlLeft')),
        yaw: this.yaw,
      };
      this.hooks.emit('move', wish, this.move, dt);
      stepPlayer(this.move, wish, dt, MAP.boxes);
      if (this.move.slideTime > 0 && !wasSliding) sfx.slide();
      if (wasGround && !this.move.onGround && this.move.vel[1] > 0) sfx.jump();
      if (!wasGround && this.move.onGround) sfx.land();
      if (this.move.onGround) {
        this.stepDist += this.horizontalSpeed() * dt;
        if (this.stepDist > 2.6) {
          this.stepDist = 0;
          sfx.step();
        }
      }

      this.updateWeapons(dt, now, active);
    }

    // Camera
    const targetEye = eyeHeight(this.move);
    this.eye += (targetEye - this.eye) * Math.min(1, dt * 15);
    const pos = this.move.pos;
    this.camera.position.set(pos[0], pos[1] + this.eye, pos[2]);
    this.camera.rotation.set(this.pitch, this.yaw, 0, 'YXZ');
    const fov = BASE_FOV + (def.adsFov - BASE_FOV) * this.ads;
    if (Math.abs(this.camera.fov - fov) > 0.01) {
      this.camera.fov = fov;
      this.camera.updateProjectionMatrix();
    }

    // The rifle comes up to the eye first, then the view through the scope takes over
    const scope = def.scope && this.alive ? Math.max(0, (this.ads - 0.6) / 0.4) : 0;
    this.hud.showScope(scope > 0);
    this.viewmodel.update(dt, {
      speed: this.horizontalSpeed(),
      onGround: this.move.onGround,
      ads: this.ads,
      reload: this.reloading ? Math.min(1, (now - this.reloadStart) / (this.reloadEnd - this.reloadStart)) : null,
      lookDX: dx,
      lookDY: dy,
      scope,
      hidden: scope > 0 || !this.alive,
    });
    this.hud.setAmmo(this.weapon, this.ammo[this.weapon], this.reloading);
    this.hud.setWeaponSlots(this.loadout, this.weapon);
    this.hud.setCrosshairFade(def.scope ? 0 : this.ads);
    this.hud.setCrosshairSpread(4 + this.currentSpread() * 500);

    // Keep a fixed send schedule with 2 ms of slack. Checking `now - lastSend >= 33.3` against whole-ms
    // timestamps missed the send on alternate 60 fps frames (~22 sends/s), so this player stuttered for others.
    const sendInterval = 1000 / CLIENT_SEND_HZ;
    if (this.alive && now - this.lastSend >= sendInterval - 2) {
      this.lastSend = now - this.lastSend > sendInterval * 2 ? now : this.lastSend + sendInterval;
      this.net.send({
        type: 'state',
        p: r3(this.move.pos),
        v: r3(this.move.vel),
        yaw: Math.round(this.yaw * 1000) / 1000,
        pitch: Math.round(this.pitch * 1000) / 1000,
        crouch: this.move.crouching,
        weapon: this.weapon,
      });
    }
  }

  updateWeapons(dt, now, active) {
    const input = this.input;
    if (active) {
      for (const id of this.loadout) {
        if (input.wasPressed(`Digit${WEAPONS[id].key}`)) this.switchWeapon(id);
      }
      const wheel = input.wasPressed('WheelDown') ? 1 : input.wasPressed('WheelUp') ? -1 : 0;
      if (wheel) {
        const i = this.loadout.indexOf(this.weapon);
        this.switchWeapon(this.loadout[(i + wheel + this.loadout.length) % this.loadout.length]);
      }
    }

    if (this.reloading && now >= this.reloadEnd) {
      this.ammo[this.weapon] = this.def.magSize;
      this.reloadEnd = 0;
    }
    if (active && input.wasPressed('KeyR')) this.startReload(now);

    const def = this.def;
    const wantAds = active && input.isHeld('Mouse2') && !this.reloading;
    this.ads = Math.max(0, Math.min(1, this.ads + (wantAds ? 8 : -8) * dt));

    const trigger = active && input.isHeld('Mouse0') && (def.auto || input.wasPressed('Mouse0'));
    if (trigger && now >= this.nextFireAt && !this.reloading) {
      if (this.ammo[this.weapon] > 0) this.fire(def, now);
      else {
        if (input.wasPressed('Mouse0')) sfx.empty();
        this.startReload(now);
      }
    }
  }

  fire(def, now) {
    this.ammo[def.id]--;
    const overshoot = Math.min(now - this.nextFireAt, this.frameMs, def.fireIntervalMs);
    this.nextFireAt = now + def.fireIntervalMs - overshoot;

    const cam = this.camera;
    cam.updateMatrixWorld();
    const origin = [cam.position.x, cam.position.y, cam.position.z];
    const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(cam.quaternion);
    const right = new THREE.Vector3(1, 0, 0).applyQuaternion(cam.quaternion);
    const up = new THREE.Vector3(0, 1, 0).applyQuaternion(cam.quaternion);
    const muzzle = this.viewmodel.toWorld(this.viewmodel.parts.muzzle);
    const shot = { weapon: def, origin, dir: fwd.toArray(), muzzle: muzzle.toArray(), handled: false };
    this.hooks.emit('fire', shot);
    if (!shot.handled) this.fireBullets(def, origin, muzzle, fwd, right, up);

    const recoil = def.recoil * (1 - this.ads * 0.4);
    this.pitch = Math.min(1.55, this.pitch + recoil);
    this.yaw += (Math.random() - 0.5) * recoil * 0.4;
    this.viewmodel.kick(def.recoil);
    this.effects.muzzle(muzzle.toArray(), fwd.toArray(), def.muzzleScale);
    this.effects.casing(
      this.viewmodel.toWorld(this.viewmodel.parts.eject),
      right.multiplyScalar(2 + Math.random()).addScaledVector(up, 1.5 + Math.random()).addScaledVector(fwd, -0.3),
      def.casingScale,
    );
    sfx.shoot(def.id);
  }

  fireBullets(def, origin, muzzle, fwd, right, up) {
    const hitboxes = this.avatars.hitboxes(this.id);
    const spread = this.currentSpread();
    const ends = [];
    const hits = [];

    for (let i = 0; i < def.pellets; i++) {
      const a = Math.random() * Math.PI * 2;
      const r = spread * Math.sqrt(Math.random());
      const dirV = fwd.clone()
        .addScaledVector(right, Math.cos(a) * r)
        .addScaledVector(up, Math.sin(a) * r)
        .normalize();
      const dir = [dirV.x, dirV.y, dirV.z];

      const wall = raycastBoxes(origin, dir, MAP.boxes, def.range);
      let best = wall ? { dist: wall.dist, normal: wall.normal, color: wall.box.color, surface: wall.box.tex } : null;
      for (const hb of hitboxes) {
        const limit = best ? best.dist : def.range;
        const head = rayBox(origin, dir, hb.head.min, hb.head.max, limit);
        const body = rayBox(origin, dir, hb.body.min, hb.body.max, limit);
        if (head && (!body || head.dist <= body.dist)) best = { dist: head.dist, player: hb.id, head: true };
        else if (body) best = { dist: body.dist, player: hb.id, head: false };
      }

      const end = pointAlong(origin, dir, best ? best.dist : def.range);
      ends.push(r3(end));
      this.effects.tracer([muzzle.x, muzzle.y, muzzle.z], end, def.tracerColor);
      if (best?.player) {
        hits.push({ id: best.player, head: best.head });
        this.effects.blood(end, best.head);
      } else if (best) {
        this.effects.impact(end, best.normal, best.color, best.surface);
      }
    }

    this.net.send({ type: 'shoot', weapon: def.id, origin: r3(origin), ends, hits });
  }
}
