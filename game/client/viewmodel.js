// First-person weapon model, rendered in its own scene/camera so it never clips into walls.

import * as THREE from 'three';
import { WEAPONS } from '../shared/weapons.js';

const HIP = new THREE.Vector3(0.28, -0.27, -0.55);
const ADS = new THREE.Vector3(0, -0.175, -0.42);

function buildGun(def) {
  const g = new THREE.Group();
  const body = new THREE.MeshLambertMaterial({ color: def.color });
  const metal = new THREE.MeshLambertMaterial({ color: 0x22252b });
  const skin = new THREE.MeshLambertMaterial({ color: 0xf2c6a0 });
  const add = (w, h, d, x, y, z, mat) => {
    const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
    m.position.set(x, y, z);
    g.add(m);
    return m;
  };
  if (def.id === 'shotgun') {
    add(0.09, 0.1, 0.55, 0, 0, -0.05, body);
    add(0.05, 0.05, 0.5, 0, 0.055, -0.35, metal);
    add(0.08, 0.06, 0.2, 0, -0.03, -0.35, body);
    add(0.07, 0.15, 0.08, 0, -0.1, 0.12, body);
  } else if (def.id === 'sniper') {
    add(0.07, 0.09, 0.7, 0, 0, -0.1, body);
    add(0.03, 0.03, 0.5, 0, 0.01, -0.6, metal);
    add(0.05, 0.05, 0.25, 0, 0.09, -0.05, metal);
    add(0.065, 0.065, 0.03, 0, 0.09, -0.18, metal);
    add(0.06, 0.14, 0.07, 0, -0.1, 0.08, body);
  } else {
    add(0.08, 0.11, 0.5, 0, 0, -0.05, body);
    add(0.035, 0.035, 0.3, 0, 0.02, -0.42, metal);
    add(0.05, 0.16, 0.08, 0, -0.12, -0.12, metal);
    add(0.06, 0.13, 0.07, 0, -0.1, 0.12, body);
    add(0.02, 0.04, 0.02, 0, 0.075, -0.25, metal);
  }
  add(0.09, 0.09, 0.14, 0.02, -0.12, 0.14, skin);
  add(0.08, 0.08, 0.12, -0.03, -0.07, -0.3, skin);
  return g;
}

export class ViewModel {
  constructor() {
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(60, 1, 0.01, 10);
    this.scene.add(new THREE.HemisphereLight(0xffffff, 0x666666, 2.2));
    const light = new THREE.DirectionalLight(0xffffff, 1.2);
    light.position.set(1, 2, 1);
    this.scene.add(light);

    this.holder = new THREE.Group();
    this.scene.add(this.holder);
    this.guns = {};
    for (const def of Object.values(WEAPONS)) {
      const gun = buildGun(def);
      gun.visible = false;
      this.holder.add(gun);
      this.guns[def.id] = gun;
    }

    const flashMat = new THREE.MeshBasicMaterial({ color: 0xfff1a8, transparent: true, opacity: 0.95 });
    this.flash = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.12, 0.02), flashMat);
    this.flash.visible = false;
    this.holder.add(this.flash);

    this.current = null;
    this.kickZ = 0;
    this.kickRot = 0;
    this.bobT = 0;
    this.flashTime = 0;
    this.switchT = 0;
    this.swayX = 0;
    this.swayY = 0;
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
  }

  kick(amount) {
    this.kickZ = Math.min(this.kickZ + 0.06 + amount, 0.25);
    this.kickRot = Math.min(this.kickRot + amount * 3 + 0.05, 0.5);
    this.flashTime = 0.05;
    const muzzleZ = this.current === 'sniper' ? -0.88 : this.current === 'shotgun' ? -0.62 : -0.6;
    this.flash.position.set(0, 0.02, muzzleZ);
    this.flash.rotation.z = Math.random() * Math.PI;
  }

  // opts: { speed, onGround, ads (0..1), reload (0..1 or null), lookDX, lookDY, hidden }
  update(dt, opts) {
    this.kickZ = Math.max(0, this.kickZ - dt * 1.2);
    this.kickRot = Math.max(0, this.kickRot - dt * 3);
    this.switchT = Math.max(0, this.switchT - dt * 4);
    this.flashTime -= dt;
    this.flash.visible = this.flashTime > 0 && opts.ads < 0.9;

    const moving = opts.onGround ? Math.min(opts.speed / 7.5, 1.3) : 0;
    this.bobT += dt * (4 + moving * 7);
    const bobAmt = moving * (1 - opts.ads * 0.85);
    const bobX = Math.sin(this.bobT) * 0.012 * bobAmt;
    const bobY = Math.abs(Math.cos(this.bobT)) * 0.014 * bobAmt;

    this.swayX += (-(opts.lookDX || 0) * 0.6 - this.swayX) * Math.min(1, dt * 10);
    this.swayY += ((opts.lookDY || 0) * 0.6 - this.swayY) * Math.min(1, dt * 10);

    const pos = HIP.clone().lerp(ADS, opts.ads);
    const reload = opts.reload ?? null;
    const reloadDip = reload !== null ? Math.sin(reload * Math.PI) : 0;
    this.holder.position.set(
      pos.x + bobX + this.swayX * 0.05,
      pos.y + bobY - reloadDip * 0.25 - this.switchT * 0.3 + this.swayY * 0.05,
      pos.z + this.kickZ,
    );
    this.holder.rotation.set(this.kickRot + reloadDip * 0.6, this.swayX * 0.2, reloadDip * 0.4);
    this.holder.visible = !opts.hidden;
  }
}
