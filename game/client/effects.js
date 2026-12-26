// Short-lived visual effects: tracers, sparks, smoke, blood, debris, bullet holes, shell casings and muzzle light.
// Sparks/smoke/blood live in two instanced particle systems (one draw call each). Bullet holes and casings are
// instanced ring buffers. Tracers and debris are pooled meshes: creating and disposing a material per shot would make
// three.js recompile shaders mid-game, so pooled materials are never disposed.

import * as THREE from 'three';
import { mulberry32 } from './world.js';

const particleGeo = new THREE.TetrahedronGeometry(0.75, 0);
const tracerGeo = new THREE.CylinderGeometry(0.5, 0.5, 1, 6, 1, true);
tracerGeo.rotateX(Math.PI / 2);
tracerGeo.translate(0, 0, 0.5);
const from3 = new THREE.Vector3();
const to3 = new THREE.Vector3();
const nor3 = new THREE.Vector3();
const mat4 = new THREE.Matrix4();
const quat = new THREE.Quaternion();
const scale3 = new THREE.Vector3();
const Z = new THREE.Vector3(0, 0, 1);
const rand = (a, b) => a + Math.random() * (b - a);

function puffTexture() {
  const S = 128;
  const c = document.createElement('canvas');
  c.width = c.height = S;
  const g = c.getContext('2d');
  const r = mulberry32(5);
  for (let i = 0; i < 46; i++) {
    const a = r() * 6.28;
    const d = r() * S * 0.24;
    const rad = S * (0.1 + r() * 0.16);
    const x = S / 2 + Math.cos(a) * d;
    const y = S / 2 + Math.sin(a) * d;
    const v = 175 + r() * 80;
    const grad = g.createRadialGradient(x, y, 0, x, y, rad);
    grad.addColorStop(0, `rgba(${v},${v},${v},0.16)`);
    grad.addColorStop(1, `rgba(${v},${v},${v},0)`);
    g.fillStyle = grad;
    g.fillRect(0, 0, S, S);
  }
  return new THREE.CanvasTexture(c);
}

function holeTexture() {
  const S = 64;
  const c = document.createElement('canvas');
  c.width = c.height = S;
  const g = c.getContext('2d');
  const r = mulberry32(21);
  const h = S / 2;
  let grad = g.createRadialGradient(h, h, 4, h, h, 30);
  grad.addColorStop(0, 'rgba(20,18,16,0.75)');
  grad.addColorStop(0.45, 'rgba(60,56,50,0.35)');
  grad.addColorStop(1, 'rgba(60,56,50,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, S, S);
  g.fillStyle = 'rgba(128,122,112,0.8)';
  g.beginPath();
  for (let i = 0; i < 14; i++) {
    const a = (i / 14) * 6.28;
    const d = 9 + r() * 7;
    g.lineTo(h + Math.cos(a) * d, h + Math.sin(a) * d);
  }
  g.fill();
  grad = g.createRadialGradient(h - 1, h - 1, 1, h, h, 8);
  grad.addColorStop(0, 'rgba(4,4,4,1)');
  grad.addColorStop(0.7, 'rgba(10,9,8,1)');
  grad.addColorStop(1, 'rgba(10,9,8,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, S, S);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

// Camera-facing quads simulated on the CPU. stretch > 0 elongates them along their velocity (sparks).
class Particles {
  constructor(scene, max, { additive, map }) {
    this.max = max;
    this.list = [];
    const geo = new THREE.InstancedBufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], 3));
    geo.setIndex([0, 1, 2, 0, 2, 3]);
    this.pos = new THREE.InstancedBufferAttribute(new Float32Array(max * 4), 4).setUsage(THREE.DynamicDrawUsage); // xyz, size
    this.vel = new THREE.InstancedBufferAttribute(new Float32Array(max * 4), 4).setUsage(THREE.DynamicDrawUsage); // xyz, spin
    this.col = new THREE.InstancedBufferAttribute(new Float32Array(max * 4), 4).setUsage(THREE.DynamicDrawUsage); // rgb, alpha
    geo.setAttribute('aPos', this.pos);
    geo.setAttribute('aVel', this.vel);
    geo.setAttribute('aCol', this.col);
    geo.instanceCount = 0;
    const material = new THREE.ShaderMaterial({
      uniforms: { map: { value: map } },
      defines: additive ? { SPARK: 1 } : {},
      transparent: true,
      depthWrite: false,
      blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
      vertexShader: /* glsl */ `
        attribute vec4 aPos, aVel, aCol;
        varying vec2 vQuad;
        varying vec4 vCol;
        void main() {
          vQuad = position.xy;
          vCol = aCol;
          vec4 p = viewMatrix * vec4(aPos.xyz, 1.0);
          #ifdef SPARK
            vec3 v = mat3(viewMatrix) * aVel.xyz * 0.022;
            vec2 along = length(v.xy) > 1e-4 ? normalize(v.xy) : vec2(1.0, 0.0);
            p.xyz += v * position.y;
            p.xy += (vec2(-along.y, along.x) * position.x + along * position.y) * aPos.w;
          #else
            float s = sin(aVel.w), c = cos(aVel.w);
            p.xy += mat2(c, s, -s, c) * position.xy * aPos.w;
          #endif
          gl_Position = projectionMatrix * p;
        }`,
      fragmentShader: /* glsl */ `
        varying vec2 vQuad;
        varying vec4 vCol;
        uniform sampler2D map;
        void main() {
          #ifdef SPARK
            float a = pow(max(1.0 - dot(vQuad, vQuad), 0.0), 2.0);
            gl_FragColor = vec4(vCol.rgb * vCol.a * a, a);
          #else
            vec4 t = texture2D(map, vQuad * 0.5 + 0.5);
            gl_FragColor = vec4(vCol.rgb * t.rgb, t.a * vCol.a);
          #endif
        }`,
    });
    this.mesh = new THREE.Mesh(geo, material);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = additive ? 6 : 5;
    scene.add(this.mesh);
  }

  // o: { x,y,z, vx,vy,vz, size, grow, life, r,g,b, alpha, gravity, drag, floor }
  add(o) {
    if (this.list.length >= this.max) this.list.shift();
    o.age = 0;
    o.spin = Math.random() * 6.28;
    this.list.push(o);
  }

  update(dt) {
    let n = 0;
    const l = this.list;
    for (let i = 0; i < l.length; i++) {
      const o = l[i];
      o.age += dt;
      if (o.age >= o.life) continue;
      const k = Math.max(0, 1 - (o.drag || 0) * dt);
      o.vy -= (o.gravity || 0) * dt;
      o.vx *= k;
      o.vy *= k;
      o.vz *= k;
      o.x += o.vx * dt;
      o.y += o.vy * dt;
      o.z += o.vz * dt;
      if (o.bounce && o.y < 0.02 && o.vy < 0) {
        o.y = 0.02;
        o.vy *= -0.4;
        o.vx *= 0.6;
        o.vz *= 0.6;
      }
      const t = o.age / o.life;
      this.pos.setXYZW(n, o.x, o.y, o.z, o.size + (o.grow || 0) * Math.sqrt(t));
      this.vel.setXYZW(n, o.vx, o.vy, o.vz, o.spin + o.age * 0.4);
      this.col.setXYZW(n, o.r, o.g, o.b, o.alpha * (1 - t) * Math.min(1, t * 12 + 0.3));
      l[n++] = o;
    }
    l.length = n;
    this.mesh.geometry.instanceCount = n;
    this.mesh.visible = n > 0;
    if (n) this.pos.needsUpdate = this.vel.needsUpdate = this.col.needsUpdate = true;
  }
}

export class Effects {
  constructor(scene) {
    this.scene = scene;
    this.items = [];
    this.materials = new Map();
    this.fadingPool = [];
    this.particlePool = [];

    this.sparks = new Particles(scene, 512, { additive: true });
    this.smoke = new Particles(scene, 256, { map: puffTexture() });

    const HOLES = 160;
    this.holes = new THREE.InstancedMesh(
      new THREE.PlaneGeometry(1, 1),
      new THREE.MeshStandardMaterial({ map: holeTexture(), transparent: true, depthWrite: false, roughness: 1, envMapIntensity: 0.4, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 }),
      HOLES,
    );
    this.holes.count = 0;
    this.holes.frustumCulled = false;
    this.holes.receiveShadow = true;
    this.holes.renderOrder = 2;
    this.nextHole = 0;
    scene.add(this.holes);

    const CASINGS = 40;
    this.casingMesh = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.0065, 0.0065, 0.036, 8), new THREE.MeshStandardMaterial({ color: 0xc9973f, metalness: 1, roughness: 0.3 }), CASINGS);
    this.casingMesh.count = 0;
    this.casingMesh.frustumCulled = false;
    this.casings = [];
    this.nextCasing = 0;
    scene.add(this.casingMesh);

    // One light for all muzzle flashes. It always exists (at zero) because adding lights recompiles every shader.
    this.light = new THREE.PointLight(0xffb060, 0, 14, 2);
    scene.add(this.light);
  }

  prewarm() {
    const mesh = this.fadingMesh(tracerGeo, 0xffffff, 0);
    this.items.push({ mesh, life: 0.1, maxLife: 0.1, pooled: true });
  }

  material(color, transparent = false) {
    const key = `${color}-${transparent}`;
    if (!this.materials.has(key)) {
      this.materials.set(key, new THREE.MeshStandardMaterial({ color, roughness: 0.85, transparent, depthWrite: !transparent }));
    }
    return this.materials.get(key);
  }

  // A mesh with its own transparent, glowing material, from the pool. Push it to this.items with `pooled: true`.
  fadingMesh(geometry, color, opacity) {
    const mesh = this.fadingPool.pop() || new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }));
    mesh.geometry = geometry;
    mesh.material.color.setHex(color).multiplyScalar(6);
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
    this.items.push({ mesh, life, maxLife: life, fade, opacity, pooled: true });
  }

  // A streak that races from the muzzle to the target.
  tracer(from, to, color = 0xffe28a) {
    from3.set(from[0], from[1], from[2]);
    to3.set(to[0], to[1], to[2]);
    const len = from3.distanceTo(to3);
    if (len < 1.5) return;
    const mesh = this.fadingMesh(tracerGeo, color, 0.8);
    mesh.position.copy(from3);
    mesh.lookAt(to3);
    const speed = Math.max(260, len / 0.12);
    const item = { mesh, life: len / speed, maxLife: len / speed, pooled: true, tracer: { from: from3.clone(), dir: to3.clone().sub(from3).divideScalar(len), len, speed } };
    this.stretchTracer(item);
    this.items.push(item);
  }

  stretchTracer(it) {
    const { from, dir, len, speed } = it.tracer;
    const head = Math.min(len, (it.maxLife - it.life) * speed + 1.5);
    const tail = Math.max(0, head - 7);
    it.mesh.position.copy(from).addScaledVector(dir, tail);
    it.mesh.scale.set(0.016, 0.016, Math.max(0.01, head - tail));
  }

  // Solid chunks that fly out and fall.
  burst(point, { color = 0xdddddd, count = 8, speed = 4, size = 0.08, life = 0.45, normal = null, gravity = 18 } = {}) {
    for (let i = 0; i < count; i++) {
      const mesh = this.particlePool.pop() || new THREE.Mesh(particleGeo);
      mesh.material = this.material(color);
      mesh.rotation.set(Math.random() * 6, Math.random() * 6, 0);
      mesh.scale.set(size * rand(0.5, 1.2), size * rand(0.3, 0.9), size * rand(0.5, 1.2));
      mesh.position.set(point[0], point[1], point[2]);
      const vel = new THREE.Vector3(Math.random() - 0.5, Math.random() - 0.2, Math.random() - 0.5).normalize();
      if (normal) vel.add(nor3.set(...normal).multiplyScalar(1.2)).normalize();
      vel.multiplyScalar(speed * rand(0.4, 1.2));
      this.scene.add(mesh);
      this.items.push({ mesh, vel, life: life * rand(0.6, 1.2), gravity, spin: Math.random() * 14, particle: true });
    }
  }

  puff(point, normal, { count = 3, size = 0.12, grow = 0.5, life = 0.8, color = [0.75, 0.68, 0.58], alpha = 0.5, speed = 0.9, gravity = -0.2 } = {}) {
    for (let i = 0; i < count; i++) {
      const s = speed * rand(0.3, 1.3);
      this.smoke.add({
        x: point[0] + normal[0] * 0.05, y: point[1] + normal[1] * 0.05, z: point[2] + normal[2] * 0.05,
        vx: normal[0] * s + rand(-0.4, 0.4) * speed, vy: normal[1] * s + rand(-0.2, 0.5) * speed, vz: normal[2] * s + rand(-0.4, 0.4) * speed,
        size: size * rand(0.7, 1.3), grow: grow * rand(0.7, 1.3), life: life * rand(0.7, 1.3), r: color[0], g: color[1], b: color[2], alpha, gravity, drag: 2.2,
      });
    }
  }

  spray(point, normal, { count = 8, speed = 6, size = 0.012, life = 0.35, color = [14, 7, 2], gravity = 14 } = {}) {
    for (let i = 0; i < count; i++) {
      const s = speed * rand(0.3, 1.2);
      this.sparks.add({
        x: point[0] + normal[0] * 0.02, y: point[1] + normal[1] * 0.02, z: point[2] + normal[2] * 0.02,
        vx: (normal[0] + rand(-0.8, 0.8)) * s, vy: (normal[1] + rand(-0.6, 0.9)) * s, vz: (normal[2] + rand(-0.8, 0.8)) * s,
        size: size * rand(0.6, 1.2), life: life * rand(0.4, 1.2), r: color[0], g: color[1], b: color[2], alpha: 1, gravity, bounce: true,
      });
    }
  }

  // A bullet hitting the map. surface is the box's `tex`, which decides between sparks, splinters and dust.
  impact(point, normal, color = 0xcccccc, surface = '') {
    const wood = surface === 'crate' || surface === 'door';
    const metal = !wood && !['floor', 'wall', 'plaster', 'step', 'barrier'].includes(surface);
    this.burst(point, { color: wood ? 0x8a6239 : color, count: wood ? 5 : metal ? 0 : 4, speed: 3.2, size: wood ? 0.035 : 0.025, normal, life: 0.6 });
    this.spray(point, normal, { count: metal ? 11 : wood ? 1 : 4, speed: metal ? 7 : 4.5 });
    this.puff(point, normal, { count: metal ? 1 : 3, color: wood ? [0.55, 0.42, 0.3] : [0.72, 0.66, 0.57], alpha: metal ? 0.25 : 0.5 });

    nor3.set(...normal);
    quat.setFromUnitVectors(Z, nor3);
    if (nor3.z < -0.99) quat.set(0, 1, 0, 0);
    const s = rand(0.11, 0.17);
    mat4.compose(from3.set(...point).addScaledVector(nor3, 0.004), quat, scale3.set(s, s, 1));
    this.holes.setMatrixAt(this.nextHole, mat4);
    this.holes.instanceMatrix.needsUpdate = true;
    this.holes.count = Math.max(this.holes.count, this.nextHole + 1);
    this.nextHole = (this.nextHole + 1) % this.holes.instanceMatrix.count;
  }

  blood(point, head = false) {
    const up = [0, 0.3, 0];
    this.puff(point, up, { count: head ? 6 : 3, size: 0.07, grow: head ? 0.42 : 0.26, life: 0.4, color: [0.26, 0.008, 0.006], alpha: 0.85, speed: 1.6, gravity: 3 });
    this.burst(point, { color: 0x5a0606, count: head ? 9 : 4, speed: head ? 4.5 : 3, size: 0.024, life: 0.5 });
  }

  deathBurst(point) {
    this.puff(point, [0, 0.2, 0], { count: 9, size: 0.09, grow: 0.5, life: 0.6, color: [0.22, 0.01, 0.008], alpha: 0.45, speed: 3.4, gravity: 4 });
    this.burst(point, { color: 0x4d0505, count: 14, speed: 4.5, size: 0.035, life: 0.8 });
  }

  // Light, sparks and smoke at the end of a barrel.
  muzzle(point, dir, strength = 1) {
    this.light.position.set(point[0], point[1], point[2]);
    this.light.intensity = 26 * strength;
    this.puff(point, [dir[0], dir[1] + 0.25, dir[2]], { count: 1, size: 0.05, grow: 0.3 * strength, life: 0.55, color: [0.6, 0.58, 0.56], alpha: 0.2, speed: 1.6, gravity: -0.6 });
  }

  casing(position, velocity, size = 1) {
    const c = { p: position.clone(), v: velocity.clone(), r: new THREE.Euler(rand(0, 6), rand(0, 6), 0), spin: rand(10, 30), life: 4, size, floor: position.y - 1.35 };
    this.casings[this.nextCasing] = c;
    this.nextCasing = (this.nextCasing + 1) % this.casingMesh.instanceMatrix.count;
  }

  update(dt) {
    this.light.intensity = this.light.intensity < 0.1 ? 0 : this.light.intensity * Math.exp(-dt * 38);
    this.sparks.update(dt);
    this.smoke.update(dt);

    if (this.casings.length) {
      this.casings.forEach((c, i) => {
        if (c.life > 0) {
          c.life -= dt;
          c.v.y -= 14 * dt;
          c.p.addScaledVector(c.v, dt);
          if (c.p.y < c.floor) {
            c.p.y = c.floor;
            c.v.y *= -0.35;
            c.v.x *= 0.5;
            c.v.z *= 0.5;
            c.spin *= 0.4;
            c.r.x = Math.PI / 2;
          }
          c.r.x += c.spin * dt;
          c.r.y += c.spin * dt * 0.7;
        }
        mat4.compose(c.p, quat.setFromEuler(c.r), scale3.setScalar(c.life > 0 ? c.size : 0));
        this.casingMesh.setMatrixAt(i, mat4);
      });
      this.casingMesh.count = this.casings.length;
      this.casingMesh.instanceMatrix.needsUpdate = true;
    }

    for (let i = this.items.length - 1; i >= 0; i--) {
      const it = this.items[i];
      it.life -= dt;
      if (it.life <= 0) {
        this.scene.remove(it.mesh);
        if (it.pooled) this.fadingPool.push(it.mesh);
        else if (it.particle) this.particlePool.push(it.mesh);
        this.items.splice(i, 1);
        continue;
      }
      if (it.tracer) this.stretchTracer(it);
      if (it.vel) {
        it.vel.y -= it.gravity * dt;
        it.mesh.position.addScaledVector(it.vel, dt);
        it.mesh.rotation.x += it.spin * dt;
        it.mesh.rotation.y += it.spin * dt;
      }
      if (it.fade) it.mesh.material.opacity = (it.opacity ?? 0.9) * (it.life / it.maxLife);
    }
  }
}
