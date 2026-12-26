// Remote players: snapshot buffering, interpolation, soldier models with procedural animation, name tags, hitboxes.
// Legs and arms are solved with two-bone IK every frame, so feet plant while running in any direction and hands stay
// on whatever gun is held. The model fits PLAYER.height; hitboxes are separate and unaffected by animation.

import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { PLAYER } from '../shared/constants.js';
import { WEAPONS } from '../shared/weapons.js';
import { noiseTexture } from './assets.js';
import { buildGun, Parts } from './gunmodels.js';

const BUFFER_SIZE = 30;
const THIGH = 0.45;
const SHIN = 0.43;
const UPPER_ARM = 0.29;
const FOREARM = 0.27;
const DEATH_TIME = 0.35;
const SHADOW_MATERIALS = new Set(['shirt', 'shirt2', 'pants', 'vest', 'boot', 'helmet']);
const GUN_SHADOW_MESHES = 3;

function lerpAngle(a, b, t) {
  let d = b - a;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return a + d * t;
}

function nameTag(name, color) {
  const c = document.createElement('canvas');
  c.width = 512;
  c.height = 96;
  const g = c.getContext('2d');
  g.font = '700 52px "Barlow Condensed", "Arial Narrow", sans-serif';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.shadowColor = 'rgba(0,0,0,0.9)';
  g.shadowBlur = 10;
  g.fillStyle = '#fff';
  g.fillText(name, 256, 40);
  g.fillText(name, 256, 40);
  g.shadowBlur = 4;
  g.fillStyle = `#${color.toString(16).padStart(6, '0')}`;
  g.fillRect(226, 76, 60, 7);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false }));
  sprite.material.color.setScalar(1.9);
  sprite.scale.set(1.5, 0.28, 1);
  sprite.renderOrder = 8;
  return sprite;
}

// Body part geometry is built once and shared by all players. Each bone maps material name -> merged geometry.
let bones = null;
function buildBones() {
  if (bones) return bones;
  const rb = (w, h, d, x, y, z, r = 0.02, rx = 0, rz = 0) => new RoundedBoxGeometry(w, h, d, r >= 0.05 ? 2 : 1, r).rotateX(rx).rotateZ(rz).translate(x, y, z);
  const limb = (len, r0, r1, bulge = 0) => {
    const pts = [new THREE.Vector2(0.001, r0 * 0.75)];
    for (let i = 0; i <= 7; i++) {
      const t = i / 7;
      pts.push(new THREE.Vector2(r0 + (r1 - r0) * t + Math.sin(Math.min(1, t * 1.7) * Math.PI) * bulge, -t * len));
    }
    pts.push(new THREE.Vector2(0.001, -len - r1 * 0.6));
    return new THREE.LatheGeometry(pts.reverse(), 10);
  };
  const ball = (r, x, y, z, sx = 1, sy = 1, sz = 1) => new THREE.SphereGeometry(r, 14, 9).scale(sx, sy, sz).translate(x, y, z);

  const torso = new Parts();
  torso.add('pants', rb(0.33, 0.2, 0.225, 0, -0.03, 0.005, 0.085));
  torso.add('shirt', rb(0.315, 0.3, 0.205, 0, 0.13, 0, 0.09));
  torso.add('shirt', rb(0.385, 0.28, 0.235, 0, 0.33, 0.005, 0.1));
  torso.add('gear', rb(0.35, 0.05, 0.245, 0, 0.045, 0.004, 0.022));
  // Scarf around the neck
  for (const [y, r] of [[0.485, 0.082], [0.515, 0.076], [0.545, 0.066]]) torso.add('scarf', new THREE.TorusGeometry(r, 0.03, 6, 14).rotateX(Math.PI / 2 - 0.12).scale(1, 0.9, 0.95).translate(0, y, 0.004));
  torso.add('vest', rb(0.3, 0.32, 0.07, 0, 0.285, -0.118, 0.03));
  torso.add('vest', rb(0.31, 0.36, 0.075, 0, 0.295, 0.122, 0.03));
  for (const x of [-0.165, 0.165]) torso.add('vest', rb(0.05, 0.17, 0.2, x, 0.2, 0, 0.02));
  for (const x of [-0.105, 0.105]) torso.add('vest', rb(0.07, 0.045, 0.24, x, 0.468, 0, 0.018));
  for (let i = 0; i < 3; i++) {
    torso.add('vest', rb(0.078, 0.125, 0.045, -0.088 + i * 0.088, 0.195, -0.168, 0.012));
    torso.add('gear', rb(0.062, 0.05, 0.028, -0.088 + i * 0.088, 0.265, -0.166, 0.006));
    torso.add('gear', rb(0.012, 0.09, 0.006, -0.088 + i * 0.088, 0.2, -0.192, 0.002));
  }
  torso.add('gear', rb(0.055, 0.1, 0.035, -0.105, 0.37, -0.162, 0.01)); // radio
  torso.add('gear', new THREE.CylinderGeometry(0.004, 0.004, 0.17, 6).translate(-0.122, 0.5, -0.155));
  torso.add('team', rb(0.09, 0.045, 0.012, 0.075, 0.385, -0.153, 0.004));
  torso.add('vest', rb(0.25, 0.29, 0.11, 0, 0.29, 0.205, 0.035)); // backpack
  torso.add('vest', rb(0.19, 0.12, 0.05, 0, 0.22, 0.272, 0.02));
  torso.add('team', rb(0.13, 0.05, 0.012, 0, 0.375, 0.26, 0.004));
  for (const x of [-0.17, 0.16]) torso.add('vest', rb(0.055, 0.12, 0.1, x, -0.005, 0.03, 0.018));
  torso.add('gear', rb(0.05, 0.17, 0.075, 0.2, -0.1, -0.0, 0.015)); // holster

  const head = new Parts();
  head.add('shirt2', ball(0.098, 0, 0.0, -0.006, 0.9, 1.16, 1.05));
  head.add('shirt2', rb(0.11, 0.075, 0.09, 0, -0.075, -0.045, 0.035));
  const shell = new THREE.SphereGeometry(0.133, 20, 9, 0, Math.PI * 2, 0, Math.PI * 0.53).scale(0.93, 1, 1.08);
  head.add('helmet', shell.rotateX(0.08).translate(0, 0.022, 0.008));
  head.add('helmet', new THREE.TorusGeometry(0.128, 0.0075, 5, 20).rotateX(Math.PI / 2 + 0.08).scale(0.95, 1, 1.09).translate(0, 0.012, 0.008));
  for (const x of [-0.122, 0.122]) {
    head.add('gear', rb(0.012, 0.024, 0.13, x, 0.045, 0.008, 0.004)); // side rail
    head.add('gear', new THREE.CylinderGeometry(0.04, 0.043, 0.035, 10).rotateZ(Math.PI / 2).translate(x * 0.86, -0.018, 0.012)); // headset
    head.add('gear', rb(0.008, 0.1, 0.014, x * 0.72, -0.06, -0.03, 0.003, 0.35));
  }
  head.add('gear', rb(0.05, 0.05, 0.03, 0, 0.082, -0.128, 0.008, -0.25)); // NVG mount
  head.add('gear', rb(0.17, 0.064, 0.05, 0, 0.012, -0.095, 0.022)); // goggles
  head.add('visor', rb(0.148, 0.043, 0.03, 0, 0.012, -0.112, 0.014));
  head.add('team', rb(0.03, 0.008, 0.2, 0, 0.152, 0.02, 0.003));

  const thigh = new Parts();
  thigh.add('pants', limb(THIGH, 0.092, 0.062, 0.006));
  thigh.add('pants', rb(0.05, 0.14, 0.12, 0.07, -0.22, 0.01, 0.02));
  const shin = new Parts();
  shin.add('pants', limb(SHIN - 0.09, 0.064, 0.05, 0.012));
  shin.add('gear', rb(0.098, 0.13, 0.055, 0, 0.0, -0.052, 0.022, 0.05)); // knee pad
  shin.add('boot', limb(0.2, 0.058, 0.052).translate(0, -SHIN + 0.2, 0.004));
  const foot = new Parts();
  foot.add('boot', rb(0.096, 0.085, 0.17, 0, -0.012, 0.0, 0.034));
  foot.add('boot', rb(0.094, 0.06, 0.15, 0, -0.03, -0.095, 0.028));
  foot.add('gear', rb(0.104, 0.024, 0.285, 0, -0.063, -0.045, 0.01));

  const upperArm = new Parts();
  upperArm.add('shirt', limb(UPPER_ARM, 0.064, 0.05, 0.006));
  upperArm.add('shirt', ball(0.072, 0, -0.005, 0, 1, 1.05, 1));
  upperArm.add('team', new THREE.CylinderGeometry(0.0655, 0.063, 0.055, 10, 1, true).translate(0, -0.12, 0));
  const forearm = new Parts();
  forearm.add('shirt', limb(FOREARM * 0.72, 0.052, 0.04, 0.004));
  forearm.add('gear', rb(0.07, 0.1, 0.03, 0, -0.03, 0.04, 0.014)); // elbow pad
  forearm.add('boot', limb(0.09, 0.041, 0.037).translate(0, -FOREARM + 0.07, 0));
  const hand = new Parts();
  hand.add('boot', rb(0.07, 0.085, 0.062, 0, -0.012, 0, 0.024));
  hand.add('boot', rb(0.066, 0.035, 0.078, 0, -0.025, -0.014, 0.015));

  bones = { torso, head, thigh, shin, foot, upperArm, forearm, hand };
  for (const [name, parts] of Object.entries(bones)) bones[name] = parts.build(new THREE.Group(), new Proxy({}, { get: (_, k) => k })).children.map((m) => ({ mat: m.material, geometry: m.geometry }));
  return bones;
}

function heldGun(id) {
  const gun = buildGun(id, { low: true });
  const meshes = [];
  gun.traverse((o) => o.isMesh && meshes.push(o));
  meshes.sort((a, b) => b.geometry.attributes.position.count - a.geometry.attributes.position.count);
  meshes.forEach((m, i) => (m.castShadow = i < GUN_SHADOW_MESHES));
  return gun;
}

function buildModel(color) {
  const parts = buildBones();
  const weave = noiseTexture(128, { weave: true });
  const cloth = (c, rough = 0.95) => new THREE.MeshStandardMaterial({ color: c, roughness: rough, map: weave, bumpMap: weave, bumpScale: 0.8 });
  const team = new THREE.Color(color);
  const mats = {
    shirt: cloth(new THREE.Color(0x6d6a58).lerp(team, 0.26)),
    shirt2: cloth(0x2a2b2d),
    pants: cloth(0x55544a),
    scarf: cloth(0x4a4438),
    vest: cloth(0x7a6d52, 0.9),
    boot: cloth(0x2c2723, 0.75),
    gear: new THREE.MeshStandardMaterial({ color: 0x1d1f22, roughness: 0.55, roughnessMap: noiseTexture(256) }),
    helmet: new THREE.MeshStandardMaterial({ color: 0x6a654f, roughness: 0.78, bumpMap: noiseTexture(256), bumpScale: 0.6 }),
    team: new THREE.MeshStandardMaterial({ color, roughness: 0.6, emissive: color, emissiveIntensity: 0.9 }),
    visor: new THREE.MeshStandardMaterial({ color: team.clone().multiplyScalar(0.35), roughness: 0.08, metalness: 0.85, emissive: color, emissiveIntensity: 0.5 }),
  };
  for (const m of Object.values(mats)) m.userData.glow = m.emissive.clone();

  const root = new THREE.Group();
  const body = new THREE.Group(); // falls over on death; root only moves
  root.add(body);
  const bone = (name, parent) => {
    const g = new THREE.Group();
    for (const { mat, geometry } of parts[name]) {
      const m = new THREE.Mesh(geometry, mats[mat]);
      m.castShadow = SHADOW_MATERIALS.has(mat);
      m.receiveShadow = true;
      g.add(m);
    }
    parent.add(g);
    return g;
  };
  const torso = bone('torso', body);
  const head = bone('head', torso);
  const gunMount = new THREE.Group();
  torso.add(gunMount);
  const legs = [-1, 1].map((side) => ({ side, thigh: bone('thigh', body), shin: bone('shin', body), foot: bone('foot', body) }));
  const arms = [-1, 1].map((side) => ({ side, upper: bone('upperArm', torso), fore: bone('forearm', torso), hand: bone('hand', torso) }));
  return { root, body, torso, head, gunMount, legs, arms, mats, guns: {} };
}

// --- IK ------------------------------------------------------------------------------------------------------------

const vA = new THREE.Vector3();
const vB = new THREE.Vector3();
const vC = new THREE.Vector3();
const vD = new THREE.Vector3();
const vX = new THREE.Vector3();
const vY = new THREE.Vector3();
const vZ = new THREE.Vector3();
const joint = new THREE.Vector3();
const basis = new THREE.Matrix4();

// Points a limb (modeled along -y, front toward -z) from a to b.
function aim(obj, a, b, front) {
  obj.position.copy(a);
  vY.copy(a).sub(b).normalize();
  vX.crossVectors(front, vY).negate();
  if (vX.lengthSq() < 1e-6) vX.set(1, 0, 0);
  vX.normalize();
  vZ.crossVectors(vX, vY);
  obj.quaternion.setFromRotationMatrix(basis.makeBasis(vX, vY, vZ));
}

// Finds the elbow/knee position into `joint`; pulls `target` in if it is out of reach.
function solve(origin, target, l1, l2, pole) {
  vD.copy(target).sub(origin);
  const dist = Math.min(vD.length(), (l1 + l2) * 0.999);
  vD.normalize();
  target.copy(origin).addScaledVector(vD, dist);
  const along = (l1 * l1 - l2 * l2 + dist * dist) / (2 * Math.max(dist, 1e-4));
  const out = Math.sqrt(Math.max(0, l1 * l1 - along * along));
  vC.copy(pole).addScaledVector(vD, -pole.dot(vD)).normalize();
  joint.copy(origin).addScaledVector(vD, along).addScaledVector(vC, out);
}

const FRONT = new THREE.Vector3(0, 0, -1);
const pole = new THREE.Vector3();

export class Avatars {
  constructor(scene) {
    this.scene = scene;
    this.snaps = [];
    this.avatars = new Map();
    this.interpolated = new Map();
  }

  // Hidden soldiers, solid and see-through (spawn protection), so their shaders are compiled before anyone joins.
  prewarm() {
    for (const transparent of [false, true]) {
      const { root, mats } = buildModel(0xffffff);
      for (const m of Object.values(mats)) m.transparent = transparent;
      root.visible = false;
      this.scene.add(root);
    }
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

  create(s) {
    const av = { ...buildModel(s.color), color: s.color, name: s.name, phase: 0, flash: 0, crouch: 0, speed: 0, air: 0, dead: 0, kick: 0, vx: 0, vz: 0 };
    av.tag = nameTag(s.name, s.color);
    av.root.add(av.tag);
    this.scene.add(av.root);
    this.avatars.set(s.id, av);
    return av;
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
        av = this.create(s);
      }
      this.pose(av, s, dt);

      av.flash = Math.max(0, av.flash - dt);
      const ghost = s.prot && Math.floor(renderTime / 120) % 2 === 0;
      for (const m of Object.values(av.mats)) {
        if (av.flash > 0) m.emissive.setRGB(1.6, 0.08, 0.04);
        else m.emissive.copy(m.userData.glow);
        if (m.transparent !== !!s.prot) {
          m.transparent = !!s.prot;
          m.needsUpdate = true;
        }
        m.opacity = ghost ? 0.35 : 1;
      }
    }
    for (const id of [...this.avatars.keys()]) if (!seen.has(id)) this.remove(id);
  }

  pose(av, s, dt) {
    const ease = (rate) => Math.min(1, dt * rate);
    // Dead players fall where they were, then disappear until they respawn
    av.dead = s.alive ? 0 : av.dead + dt;
    const fall = Math.min(1, av.dead / DEATH_TIME);
    av.root.visible = av.dead < 1.2;
    av.tag.visible = s.alive;
    av.root.position.set(s.p[0], s.p[1], s.p[2]);
    av.root.rotation.y = s.yaw;
    av.body.rotation.x = fall * fall * 1.45;
    av.body.position.y = fall * 0.12;

    av.crouch += ((s.c ? 1 : 0) - av.crouch) * ease(14);
    const c = Math.max(av.crouch, fall * 0.4);
    const sin = Math.sin(s.yaw);
    const cos = Math.cos(s.yaw);
    const wx = s.v ? s.v[0] : 0;
    const wz = s.v ? s.v[2] : 0;
    // Velocity in the player's own frame (x right, z back)
    av.vx += (wx * cos - wz * sin - av.vx) * ease(12);
    av.vz += (wx * sin + wz * cos - av.vz) * ease(12);
    av.air += ((s.v && Math.abs(s.v[1]) > 2.5 ? 1 : 0) - av.air) * ease(10);
    const speed = Math.hypot(av.vx, av.vz) * (1 - fall);
    const run = Math.min(1, speed / 6);
    av.phase += dt * (speed > 0.3 ? 5 + speed * 1.45 : 0);
    const stride = Math.min(0.46, speed * 0.085) * (1 - c * 0.35);
    const dx = speed > 0.1 ? av.vx / speed : 0;
    const dz = speed > 0.1 ? av.vz / speed : 0;

    // Torso
    const waist = 0.985 - c * 0.5 - run * 0.035 + Math.abs(Math.sin(av.phase)) * 0.035 * run;
    av.torso.position.set(0, waist, c * 0.06);
    av.torso.rotation.set(
      s.pitch * 0.45 + av.vz * 0.018 - c * 0.38 - 0.05,
      Math.sin(av.phase) * 0.07 * run - 0.2,
      -av.vx * 0.012,
      'YXZ',
    );
    av.head.position.set(0, 0.64, -0.022);
    av.head.rotation.set(s.pitch * 0.4 + c * 0.32 - av.vz * 0.01, 0.2, -0.06, 'YXZ');

    // Legs
    for (const leg of av.legs) {
      const ph = av.phase + (leg.side > 0 ? Math.PI : 0);
      const swing = Math.cos(ph) * stride;
      const lift = Math.max(0, -Math.sin(ph)) * (0.06 + 0.2 * run) * Math.min(1, speed / 1.5);
      const rest = 1 - Math.min(1, speed / 1.5);
      const hip = vA.set(leg.side * 0.092, waist - 0.05, c * 0.06);
      const foot = vB.set(
        leg.side * (0.12 + c * 0.05) + dx * swing,
        0.085 + lift + av.air * (leg.side > 0 ? 0.32 : 0.14),
        dz * swing + leg.side * (0.1 + c * 0.13) * rest + av.air * (leg.side > 0 ? -0.12 : 0.22),
      );
      pole.set(leg.side * (0.18 + c * 0.35), 0, -1);
      solve(hip, foot, THIGH, SHIN, pole);
      aim(leg.thigh, hip, joint, FRONT);
      aim(leg.shin, joint, foot, FRONT);
      leg.foot.position.copy(foot);
      leg.foot.rotation.set(-lift * 2.6 - av.air * 0.5, -leg.side * 0.16, 0);
    }

    // Weapon
    if (av.weaponId !== s.w && WEAPONS[s.w]) {
      if (av.guns[av.weaponId]) av.guns[av.weaponId].visible = false;
      av.weaponId = s.w;
      if (!av.guns[s.w]) av.gunMount.add((av.guns[s.w] = heldGun(s.w)));
      av.guns[s.w].visible = true;
    }
    av.kick *= Math.exp(-dt * 16);
    const relaxed = run * 0.25 * (1 - Math.min(1, Math.abs(s.pitch)));
    av.gunMount.position.set(0.085, 0.45 - relaxed * 0.16, -0.31 + av.kick * 0.07 + relaxed * 0.05);
    av.gunMount.rotation.set(s.pitch * 0.55 + c * 0.38 + 0.05 - relaxed * 0.55 + av.kick * 0.1, 0.2 + relaxed * 0.5, 0);
    av.gunMount.updateMatrix();

    // Arms
    const data = av.guns[av.weaponId]?.userData;
    if (!data) return;
    for (const arm of av.arms) {
      const shoulder = vA.set(arm.side * 0.2, 0.42, 0.0);
      const hold = vB.set(...(arm.side > 0 ? data.grip : data.support)).applyMatrix4(av.gunMount.matrix);
      hold.y -= 0.018;
      pole.set(arm.side * 0.75, -1, 0.25);
      solve(shoulder, hold, UPPER_ARM, FOREARM, pole);
      aim(arm.upper, shoulder, joint, FRONT);
      aim(arm.fore, joint, hold, FRONT);
      arm.hand.position.copy(hold);
      arm.hand.quaternion.copy(av.gunMount.quaternion);
    }
    av.tag.position.y = PLAYER.height + 0.32 - c * 0.62;
  }

  flash(id) {
    const av = this.avatars.get(id);
    if (av) av.flash = 0.09;
  }

  // Recoil on another player's model. Returns where their muzzle is, or null if they aren't drawn.
  shoot(id) {
    const av = this.avatars.get(id);
    const data = av?.guns[av.weaponId]?.userData;
    if (!data || !av.root.visible) return null;
    av.kick = 1;
    av.gunMount.updateWorldMatrix(true, false);
    return vD.set(...data.muzzle).applyMatrix4(av.gunMount.matrixWorld).toArray();
  }

  remove(id) {
    const av = this.avatars.get(id);
    if (!av) return;
    this.scene.remove(av.root);
    // Geometry and gun materials are shared between players; only the per-player materials go
    for (const m of Object.values(av.mats)) m.dispose();
    av.tag.material.map.dispose();
    av.tag.material.dispose();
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
