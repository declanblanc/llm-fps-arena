// Remote players: snapshot buffering, interpolation, blocky character models, name tags, hitboxes.

import * as THREE from 'three';
import { PLAYER } from '../shared/constants.js';
import { WEAPONS } from '../shared/weapons.js';

const BUFFER_SIZE = 30;
const CROUCH_DROP = PLAYER.height - PLAYER.crouchHeight;

function lerpAngle(a, b, t) {
  let d = b - a;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return a + d * t;
}

function nameTag(name, color) {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 64;
  const g = c.getContext('2d');
  g.font = 'bold 34px Trebuchet MS, sans-serif';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.lineWidth = 6;
  g.strokeStyle = 'rgba(0,0,0,0.8)';
  g.strokeText(name, 128, 32);
  g.fillStyle = `#${color.toString(16).padStart(6, '0')}`;
  g.fillText(name, 128, 32);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true }));
  sprite.scale.set(1.8, 0.45, 1);
  return sprite;
}

function buildModel(color) {
  const mats = {
    body: new THREE.MeshLambertMaterial({ color }),
    skin: new THREE.MeshLambertMaterial({ color: 0xf2c6a0 }),
    dark: new THREE.MeshLambertMaterial({ color: 0x2b2b35 }),
    gun: new THREE.MeshLambertMaterial({ color: 0x2b2b35 }),
    eye: new THREE.MeshBasicMaterial({ color: 0x111111 }),
  };
  const root = new THREE.Group();
  const box = (w, h, d, mat) => {
    const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
    m.castShadow = true;
    return m;
  };

  const legs = new THREE.Group();
  legs.position.y = 0.75;
  const legL = box(0.24, 0.75, 0.26, mats.dark);
  legL.geometry.translate(0, -0.375, 0);
  legL.position.x = -0.15;
  const legR = legL.clone();
  legR.position.x = 0.15;
  legs.add(legL, legR);
  root.add(legs);

  const upper = new THREE.Group();
  root.add(upper);
  const torso = box(0.62, 0.55, 0.36, mats.body);
  torso.position.y = 1.025;
  upper.add(torso);

  const head = box(PLAYER.headSize, PLAYER.headSize, PLAYER.headSize, mats.skin);
  head.position.y = PLAYER.height - PLAYER.headSize / 2;
  const eyeL = box(0.08, 0.08, 0.02, mats.eye);
  eyeL.position.set(-0.11, 0.05, -0.26);
  const eyeR = eyeL.clone();
  eyeR.position.x = 0.11;
  head.add(eyeL, eyeR);
  upper.add(head);

  const arms = new THREE.Group();
  arms.position.y = 1.2;
  const armL = box(0.16, 0.16, 0.6, mats.body);
  armL.position.set(-0.24, -0.05, -0.28);
  const armR = armL.clone();
  armR.position.x = 0.24;
  const gun = box(0.12, 0.16, 0.8, mats.gun);
  gun.position.set(0.05, 0.02, -0.6);
  arms.add(armL, armR, gun);
  upper.add(arms);

  return { root, legs, legL, legR, upper, head, arms, gun, mats };
}

export class Avatars {
  constructor(scene) {
    this.scene = scene;
    this.snaps = [];
    this.avatars = new Map();
    this.interpolated = new Map();
  }

  pushSnapshot(snap) {
    this.snaps.push(snap);
    if (this.snaps.length > BUFFER_SIZE) this.snaps.shift();
  }

  latestPlayers() {
    return this.snaps.length ? this.snaps[this.snaps.length - 1].players : [];
  }

  get(id) {
    return this.interpolated.get(id);
  }

  sample(renderTime) {
    const snaps = this.snaps;
    this.interpolated.clear();
    if (!snaps.length) return;
    let a = snaps[0];
    let b = snaps[snaps.length - 1];
    for (let i = 0; i < snaps.length - 1; i++) {
      if (snaps[i].t <= renderTime && snaps[i + 1].t >= renderTime) {
        a = snaps[i];
        b = snaps[i + 1];
        break;
      }
    }
    if (renderTime > b.t) a = b;
    const t = b.t === a.t ? 1 : Math.min(1, Math.max(0, (renderTime - a.t) / (b.t - a.t)));
    const prev = new Map(a.players.map((p) => [p.id, p]));
    for (const pb of b.players) {
      const pa = prev.get(pb.id) || pb;
      const teleported = !pa.alive || Math.hypot(pa.p[0] - pb.p[0], pa.p[1] - pb.p[1], pa.p[2] - pb.p[2]) > 6;
      const k = teleported ? 1 : t;
      this.interpolated.set(pb.id, {
        ...pb,
        p: [0, 1, 2].map((i) => pa.p[i] + (pb.p[i] - pa.p[i]) * k),
        yaw: lerpAngle(pa.yaw, pb.yaw, k),
        pitch: pa.pitch + (pb.pitch - pa.pitch) * k,
      });
    }
  }

  update(renderTime, localId, dt) {
    this.sample(renderTime);
    const seen = new Set();
    for (const s of this.interpolated.values()) {
      if (s.id === localId) continue;
      seen.add(s.id);
      let av = this.avatars.get(s.id);
      if (!av || av.color !== s.color || av.name !== s.name) {
        if (av) this.remove(s.id);
        av = { ...buildModel(s.color), color: s.color, name: s.name, phase: 0, flash: 0 };
        av.tag = nameTag(s.name, s.color);
        av.tag.position.y = PLAYER.height + 0.4;
        av.root.add(av.tag);
        this.scene.add(av.root);
        this.avatars.set(s.id, av);
      }
      av.root.visible = s.alive;
      av.root.position.set(s.p[0], s.p[1], s.p[2]);
      av.root.rotation.y = s.yaw;
      av.arms.rotation.x = s.pitch;
      av.head.rotation.x = s.pitch * 0.5;
      av.upper.position.y = s.c ? -CROUCH_DROP : 0;
      av.legs.scale.y = s.c ? 0.25 : 1;
      av.tag.position.y = (s.c ? PLAYER.crouchHeight : PLAYER.height) + 0.4;
      const speed = s.v ? Math.hypot(s.v[0], s.v[2]) : 0;
      av.phase += speed * dt * 1.6;
      const swing = Math.sin(av.phase) * 0.7 * Math.min(speed / 7, 1);
      av.legL.rotation.x = swing;
      av.legR.rotation.x = -swing;
      const weapon = WEAPONS[s.w];
      if (weapon && av.weaponId !== s.w) {
        av.weaponId = s.w;
        av.mats.gun.color.setHex(weapon.color);
      }
      av.flash = Math.max(0, av.flash - dt);
      const emissive = av.flash > 0 ? 0xff2222 : 0x000000;
      av.mats.body.emissive.setHex(emissive);
      av.mats.skin.emissive.setHex(emissive);
      const ghost = s.prot && Math.floor(renderTime / 120) % 2 === 0;
      for (const m of Object.values(av.mats)) {
        m.transparent = !!s.prot;
        m.opacity = ghost ? 0.35 : 1;
      }
    }
    for (const id of [...this.avatars.keys()]) if (!seen.has(id)) this.remove(id);
  }

  flash(id) {
    const av = this.avatars.get(id);
    if (av) av.flash = 0.12;
  }

  remove(id) {
    const av = this.avatars.get(id);
    if (!av) return;
    this.scene.remove(av.root);
    av.root.traverse((o) => {
      o.geometry?.dispose();
      o.material?.map?.dispose();
      o.material?.dispose();
    });
    this.avatars.delete(id);
  }

  // World-space hitboxes for living remote players, as rendered (what the shooter sees).
  hitboxes(localId) {
    const out = [];
    for (const s of this.interpolated.values()) {
      if (s.id === localId || !s.alive) continue;
      const h = s.c ? PLAYER.crouchHeight : PLAYER.height;
      const r = PLAYER.radius;
      const hs = PLAYER.headSize / 2;
      const [x, y, z] = s.p;
      out.push({
        id: s.id,
        body: { min: [x - r, y, z - r], max: [x + r, y + h - PLAYER.headSize, z + r] },
        head: { min: [x - hs, y + h - PLAYER.headSize, z - hs], max: [x + hs, y + h, z + hs] },
      });
    }
    return out;
  }
}
