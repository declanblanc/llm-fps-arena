// First-person weapon and gloved arms, rendered in their own scene/camera so they never clip into walls.
// The sun direction, sky reflections and shadowing are copied from the world, so the gun sits in the same light.

import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { MOVE } from '../shared/constants.js';
import { WEAPONS } from '../shared/weapons.js';
import { MAP } from '../shared/map.js';
import { raycastBoxes } from '../shared/raycast.js';
import { LIGHT } from './lighting.js';
import { noiseTexture } from './assets.js';
import { buildGun, Parts } from './gunmodels.js';

const HIP = new THREE.Vector3(0.15, -0.165, -0.47);
const smooth = (t) => t * t * (3 - 2 * t);
const bump = (t, a, b) => (t <= a || t >= b ? 0 : Math.sin(((t - a) / (b - a)) * Math.PI));
const tmpQ = new THREE.Quaternion();
const tmpV = new THREE.Vector3();
const UP = new THREE.Vector3(0, 1, 0);

let armMats = null;
function armMaterials() {
  if (armMats) return armMats;
  const weave = noiseTexture(128, { weave: true });
  const cloth = (color, bump = 0.8) => new THREE.MeshStandardMaterial({ color, roughness: 0.95, bumpMap: weave, bumpScale: bump, map: weave });
  armMats = {
    glove: cloth(0x34363a),
    sleeve: cloth(0x6c6a55, 1),
    pad: new THREE.MeshStandardMaterial({ color: 0x1c1d1f, roughness: 0.55 }),
  };
  return armMats;
}

// An arm from a hand at the origin back to an elbow. axis: direction the held object runs along ('y' grip, 'z' guard).
function buildArm(axis, elbow, side) {
  const p = new Parts();
  const capsule = (mat, a, b, r) => {
    const d = tmpV.copy(b).sub(a);
    const len = d.length();
    const g = new THREE.CapsuleGeometry(r, len, 6, 12);
    g.applyQuaternion(tmpQ.setFromUnitVectors(UP, d.normalize()));
    p.add(mat, g.translate((a.x + b.x) / 2, (a.y + b.y) / 2, (a.z + b.z) / 2));
  };
  const v = (x, y, z) => new THREE.Vector3(x, y, z);
  let wrist;
  if (axis === 'y') {
    // Right hand around a pistol grip
    p.add('glove', new RoundedBoxGeometry(0.034, 0.088, 0.066, 3, 0.015).rotateX(-0.25).translate(0.026, -0.004, 0.012));
    p.add('glove', new RoundedBoxGeometry(0.05, 0.08, 0.034, 3, 0.015).rotateX(-0.25).translate(0.006, 0.0, 0.036));
    for (let i = 0; i < 4; i++) {
      const y = 0.026 - i * 0.0205;
      const z = -0.026 + (0.026 - y) * 0.26;
      if (i === 0) {
        capsule('glove', v(0.027, y + 0.012, 0.0), v(0.02, y + 0.01, -0.052), 0.0092); // trigger finger
        capsule('glove', v(0.02, y + 0.01, -0.052), v(0.004, y + 0.006, -0.068), 0.0085);
      } else {
        capsule('glove', v(0.03, y, 0.0), v(0.022, y, z), 0.0104);
        capsule('glove', v(0.022, y, z), v(-0.012, y - 0.002, z - 0.004), 0.01);
        capsule('glove', v(-0.012, y - 0.002, z - 0.004), v(-0.022, y - 0.003, z + 0.02), 0.0092);
      }
      p.add('pad', new RoundedBoxGeometry(0.008, 0.014, 0.02, 2, 0.003).translate(0.041, y, -0.004));
    }
    capsule('glove', v(0.0, 0.038, 0.03), v(-0.024, 0.036, 0.0), 0.0108);
    capsule('glove', v(-0.024, 0.036, 0.0), v(-0.022, 0.032, -0.03), 0.0095);
    wrist = v(0.018, -0.02, 0.07);
  } else {
    // Left hand cupping the handguard from below
    p.add('glove', new RoundedBoxGeometry(0.056, 0.03, 0.09, 3, 0.013).rotateZ(-0.35).translate(-0.012, -0.024, 0.006));
    for (let i = 0; i < 4; i++) {
      const z = -0.032 + i * 0.0212;
      capsule('glove', v(-0.004, -0.031, z), v(0.026, -0.022, z - 0.004), 0.0106);
      capsule('glove', v(0.026, -0.022, z - 0.004), v(0.034, 0.008, z - 0.006), 0.01);
      capsule('glove', v(0.034, 0.008, z - 0.006), v(0.026, 0.026, z - 0.006), 0.009);
    }
    capsule('glove', v(-0.034, -0.014, 0.02), v(-0.036, 0.016, -0.004), 0.0118);
    capsule('glove', v(-0.036, 0.016, -0.004), v(-0.031, 0.03, -0.036), 0.01);
    p.add('pad', new RoundedBoxGeometry(0.03, 0.01, 0.07, 2, 0.004).rotateZ(-0.6).translate(-0.038, -0.034, 0.004));
    wrist = v(-0.03, -0.042, 0.062);
  }
  const back = elbow.clone().sub(wrist).normalize();
  const cuff = wrist.clone().addScaledVector(back, 0.05);
  capsule('glove', wrist, cuff, 0.0295);
  const strap = wrist.clone().addScaledVector(back, 0.03);
  p.add('pad', new THREE.CylinderGeometry(0.0318, 0.0318, 0.02, 20).applyQuaternion(tmpQ.setFromUnitVectors(UP, back)).translate(strap.x, strap.y, strap.z));
  // Sleeve with a rolled cuff and a few folds
  const len = cuff.distanceTo(elbow);
  const pts = [];
  for (let i = 0; i <= 26; i++) {
    const t = i / 26;
    pts.push(new THREE.Vector2(0.037 + t * 0.02 + Math.sin(t * 34) * 0.0016 * (1 - t) + (i < 2 ? 0.004 : 0), t * len));
  }
  pts.unshift(new THREE.Vector2(0.026, 0.002));
  const sleeve = new THREE.LatheGeometry(pts, 22).applyQuaternion(tmpQ.setFromUnitVectors(UP, back)).translate(cuff.x, cuff.y, cuff.z);
  p.add('sleeve', sleeve);
  const arm = p.build(new THREE.Group(), armMaterials());
  arm.userData.side = side;
  return arm;
}

function flashTexture() {
  const S = 128;
  const c = document.createElement('canvas');
  c.width = c.height = S;
  const g = c.getContext('2d');
  g.translate(S / 2, S / 2);
  const core = g.createRadialGradient(0, 0, 0, 0, 0, S * 0.3);
  core.addColorStop(0, 'rgba(255,255,255,1)');
  core.addColorStop(0.35, 'rgba(255,200,110,0.7)');
  core.addColorStop(1, 'rgba(255,120,30,0)');
  g.fillStyle = core;
  g.fillRect(-S / 2, -S / 2, S, S);
  g.globalCompositeOperation = 'lighter';
  for (let i = 0; i < 6; i++) {
    g.save();
    g.rotate((i / 6) * 6.283 + (i % 2) * 0.2);
    const l = S * (i % 2 ? 0.3 : 0.46);
    const grad = g.createLinearGradient(0, 0, l, 0);
    grad.addColorStop(0, 'rgba(255,225,160,0.9)');
    grad.addColorStop(1, 'rgba(255,110,20,0)');
    g.fillStyle = grad;
    g.beginPath();
    g.moveTo(0, -S * 0.05);
    g.quadraticCurveTo(l * 0.5, -S * 0.04, l, 0);
    g.quadraticCurveTo(l * 0.5, S * 0.04, 0, S * 0.05);
    g.fill();
    g.restore();
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export class ViewModel {
  constructor(worldScene, worldCamera) {
    this.worldScene = worldScene;
    this.worldCamera = worldCamera;
    this.visible = true;
    this.scope = 0; // 0 = not looking through a scope, 1 = eye right behind it (drawn by graphics.js)
    this.scopeEye = new THREE.Vector2(); // how far the eye is off the scope's axis, in half screen heights
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(52, 1, 0.01, 10);
    this.sun = new THREE.DirectionalLight(LIGHT.sunColor, LIGHT.sunIntensity);
    this.scene.add(this.sun, this.sun.target);
    // The gun shadows itself and the arms
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(1024, 1024);
    this.sun.shadow.bias = -0.0006;
    this.sun.shadow.normalBias = 0.0012;
    Object.assign(this.sun.shadow.camera, { left: -0.6, right: 0.6, bottom: -0.6, top: 0.6, near: 0.5, far: 3.5 });
    this.sun.target.position.set(0.08, -0.16, -0.45);
    this.flashLight = new THREE.PointLight(0xffa850, 0, 3, 2);
    this.scene.add(this.flashLight);
    this.sunlit = 1;
    this.sunTimer = 0;

    this.holder = new THREE.Group();
    this.scene.add(this.holder);
    this.guns = {};
    for (const def of Object.values(WEAPONS)) {
      const rig = new THREE.Group();
      const gun = buildGun(def.id);
      rig.add(gun);
      const { grip, support } = gun.userData;
      rig.right = buildArm('y', new THREE.Vector3(0.11, -0.17, 0.36), 1);
      rig.right.position.set(...grip);
      rig.left = buildArm('z', new THREE.Vector3(-0.17, -0.26, 0.3), -1);
      rig.left.position.set(...support);
      rig.leftHome = rig.left.position.clone();
      rig.add(rig.right, rig.left);
      rig.gun = gun;
      rig.visible = false;
      this.holder.add(rig);
      this.guns[def.id] = rig;
    }

    const flashMat = new THREE.MeshBasicMaterial({
      map: flashTexture(),
      color: new THREE.Color(26, 19, 12),
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      // Adds light without marking the pixel as "covered by the gun" (alpha), so the world stays visible behind it
      blending: THREE.CustomBlending,
      blendSrc: THREE.SrcAlphaFactor,
      blendDst: THREE.OneFactor,
      blendSrcAlpha: THREE.ZeroFactor,
      blendDstAlpha: THREE.OneFactor,
    });
    this.flash = new THREE.Group();
    this.flash.add(new THREE.Mesh(new THREE.PlaneGeometry(0.34, 0.34), flashMat));
    for (const a of [0, Math.PI / 2]) {
      const side = new THREE.Mesh(new THREE.PlaneGeometry(0.34, 0.13), flashMat);
      side.rotation.set(a, Math.PI / 2, 0, 'ZYX');
      side.position.z = -0.08;
      this.flash.add(side);
    }
    this.flash.visible = false;
    this.holder.add(this.flash);

    this.current = null;
    this.kickZ = 0;
    this.kickRot = 0;
    this.kickRoll = 0;
    this.bobT = 0;
    this.flashTime = 0;
    this.switchT = 0;
    this.swayX = 0;
    this.swayY = 0;
    this.air = 0;
    this.cycleT = 1;
    this.sprint = 0;
  }

  setAspect(aspect) {
    this.camera.aspect = aspect;
    this.camera.updateProjectionMatrix();
  }

  setWeapon(id) {
    if (this.current === id) return;
    for (const [k, g] of Object.entries(this.guns)) g.visible = k === id;
    this.current = id;
    this.switchT = 1;
    this.cycleT = 1;
  }

  // World position of a point on the current gun, for tracers, smoke and shells.
  toWorld(point, target = new THREE.Vector3()) {
    this.holder.updateMatrixWorld();
    target.set(...point).applyMatrix4(this.holder.matrixWorld);
    // The gun is drawn with a narrower lens than the world; match where it appears on screen
    const k = Math.tan((this.worldCamera.fov * Math.PI) / 360) / Math.tan((this.camera.fov * Math.PI) / 360);
    target.x *= k;
    target.y *= k;
    return target.applyMatrix4(this.worldCamera.matrixWorld);
  }

  get parts() {
    return this.guns[this.current].gun.userData;
  }

  kick(amount) {
    this.kickZ = Math.min(this.kickZ + 0.022 + amount * 0.7, 0.1);
    this.kickRot = Math.min(this.kickRot + amount * 1.8 + 0.012, 0.3);
    this.kickRoll = (Math.random() - 0.5) * (0.04 + amount);
    this.flashTime = 0.045;
    this.cycleT = 0;
    this.flash.position.set(...this.parts.muzzle);
    this.flash.rotation.z = Math.random() * Math.PI;
    this.flash.scale.setScalar((0.75 + Math.random() * 0.5) * (WEAPONS[this.current].flashScale ?? 1));
  }

  // opts: { speed, onGround, ads (0..1), reload (0..1 or null), lookDX, lookDY, scope (0..1), hidden }
  update(dt, opts) {
    const id = this.current;
    const rig = this.guns[id];
    const parts = rig.gun.userData;
    const decay = Math.exp(-dt * 13);
    this.kickZ *= decay;
    this.kickRot *= Math.exp(-dt * 10);
    this.kickRoll *= decay;
    this.switchT = Math.max(0, this.switchT - dt * 3.6);
    this.flashTime -= dt;
    this.cycleT = Math.min(1, this.cycleT + dt / (WEAPONS[id].cycleTime ?? 0.09));
    this.flash.visible = this.flashTime > 0;
    this.flashLight.intensity = this.flashTime > 0 ? 2.2 : 0;

    const ads = smooth(opts.ads);
    const moving = opts.onGround ? Math.min(opts.speed / MOVE.walkSpeed, 1.3) : 0;
    this.bobT += dt * (2 + moving * 8.5);
    const bobAmt = moving * (1 - ads * 0.92);
    const bobX = Math.sin(this.bobT) * 0.0085 * bobAmt;
    const bobY = -Math.abs(Math.cos(this.bobT)) * 0.0095 * bobAmt;
    const breathe = Math.sin(performance.now() * 0.0014) * 0.0013 * (1 - ads * 0.7);
    this.air += ((opts.onGround ? 0 : 1) - this.air) * Math.min(1, dt * 7);

    const ease = Math.min(1, dt * 11);
    const limit = (v) => Math.max(-0.12, Math.min(0.12, v));
    this.swayX += (limit(-(opts.lookDX || 0)) - this.swayX) * ease;
    this.swayY += (limit(opts.lookDY || 0) - this.swayY) * ease;

    // Reload: tip the gun, pull the magazine with the left hand, put a new one in
    const r = opts.reload ?? null;
    const tilt = r === null ? 0 : smooth(Math.min(1, r / 0.18)) * smooth(Math.min(1, (1 - r) / 0.18));
    if (parts.mag) {
      const out = r === null ? 0 : r < 0.5 ? smooth(Math.max(0, (r - 0.16) / 0.22)) : 1 - smooth(Math.min(1, Math.max(0, (r - 0.5) / 0.22)));
      const o = Math.min(1, out);
      parts.mag.position.set(0, -0.3 * o, 0.04 * o);
      parts.mag.rotation.x = 0.35 * o;
      const reach = r === null ? 0 : smooth(Math.min(1, r / 0.14)) * smooth(Math.min(1, Math.max(0, (1 - r) / 0.2)));
      rig.left.position.lerpVectors(rig.leftHome, tmpV.set(0, -0.13 - 0.3 * o, -0.07 + 0.04 * o), reach);
    } else if (r !== null) {
      const load = Math.abs(Math.sin(r * Math.PI * (WEAPONS[id].reloadPulses ?? 3)));
      rig.left.position.lerpVectors(rig.leftHome, tmpV.set(0, -0.06 - 0.1 * load, -0.06), tilt);
    } else rig.left.position.copy(rig.leftHome);

    // Pump and bolt cycle after each shot
    const cycle = r === null ? this.cycleT : 1;
    if (parts.pump) {
      const back = bump(cycle, 0.3, 0.95) * 0.095;
      parts.pump.position.z = back;
      if (r === null) rig.left.position.z = rig.leftHome.z + back;
    }
    let boltTurn = 0;
    if (parts.bolt) {
      const pull = bump(cycle, 0.38, 0.88) * 0.085;
      boltTurn = bump(cycle, 0.2, 0.98);
      for (const b of parts.bolt) b.position.x = b.userData.homeX - pull;
      rig.right.position.set(parts.grip[0] + 0.045 * boltTurn, parts.grip[1] + 0.075 * boltTurn, parts.grip[2] - 0.05 * boltTurn + pull);
    }

    const sw = smooth(this.switchT);
    const pos = this.holder.position;
    pos.set(
      THREE.MathUtils.lerp(HIP.x, 0, ads) + bobX + this.swayX * 0.12 * (1 - ads * 0.8),
      THREE.MathUtils.lerp(HIP.y, -parts.sight, ads) + bobY + breathe + this.swayY * 0.1 * (1 - ads * 0.8) - sw * 0.28 - tilt * 0.015 + this.air * 0.012 * (1 - ads),
      THREE.MathUtils.lerp(HIP.z, parts.adsZ, ads) + this.kickZ * (1 - ads * 0.45),
    );
    const cyc = bump(cycle, 0.25, 0.98) * (parts.pump || parts.bolt ? 1 : 0) * (1 - ads * 0.6);
    this.holder.rotation.set(
      this.kickRot * (1 - ads * 0.75) + tilt * 0.34 - sw * 0.7 + this.swayY * 0.5 * (1 - ads) - cyc * 0.05,
      this.swayX * 0.7 * (1 - ads * 0.8) + tilt * 0.22 + 0.025 * (1 - ads),
      this.kickRoll - tilt * 0.42 + bobX * 1.6 - this.swayX * 0.5 * (1 - ads) - 0.03 * (1 - ads) + cyc * 0.12,
    );
    this.scope = opts.scope || 0;
    this.scopeEye.set(this.swayX * 1.6 + bobX * 14, this.swayY * -1.6 + bobY * 14 + breathe * 6 - this.kickRot * 1.8);
    this.visible = !opts.hidden;
    this.updateLight(dt);
  }

  updateLight(dt) {
    const cam = this.worldCamera;
    this.sunTimer -= dt;
    if (this.sunTimer <= 0) {
      this.sunTimer = 0.08;
      const p = cam.position;
      this.shade = raycastBoxes([p.x, p.y - 0.15, p.z], LIGHT.sunDir.toArray(), MAP.boxes, 140) ? 0 : 1;
    }
    this.sunlit += ((this.shade ?? 1) - this.sunlit) * Math.min(1, dt * 9);
    this.sun.intensity = LIGHT.sunIntensity * this.sunlit;
    tmpQ.copy(cam.quaternion).invert();
    this.sun.position.copy(LIGHT.sunDir).applyQuaternion(tmpQ).multiplyScalar(2).add(this.sun.target.position);
    // Sky reflections turn with the player
    this.scene.environment = this.worldScene.environment;
    this.scene.environmentIntensity = this.worldScene.environmentIntensity * (0.5 + 0.3 * this.sunlit);
    this.scene.environmentRotation.setFromQuaternion(tmpQ);
    const m = this.parts.muzzle;
    this.flashLight.position.set(m[0], m[1] + 0.03, m[2] + 0.12).applyMatrix4(this.holder.matrixWorld);
  }
}
