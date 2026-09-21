// Short-lived visual effects: bullet tracers and cube particles.
// Meshes are pooled. Fading effects each need their own material (opacity is per material), but creating
// and disposing one per shot made three.js throw away and recompile the shader, which hitched on every
// shot after a pause. Pooled materials are never disposed, so the shader stays compiled.

import * as THREE from 'three';

const particleGeo = new THREE.BoxGeometry(1, 1, 1);
const tracerGeo = new THREE.BoxGeometry(1, 1, 1);
tracerGeo.translate(0, 0, -0.5);
const from3 = new THREE.Vector3();
const to3 = new THREE.Vector3();

export class Effects {
  constructor(scene) {
    this.scene = scene;
    this.items = [];
    this.materials = new Map();
    this.fadingPool = [];
    this.particlePool = [];
  }

  material(color, transparent = false) {
    const key = `${color}-${transparent}`;
    if (!this.materials.has(key)) {
      this.materials.set(key, new THREE.MeshBasicMaterial({ color, transparent, depthWrite: !transparent }));
    }
    return this.materials.get(key);
  }

  // A mesh with its own transparent material, from the pool. Push it to this.items with `pooled: true`.
  fadingMesh(geometry, color, opacity) {
    const mesh = this.fadingPool.pop() || new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({ transparent: true, depthWrite: false }));
    mesh.geometry = geometry;
    mesh.material.color.setHex(color);
    mesh.material.opacity = opacity;
    mesh.rotation.set(0, 0, 0);
    mesh.scale.set(1, 1, 1);
    this.scene.add(mesh);
    return mesh;
  }

  beam(from, to, { color, width, life, opacity, fade }) {
    from3.set(from[0], from[1], from[2]);
    to3.set(to[0], to[1], to[2]);
    const len = from3.distanceTo(to3);
    if (len < 0.01) return;
    const mesh = this.fadingMesh(tracerGeo, color, opacity);
    mesh.position.copy(from3);
    mesh.lookAt(to3);
    mesh.scale.set(width, width, len);
    this.items.push({ mesh, life, maxLife: life, fade, pooled: true });
  }

  tracer(from, to, color = 0xffe28a) {
    this.beam(from, to, { color, width: 0.035, life: 0.09, opacity: 0.9, fade: true });
  }

  burst(point, { color = 0xdddddd, count = 8, speed = 4, size = 0.08, life = 0.45, normal = null, gravity = 18 } = {}) {
    for (let i = 0; i < count; i++) {
      const mesh = this.particlePool.pop() || new THREE.Mesh(particleGeo);
      mesh.material = this.material(color);
      mesh.rotation.set(0, 0, 0);
      const s = size * (0.6 + Math.random() * 0.8);
      mesh.scale.setScalar(s);
      mesh.position.set(point[0], point[1], point[2]);
      const dir = new THREE.Vector3(Math.random() - 0.5, Math.random() - 0.2, Math.random() - 0.5).normalize();
      if (normal) dir.add(new THREE.Vector3(...normal).multiplyScalar(1.2)).normalize();
      const vel = dir.multiplyScalar(speed * (0.4 + Math.random() * 0.8));
      this.scene.add(mesh);
      this.items.push({ mesh, vel, life: life * (0.6 + Math.random() * 0.6), gravity, spin: Math.random() * 10, particle: true });
    }
  }

  impact(point, normal, color = 0xcccccc) {
    this.burst(point, { color, count: 6, speed: 3, size: 0.06, normal });
  }

  blood(point, head = false) {
    this.burst(point, { color: head ? 0xff2020 : 0xc81e1e, count: head ? 14 : 7, speed: head ? 5 : 3, size: 0.07 });
  }

  deathBurst(point, color) {
    this.burst(point, { color, count: 26, speed: 7, size: 0.18, life: 0.9 });
  }

  update(dt) {
    for (let i = this.items.length - 1; i >= 0; i--) {
      const it = this.items[i];
      it.life -= dt;
      if (it.life <= 0) {
        this.scene.remove(it.mesh);
        if (it.pooled) this.fadingPool.push(it.mesh);
        else if (it.particle) this.particlePool.push(it.mesh);
        else if (it.ownMaterial) it.mesh.material.dispose();
        this.items.splice(i, 1);
        continue;
      }
      if (it.vel) {
        it.vel.y -= it.gravity * dt;
        it.mesh.position.addScaledVector(it.vel, dt);
        it.mesh.rotation.x += it.spin * dt;
        it.mesh.rotation.y += it.spin * dt;
      }
      if (it.grow) it.mesh.scale.addScalar(it.grow * dt);
      if (it.fade) it.mesh.material.opacity = 0.9 * (it.life / it.maxLife);
    }
  }
}
