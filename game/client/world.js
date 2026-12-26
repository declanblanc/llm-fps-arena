// Builds everything static: the dressed-up map, its baked lighting, the sky, and the scenery outside the walls.
// Each MAP box is drawn as something recognizable by a builder (BUILDERS, keyed by the box's `tex`). Builders only add
// detail: gameplay always uses the plain box, so nothing they add should stick out by more than ~10 cm.

import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { MAP } from '../shared/map.js';
import { LIGHT, SKY_GLSL, TRACE_GLSL } from './lighting.js';
import { Lightmap } from './lightbake.js';
import { hdr, model, surface, texture } from './assets.js';

// scale: meters per texture repeat. albedo: average surface color (linear), used for bounced light.
const SURFACES = {
  floor: { tex: 'floor', scale: 3.4, albedo: [0.19, 0.16, 0.11], normal: 0.8 },
  concrete: { tex: 'concrete', scale: 2.8, albedo: [0.2, 0.19, 0.17], normal: 1 },
  corrugated: { tex: 'container', scale: 2.2, albedo: [0.3, 0.3, 0.3], normal: 1.2, metalness: 0.15 },
  tread: { tex: 'tread', scale: 1.3, albedo: [0.25, 0.25, 0.25], normal: 1, metalness: 0.7 },
  wood: { tex: 'wood', scale: 1.3, albedo: [0.13, 0.09, 0.06], normal: 1.1, metalness: 0 },
  paint: { tex: 'paint', scale: 1.6, albedo: [0.3, 0.3, 0.3], normal: 1, metalness: 0.25 },
};
const SHADOW_FROM_MODEL = new Set(['rail', 'roof']);
const NO_BOX_SHADOW = new Set(['floor', 'barrier']);
const BOX_SURFACE = { floor: 'floor', plaster: 'concrete', door: 'wood', wall: 'concrete', step: 'concrete', barrier: 'concrete', container: 'corrugated', roof: 'corrugated', crate: 'wood' };

export function mulberry32(a) {
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// --- Geometry collection -----------------------------------------------------------------------------------------

const box3 = (x0, y0, z0, x1, y1, z1, bevel = 0) => {
  const w = x1 - x0;
  const h = y1 - y0;
  const d = z1 - z0;
  const r = Math.min(bevel, w * 0.45, h * 0.45, d * 0.45);
  const g = r > 0.001 ? new RoundedBoxGeometry(w, h, d, 1, r) : new THREE.BoxGeometry(w, h, d);
  return g.translate((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2);
};
const rod = (x, y0, z, r, len) => new THREE.CylinderGeometry(r, r, len, 10).translate(x, y0 + len / 2, z);

// Gathers triangles per material, giving each vertex a world-scaled texture UV and a lightmap UV.
class Collector {
  constructor(lightmap) {
    this.lightmap = lightmap;
    this.buckets = new Map();
    this.color = new THREE.Color();
  }

  // boxId: index into MAP.boxes whose baked light this geometry uses, or -1 for unbaked scenery.
  add(material, geometry, boxId, color, { keepUV = false, offset = 0, turn = false } = {}) {
    const g = geometry.index ? geometry.toNonIndexed() : geometry;
    const pos = g.attributes.position;
    const nor = g.attributes.normal;
    const uv0 = g.attributes.uv;
    const key = `${material}${boxId < 0 ? '|ext' : ''}`;
    if (!this.buckets.has(key)) this.buckets.set(key, { p: [], n: [], c: [], u: [], l: [] });
    const out = this.buckets.get(key);
    const scale = SURFACES[material]?.scale || 1;
    this.color.set(color);
    const v = [0, 0, 0];
    for (let i = 0; i < pos.count; i += 3) {
      // The dominant direction of the triangle picks the projection plane for both UV sets.
      const n = [0, 0, 0];
      for (let k = 0; k < 3; k++) {
        n[0] += nor.getX(i + k);
        n[1] += nor.getY(i + k);
        n[2] += nor.getZ(i + k);
      }
      const abs = n.map(Math.abs);
      const axis = abs[1] >= abs[0] && abs[1] >= abs[2] ? 1 : abs[0] > abs[2] ? 0 : 2;
      const face = axis * 2 + (n[axis] < 0 ? 1 : 0);
      for (let k = i; k < i + 3; k++) {
        v[0] = pos.getX(k);
        v[1] = pos.getY(k);
        v[2] = pos.getZ(k);
        out.p.push(v[0], v[1], v[2]);
        out.n.push(nor.getX(k), nor.getY(k), nor.getZ(k));
        out.c.push(this.color.r, this.color.g, this.color.b);
        if (keepUV) out.u.push(uv0.getX(k), uv0.getY(k));
        else {
          const a = (axis === 0 ? v[2] : v[0]) / scale + offset;
          const b = (axis === 1 ? v[2] : v[1]) / scale + offset * 0.37;
          out.u.push(turn ? b : a, turn ? a : b);
        }
        if (boxId >= 0) out.l.push(...this.lightmap.uv(boxId, face, v));
      }
    }
    g.dispose();
    geometry.dispose();
  }

  geometry(key) {
    const b = this.buckets.get(key);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(b.p, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(b.n, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(b.c, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(b.u, 2));
    if (b.l.length) g.setAttribute('uv1', new THREE.Float32BufferAttribute(b.l, 2));
    g.computeBoundingSphere();
    return g;
  }
}

// --- Decals: one canvas atlas of stenciled signs ------------------------------------------------------------------

const DECALS = {}; // name -> [u0, v0, u1, v1]

function decalAtlas() {
  const S = 1024;
  const c = document.createElement('canvas');
  c.width = c.height = S;
  const g = c.getContext('2d');
  const cell = (name, x, y, w, h, draw) => {
    DECALS[name] = [x / S, 1 - (y + h) / S, (x + w) / S, 1 - y / S];
    g.save();
    g.beginPath();
    g.rect(x, y, w, h);
    g.clip();
    g.translate(x, y);
    draw(w, h);
    g.restore();
  };
  const text = (str, w, h, size, color) => {
    g.fillStyle = color;
    g.font = `900 ${size}px Impact, "Arial Narrow", sans-serif`;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText(str, w / 2, h / 2 + size * 0.05, w * 0.94);
  };
  cell('A', 0, 0, 256, 256, (w, h) => text('A', w, h, 250, '#e9e4d6'));
  cell('B', 256, 0, 256, 256, (w, h) => text('B', w, h, 250, '#e9e4d6'));
  cell('07', 512, 0, 256, 256, (w, h) => text('07', w, h, 240, '#e9e4d6'));
  cell('12', 768, 0, 256, 256, (w, h) => text('12', w, h, 240, '#e9e4d6'));
  cell('keep', 0, 256, 1024, 128, (w, h) => text('KEEP CLEAR  ·  CRANE OPERATING', w, h, 104, '#e2a52a'));
  cell('sector', 0, 384, 1024, 192, (w, h) => text('MERIDIAN FREIGHT', w, h, 176, '#d8d4c8'));
  cell('id', 0, 576, 512, 128, (w, h) => {
    text('MRDU 482913 7', w, h * 0.62, 70, '#f0ede4');
    g.font = '700 26px Arial';
    g.fillText('MAX GROSS 30,480 KG   TARE 3,900 KG', w / 2, h * 0.8, w * 0.9);
  });
  cell('hazard', 512, 576, 512, 128, (w, h) => {
    g.fillStyle = '#d9a01e';
    g.fillRect(0, 0, w, h);
    g.fillStyle = '#17171a';
    for (let x = -h; x < w; x += 128) {
      g.beginPath();
      g.moveTo(x, h);
      g.lineTo(x + h, 0);
      g.lineTo(x + h + 64, 0);
      g.lineTo(x + 64, h);
      g.fill();
    }
  });
  cell('line', 0, 704, 1024, 64, (w, h) => {
    g.fillStyle = '#cf9a22';
    g.fillRect(0, 0, w, h);
  });
  cell('arrow', 0, 768, 256, 256, (w, h) => {
    g.fillStyle = '#e4dfd2';
    g.beginPath();
    g.moveTo(w / 2, 10);
    g.lineTo(w - 40, 120);
    g.lineTo(w / 2 + 32, 120);
    g.lineTo(w / 2 + 32, h - 10);
    g.lineTo(w / 2 - 32, h - 10);
    g.lineTo(w / 2 - 32, 120);
    g.lineTo(40, 120);
    g.fill();
  });
  // Wear: punch speckles and scuffs out of the paint
  const rand = mulberry32(7);
  g.globalCompositeOperation = 'destination-out';
  for (let i = 0; i < 5200; i++) {
    g.globalAlpha = 0.25 + rand() * 0.6;
    const big = rand() < 0.05;
    g.fillRect(rand() * S, rand() * S, (big ? 20 : 3) * rand() + 1, (big ? 3 : 3) * rand() + 1);
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

// A flat decal facing `face` (0:+x 1:-x 2:+y 3:-y 4:+z 5:-z) centered on (x, y, z).
function decal(out, id, name, face, x, y, z, w, h, turn = 0) {
  const g = new THREE.PlaneGeometry(w, h);
  const [u0, v0, u1, v1] = DECALS[name];
  const uv = g.attributes.uv;
  for (let i = 0; i < 4; i++) uv.setXY(i, u0 + uv.getX(i) * (u1 - u0), v0 + uv.getY(i) * (v1 - v0));
  g.rotateZ(turn);
  if (face === 2) g.rotateX(-Math.PI / 2);
  else if (face < 2) g.rotateY(face ? -Math.PI / 2 : Math.PI / 2);
  else if (face === 5) g.rotateY(Math.PI);
  out.add('decal', g.translate(x, y, z), id, 0xffffff, { keepUV: true });
}

// --- Builders ----------------------------------------------------------------------------------------------------

const STEEL = 0x555b61;
const YELLOW = 0xf0b429;
const TRIM = 0xffeccb;
const PLINTH = 0xc79a6c;
const SHUTTERS = [0x7fb0a8, 0x7a9fc0, 0xd8b080, 0x9aa878];

function frame(out, id, material, [x0, y0, z0], [x1, y1, z1], t, color, bevel, opts) {
  for (const x of [x0, x1 - t]) for (const z of [z0, z1 - t]) out.add(material, box3(x, y0, z, x + t, y1, z + t, bevel), id, color, { turn: true, ...opts });
  for (const y of [y0, y1 - t]) {
    for (const z of [z0, z1 - t]) out.add(material, box3(x0 + t, y, z, x1 - t, y + t, z + t, bevel), id, color, opts);
    for (const x of [x0, x1 - t]) out.add(material, box3(x, y, z0 + t, x + t, y + t, z1 - t, bevel), id, color, opts);
  }
}

const inset = (min, max, d) => [min[0] + d, min[1], min[2] + d, max[0] - d, max[1] - d, max[2] - d];

const BUILDERS = {
  floor(out, b, id) {
    out.add('floor', box3(...b.min, ...b.max), id, b.color);
  },

  // Sandstone: anything from a step to a house. Houses get a plinth, a cornice and shuttered windows.
  plaster(out, b, id, rand) {
    const [x0, y0, z0] = b.min;
    const [x1, y1, z1] = b.max;
    const h = y1 - y0;
    out.add('concrete', box3(x0, y0, z0, x1, y1, z1, 0.03), id, b.color);
    const e = 0.07;
    if (h >= 1.4) out.add('concrete', box3(x0 - e, y1 - 0.2, z0 - e, x1 + e, y1 + 0.02, z1 + e, 0.03), id, TRIM);
    const house = y0 < 0.1 && h >= 5;
    if (house) out.add('concrete', box3(x0 - 0.05, y0, z0 - 0.05, x1 + 0.05, y0 + 0.65, z1 + 0.05, 0.03), id, PLINTH);
    // Rooms above a passage: a lamp under the ceiling
    if (y0 > 2 && x1 - x0 > 5 && z1 - z0 > 4) out.lamps.push({ alongX: true, a: (x0 + x1) / 2, y: y0 - 0.03, at: (z0 + z1) / 2 });

    const signs = b.signs || [];
    for (const face of [0, 1, 4, 5]) {
      const axis = face < 2 ? 0 : 2;
      const across = 2 - axis;
      const sign = face & 1 ? -1 : 1;
      const at = sign > 0 ? b.max[axis] : b.min[axis];
      if (at * sign > MAP.size / 2 + 0.5) continue; // outside of the town wall
      for (const s of signs) {
        if (s.face !== face) continue;
        const p = at + sign * 0.014;
        decal(out, id, s.name, face, axis ? s.at : p, s.y, axis ? p : s.at, s.size, s.size, s.turn);
      }
      if (!house) continue;
      const len = b.max[across] - b.min[across];
      const n = Math.floor(len / 5);
      const part = (mat, c0, c1, ya, yb, depth, color, opts) => {
        const d0 = Math.min(at - sign * 0.02, at + sign * depth);
        const d1 = Math.max(at - sign * 0.02, at + sign * depth);
        out.add(mat, axis ? box3(c0, ya, d0, c1, yb, d1, 0.012) : box3(d0, ya, c0, d1, yb, c1, 0.012), id, color, opts);
      };
      for (let i = 0; i < n; i++) {
        const c = b.min[across] + ((i + 0.5) * len) / n;
        const skip = rand() < 0.25;
        const paint = SHUTTERS[Math.floor(rand() * SHUTTERS.length)];
        const offset = rand();
        if (skip || signs.some((s) => s.face === face && Math.abs(s.at - c) < s.size / 2 + 1.2)) continue;
        const y = y0 + 3.1;
        part('paint', c - 0.5, c + 0.5, y, y + 1.4, 0.015, 0x15130f);
        part('concrete', c - 0.65, c + 0.65, y + 1.4, y + 1.56, 0.07, TRIM);
        part('concrete', c - 0.65, c + 0.65, y - 0.12, y, 0.1, TRIM);
        part('wood', c - 0.03, c + 0.03, y, y + 1.4, 0.03, paint, { offset });
        for (const s of [-1, 1]) {
          const m = c + s * 0.76;
          part('wood', m - 0.24, m + 0.24, y - 0.02, y + 1.4, 0.045, paint, { offset, turn: true });
          for (const f of [0.2, 1.1]) part('wood', m - 0.24, m + 0.24, y + f, y + f + 0.1, 0.065, paint, { offset });
        }
      }
    }
  },

  // Thin door leaf: boards with iron straps on both sides
  door(out, b, id, rand) {
    const thin = b.max[0] - b.min[0] < b.max[2] - b.min[2] ? 0 : 2;
    const wide = 2 - thin;
    out.add('wood', box3(...b.min, ...b.max, 0.01), id, b.color, { offset: rand(), turn: true });
    for (const f of [0.12, 0.5, 0.88]) {
      const min = [...b.min];
      const max = [...b.max];
      const y = b.min[1] + (b.max[1] - b.min[1]) * f;
      min[1] = y - 0.06;
      max[1] = y + 0.06;
      min[thin] -= 0.012;
      max[thin] += 0.012;
      min[wide] += 0.04;
      max[wide] -= 0.04;
      out.add('paint', box3(...min, ...max, 0.005), id, 0x3a3634);
    }
  },

  wall(out, b, id, rand) {
    const [x0, y0, z0] = b.min;
    const [x1, y1, z1] = b.max;
    const h = y1 - y0;
    const alongX = x1 - x0 > z1 - z0;
    const len = alongX ? x1 - x0 : z1 - z0;
    out.add('concrete', box3(x0, y0, z0, x1, y1, z1, 0.03), id, b.color);
    const e = 0.07;
    // Coping on top
    out.add('concrete', box3(x0 - e, y1 - 0.22, z0 - e, x1 + e, y1 + 0.02, z1 + e, 0.03), id, 0xc9c6c0, { offset: 0.3 });
    if (h < 6 || len < 16) {
      // Steel angle guards on the vertical corners
      for (const x of [x0, x1]) for (const z of [z0, z1]) out.add('paint', box3(x - 0.09, y0, z - 0.09, x + 0.09, Math.min(y1 - 0.22, y0 + 1.6), z + 0.09, 0.02), id, YELLOW);
      if (len >= 8 && h >= 2.5 && Math.min(x1 - x0, z1 - z0) > 4) {
        decal(out, id, 'A', 4, x1 - 1.6, y0 + 1.5, z1 + 0.012, 1.8, 1.8);
        decal(out, id, 'B', 5, x0 + 1.6, y0 + 1.5, z0 - 0.012, 1.8, 1.8);
        decal(out, id, '07', 0, x1 + 0.012, y0 + 1.5, 0, 1.8, 1.8);
        decal(out, id, '12', 1, x0 - 0.012, y0 + 1.5, 0, 1.8, 1.8);
      }
      return;
    }
    // Long, tall wall: only the side facing the arena is visible
    const inner = alongX ? (z0 < 0 ? z1 : z0) : x0 < 0 ? x1 : x0;
    const dir = (alongX ? z0 : x0) < 0 ? 1 : -1;
    const slab = (a0, y, a1, yb, depth, material, color, bevel = 0.03, opts) => {
      const d0 = Math.min(inner - dir * 0.02, inner + dir * depth);
      const d1 = Math.max(inner - dir * 0.02, inner + dir * depth);
      out.add(material, alongX ? box3(a0, y, d0, a1, yb, d1, bevel) : box3(d0, y, a0, d1, yb, a1, bevel), id, color, opts);
    };
    const start = alongX ? x0 : z0;
    slab(start, y0, start + len, y0 + 0.35, 0.08, 'concrete', 0xaaa69e);
    const bays = Math.round(len / 8);
    const step = len / bays;
    for (let i = 0; i <= bays; i++) {
      const a = start + i * step;
      slab(a - 0.35, y0, a + 0.35, y1 - 0.2, 0.1, 'concrete', 0xd9d5cd, 0.03, { offset: rand() });
      slab(a - 0.36, y0, a + 0.36, y0 + 1.1, 0.115, 'paint', YELLOW, 0.02);
    }
    // Steel cladding above, a pipe run, cable tray and lamps
    slab(start, y1 - 2.3, start + len, y1 - 0.3, 0.05, 'corrugated', 0x8b9499);
    slab(start, y1 - 2.42, start + len, y1 - 2.3, 0.1, 'paint', STEEL, 0.02);
    for (const [y, r, color] of [[5.9, 0.09, 0xa8472e], [5.62, 0.055, 0x9aa0a3]]) {
      const pipe = new THREE.CylinderGeometry(r, r, len, 12);
      if (alongX) pipe.rotateZ(Math.PI / 2).translate(start + len / 2, y, inner + dir * (r + 0.04));
      else pipe.rotateX(Math.PI / 2).translate(inner + dir * (r + 0.04), y, start + len / 2);
      out.add('paint', pipe, id, color);
    }
    const face = alongX ? (dir > 0 ? 4 : 5) : dir > 0 ? 0 : 1;
    const sign = (name, a, y, w, h2) => decal(out, id, name, face, alongX ? a : inner + dir * 0.014, y, alongX ? inner + dir * 0.014 : a, w, h2);
    for (let i = 0; i < bays; i++) {
      const a = start + (i + 0.5) * step;
      if (i % 2 === 0) {
        slab(a - 0.55, 4.72, a + 0.55, 4.95, 0.28, 'paint', 0x33383c, 0.03);
        out.lamps.push({ alongX, a, y: 4.7, at: inner + dir * 0.16 });
      } else if (i % 4 === 1) {
        slab(a - 0.5, 1.2, a + 0.5, 2.5, 0.09, 'paint', 0x7b8a86, 0.03);
        slab(a - 0.04, 2.5, a + 0.04, 5.6, 0.07, 'paint', STEEL, 0.01);
      }
    }
    sign('sector', start + step * (bays >> 1) + step / 2, 3.5, 6.7, 1.26);
    sign(alongX ? 'keep' : '07', start + step * 2.5, 3.4, alongX ? 6 : 2.4, alongX ? 0.75 : 2.4);
    sign(alongX ? '12' : 'keep', start + step * (bays - 2.5), 3.4, alongX ? 2.4 : 6, alongX ? 2.4 : 0.75);
  },

  container(out, b, id, rand) {
    const size = [0, 1, 2].map((i) => b.max[i] - b.min[i]);
    const along = size[2] >= size[0] ? 2 : 0;
    const across = 2 - along;
    const nL = Math.max(1, Math.round(size[along] / 11));
    const nW = Math.max(1, Math.round(size[across] / 2.7));
    const palette = [b.color, 0xb5533a, 0x6f8f5e, b.color, 0xc9a24a, 0x7d8890];
    for (let i = 0; i < nL; i++) {
      for (let j = 0; j < nW; j++) {
        const min = [0, b.min[1], 0];
        const max = [0, b.max[1], 0];
        min[along] = b.min[along] + (i * size[along]) / nL;
        max[along] = b.min[along] + ((i + 1) * size[along]) / nL;
        min[across] = b.min[across] + (j * size[across]) / nW;
        max[across] = b.min[across] + ((j + 1) * size[across]) / nW;
        const color = palette[Math.floor(rand() * palette.length)];
        out.add('corrugated', box3(...inset(min, max, 0.06)), id, color, { offset: rand() });
        frame(out, id, 'paint', min, [max[0], max[1] - 0.02, max[2]], 0.13, color, 0.015, { offset: rand() });
        // Door hardware on the outer ends
        for (const end of [0, 1]) {
          if (end ? i !== nL - 1 : i !== 0) continue;
          const at = end ? max[along] - 0.035 : min[along] + 0.035;
          const w = max[across] - min[across];
          const door = [0, 0, 0, 0, 0, 0];
          door[along] = at - 0.02;
          door[along + 3] = at + 0.02;
          door[across] = min[across] + 0.13;
          door[across + 3] = max[across] - 0.13;
          door[1] = min[1] + 0.13;
          door[4] = max[1] - 0.15;
          out.add('paint', box3(...door), id, color, { offset: rand() });
          for (const f of [0.2, 0.4, 0.6, 0.8]) {
            const p = [0, 0, 0];
            p[along] = at + (end ? 0.03 : -0.03);
            p[across] = min[across] + f * w;
            out.add('paint', rod(p[0], min[1] + 0.1, p[2], 0.022, size[1] - 0.22), id, 0xb9bcbd);
          }
        }
        // Side markings
        for (const side of [0, 1]) {
          if (side ? j !== nW - 1 : j !== 0) continue;
          const p = [0, max[1] - 0.55, 0];
          p[across] = side ? max[across] - 0.045 : min[across] + 0.045;
          p[along] = min[along] + size[along] / nL * 0.78;
          decal(out, id, 'id', across === 0 ? 1 - side : 5 - side, p[0], p[1], p[2], 2.2, 0.55);
        }
      }
    }
    // Walkway plates on top
    out.add('tread', box3(b.min[0] + 0.05, b.max[1] - 0.05, b.min[2] + 0.05, b.max[0] - 0.05, b.max[1], b.max[2] - 0.05), id, 0xb4b8ba);
  },

  crate(out, b, id, rand) {
    const size = Math.min(b.max[0] - b.min[0], b.max[1] - b.min[1], b.max[2] - b.min[2]);
    const t = size * 0.11;
    const offset = rand();
    out.add('wood', box3(...inset(b.min, b.max, 0.045)), id, b.color, { offset, turn: rand() < 0.5 });
    frame(out, id, 'wood', b.min, b.max, t, new THREE.Color(b.color).multiplyScalar(0.62), 0.012, { offset: offset + 0.4 });
    // Diagonal braces on the four sides, and metal corner plates
    const cx = (b.min[0] + b.max[0]) / 2;
    const cy = (b.min[1] + b.max[1]) / 2;
    const cz = (b.min[2] + b.max[2]) / 2;
    const inner = size - t * 2;
    for (let side = 0; side < 4; side++) {
      const g = new RoundedBoxGeometry(inner * 1.31, t * 0.9, 0.034, 1, 0.008);
      const a = Math.PI / 4;
      const half = side & 1 ? (b.max[0] - b.min[0]) / 2 : (b.max[2] - b.min[2]) / 2;
      g.rotateZ(side & 2 ? a : -a).translate(0, 0, half - 0.03).rotateY((side * Math.PI) / 2).translate(cx, cy, cz);
      out.add('wood', g, id, new THREE.Color(b.color).multiplyScalar(0.68), { offset: offset + 0.2 * side });
    }
    for (const x of [b.min[0], b.max[0]]) {
      for (const y of [b.min[1], b.max[1]]) {
        for (const z of [b.min[2], b.max[2]]) {
          const s = t * 0.75;
          out.add('paint', box3(x - s * (x > cx ? 1 : 0) - 0.004, y - s * (y > cy ? 1 : 0) - 0.004, z - s * (z > cz ? 1 : 0) - 0.004, x + s * (x > cx ? 0 : 1) + 0.004, y + s * (y > cy ? 0 : 1) + 0.004, z + s * (z > cz ? 0 : 1) + 0.004, 0.006), id, 0x4a4d50);
        }
      }
    }
  },

  step(out, b, id) {
    const [x0, y0, z0] = b.min;
    const [x1, y1, z1] = b.max;
    out.add('concrete', box3(x0, y0, z0, x1, y1 - 0.03, z1, 0.015), id, b.color, { offset: y1 });
    out.add('tread', box3(x0, y1 - 0.04, z0 + 0.09, x1, y1, z1 - 0.09), id, 0xa9adaf);
    for (const z of [z0, z1 - 0.09]) out.add('paint', box3(x0, y1 - 0.07, z - 0.005, x1, y1 + 0.004, z + 0.095, 0.012), id, YELLOW);
  },

  rail(out, b, id, rand) {
    const alongX = b.max[0] - b.min[0] > b.max[2] - b.min[2];
    const [x0, y0, z0] = b.min;
    const [x1, y1, z1] = b.max;
    const i = 0.08;
    out.add('paint', alongX ? box3(x0, y0, z0 + i, x1, y1 - 0.05, z1 - i, 0.02) : box3(x0 + i, y0, z0, x1 - i, y1 - 0.05, z1, 0.02), id, b.color, { offset: rand() });
    out.add('paint', box3(x0, y1 - 0.12, z0, x1, y1, z1, 0.03), id, STEEL);
    out.add('paint', box3(x0, y0, z0, x1, y0 + 0.12, z1, 0.02), id, STEEL);
    const len = alongX ? x1 - x0 : z1 - z0;
    const n = Math.max(1, Math.round(len / 1.8));
    for (let k = 0; k <= n; k++) {
      const a = (alongX ? x0 : z0) + 0.06 + (k * (len - 0.12)) / n;
      out.add('paint', alongX ? box3(a - 0.06, y0, z0 + 0.01, a + 0.06, y1 - 0.1, z1 - 0.01, 0.015) : box3(x0 + 0.01, y0, a - 0.06, x1 - 0.01, y1 - 0.1, a + 0.06, 0.015), id, STEEL);
    }
    const mid = alongX ? (x0 + x1) / 2 : (z0 + z1) / 2;
    for (const s of [0, 1]) {
      const at = alongX ? (s ? z1 - i : z0 + i) : s ? x1 - i : x0 + i;
      const d = at + (s ? 0.006 : -0.006);
      const bay = (len - 0.12) / n;
      decal(out, id, 'hazard', alongX ? 5 - s : 1 - s, alongX ? mid + (n % 2 ? 0 : bay / 2) : d, y0 + 0.75, alongX ? d : mid + (n % 2 ? 0 : bay / 2), bay - 0.14, 0.3);
    }
  },

  roof(out, b, id, rand) {
    const [x0, y0, z0] = b.min;
    const [x1, y1, z1] = b.max;
    out.add('corrugated', box3(x0, y1 - 0.12, z0, x1, y1, z1), id, b.color, { offset: rand() });
    const beam = (g) => out.add('paint', g, id, 0x7a3a2a);
    for (const z of [z0, z1 - 0.18]) beam(box3(x0, y0, z, x1, y1 - 0.1, z + 0.18, 0.015));
    const n = Math.max(1, Math.round((x1 - x0) / 1.7));
    for (let i = 0; i <= n; i++) {
      const x = x0 + (i * (x1 - x0 - 0.14)) / n;
      beam(box3(x, y0 + 0.05, z0 + 0.1, x + 0.14, y1 - 0.1, z1 - 0.1, 0.015));
    }
  },

  // Concrete until the barrier model has loaded, see dressBarriers()
  barrier(out, b, id) {
    out.add('barrier', box3(...b.min, ...b.max, 0.05), id, b.color);
  },

  block(out, b, id, rand) {
    out.add('paint', box3(...b.min, ...b.max, 0.04), id, b.color, { offset: rand() });
  },
};

// What surrounds each map (picked by MAP.scenery). Both parts are purely cosmetic:
//   markings   lines and signs painted on the ground. id is the floor's box, y is just above it.
//   outside    scenery beyond the walls. Never reachable; it just gives the arena a place in the world.
const SCENERY = {
  port: {
    markings(out, id, y) {
      const line = (x, z, len, turn = 0) => decal(out, id, 'line', 2, x, y, z, len, 0.16, turn);
      for (const s of [-1, 1]) {
        line(0, s * 14, 36);
        line(s * 18, 0, 28, Math.PI / 2);
        line(s * 28.4, 6, 24, Math.PI / 2);
        decal(out, id, 'arrow', 2, s * 23, y, s * 9, 1.8, 3.2, s > 0 ? 0 : Math.PI);
        decal(out, id, 'keep', 2, s * -3.5, y, s * 16, 7, 0.9, s > 0 ? 0 : Math.PI);
        decal(out, id, 'hazard', 2, s * -3.5, y, s * 10.45, 3, 0.75, 0);
      }
    },
    outside(add, rand, half) {
      const colors = [0x4f8fc4, 0xb5533a, 0x6f8f5e, 0xc9a24a, 0x9aa3a8, 0x8d4a63];
      for (let side = 0; side < 4; side++) {
        const turn = (side * Math.PI) / 2;
        const place = (m, g, c, o) => add(m, g.rotateY(turn), c, o);
        // Container stacks peeking over the wall
        for (let i = -4; i <= 4; i++) {
          if (rand() < 0.35) continue;
          const levels = 4 + Math.floor(rand() * 3);
          for (let l = 3; l < levels; l++) {
            const x = i * 12.4 + (rand() - 0.5) * 0.5;
            const c = colors[Math.floor(rand() * colors.length)];
            place('corrugated', box3(x - 6, l * 2.6, half + 12, x + 6, l * 2.6 + 2.56, half + 14.5), c, { offset: rand() });
            for (const ex of [x - 6, x + 5.86]) place('paint', box3(ex, l * 2.6, half + 11.96, ex + 0.14, l * 2.6 + 2.58, half + 12.1), c);
          }
        }
        // Floodlight masts
        for (const x of [-26, 26]) {
          place('paint', new THREE.CylinderGeometry(0.16, 0.3, 21, 10).translate(x, 10.5, half + 6), STEEL);
          place('paint', box3(x - 1.8, 20.4, half + 5.7, x + 1.8, 21.6, half + 6.1), 0x3a4046);
        }
        // Warehouse with a sawtooth roof
        if (side % 2 === 0) {
          place('corrugated', box3(-52, 0, half + 34, 20, 17, half + 60), 0x87939a);
          for (let i = 0; i < 6; i++) place('corrugated', new THREE.CylinderGeometry(5.2, 5.2, 26, 3).rotateX(Math.PI / 2).translate(-46 + i * 12, 18.2, half + 47), 0x6d777d);
        }
      }
      // Ship-to-shore cranes
      const crane = (cx, cz, turn, reach) => {
        const place = (g, c = 0xa34420) => add('paint', g.rotateY(turn).translate(cx, 0, cz), c);
        for (const x of [-9, 9]) {
          for (const z of [-7, 7]) {
            place(box3(x - 0.7, 0, z - 0.7, x + 0.7, 38, z + 0.7));
          }
          place(box3(x - 0.5, 14, -7, x + 0.5, 15.4, 7));
          place(box3(x - 0.5, 36.5, -7, x + 0.5, 38, 7));
          const brace = new THREE.BoxGeometry(0.6, 26, 0.6).rotateX(0.56).translate(x, 26, 0);
          place(brace);
        }
        for (const x of [-2.4, 2.4]) place(box3(x - 0.45, 38, -20, x + 0.45, 40, reach));
        for (let z = -18; z < reach; z += 4) place(box3(-2.4, 39, z, 2.4, 39.4, z + 0.4));
        place(box3(-9, 37, -7.6, 9, 38.4, -6.4));
        place(box3(-9, 37, 6.4, 9, 38.4, 7.6));
        for (const x of [-2.2, 2.2]) {
          place(new THREE.BoxGeometry(0.7, 18, 0.7).translate(x, 48, 0));
          const l = Math.hypot(reach - 4, 16);
          place(new THREE.BoxGeometry(0.16, 0.16, l).rotateX(Math.atan2(16, reach - 4)).translate(x, 48, (reach - 4) / 2), 0x55595c);
          place(new THREE.BoxGeometry(0.16, 0.16, 25).rotateX(-0.75).translate(x, 48, -9), 0x55595c);
        }
        place(box3(-3, 35, 14, 3, 37.8, 18), 0xd8d5cc);
        place(box3(-5, 40, -16, 5, 44, -8), 0xd8d5cc);
      };
      crane(-34, -92, 0.5, 42);
      crane(28, -104, 0.2, 46);
      crane(96, -30, -1.2, 44);
      crane(-98, 22, 1.9, 40);
    },
  },

  town: {
    markings(out, id, y) {
      decal(out, id, 'B', 2, -23, y, -21, 4, 4);
      decal(out, id, 'A', 2, 35, y, -14, 3.5, 3.5);
      decal(out, id, 'arrow', 2, -29, y, 21, 1.6, 2.6);
      decal(out, id, 'arrow', 2, 34, y, 24, 1.6, 2.6);
    },
    outside(add, rand, half) {
      const colors = [0xffd9a3, 0xffe6c0, 0xf0b98a, 0xeacb9c, 0xf6d7b4];
      for (let side = 0; side < 4; side++) {
        const turn = (side * Math.PI) / 2;
        const place = (m, g, c, o) => add(m, g.rotateY(turn), c, o);
        // Two rows of flat-roofed houses looking over the wall
        for (const [near, low, width] of [[7, 10.5, 11], [24, 14, 15]]) {
          for (let x = -half - 8; x < half + 8; x += width + 0.5 + rand() * 3) {
            const h = low + rand() * 5;
            const z = half + near + rand() * 3;
            const w = width * (0.8 + rand() * 0.2);
            place('concrete', box3(x, 0, z, x + w, h, z + 11), colors[Math.floor(rand() * colors.length)], { offset: rand() });
            place('concrete', box3(x - 0.15, h - 0.35, z - 0.15, x + w + 0.15, h + 0.05, z + 11.15), TRIM);
            for (let wx = x + 1.6; wx < x + w - 1.4; wx += 2.8) {
              if (rand() < 0.3) continue;
              place('paint', box3(wx - 0.45, h - 2.6, z - 0.03, wx + 0.45, h - 1.2, z + 0.1), 0x15130f);
              place('concrete', box3(wx - 0.6, h - 2.75, z - 0.14, wx + 0.6, h - 2.6, z + 0.1), TRIM);
            }
            if (rand() < 0.4) place('concrete', box3(x + 1, h, z + 3, x + 4.5, h + 2.4, z + 7), colors[Math.floor(rand() * colors.length)]);
          }
        }
        // Palm trees
        for (let i = 0; i < 4; i++) {
          const x = -30 + i * 19 + rand() * 6;
          const z = half + 3.6;
          const h = 11.5 + rand() * 3;
          place('wood', new THREE.CylinderGeometry(0.17, 0.28, h, 9).translate(x, h / 2, z), 0xb89a78);
          for (let k = 0; k < 9; k++) {
            const a = (k / 9) * Math.PI * 2 + rand() * 0.4;
            // Each leaf is two flat pieces: rising from the crown, then hanging down
            place('paint', new THREE.BoxGeometry(1.7, 0.04, 0.5).translate(0.85, 0, 0).rotateZ(0.3).rotateY(a).translate(x, h, z), 0x5d7038);
            place('paint', new THREE.BoxGeometry(1.8, 0.04, 0.36).translate(0.9, 0, 0).rotateZ(-0.7).translate(1.6, 0.5, 0).rotateY(a).translate(x, h, z), 0x54662f);
          }
        }
      }
      // Minarets and a dome on the skyline
      const minaret = (x, z, h) => {
        const at = (g, c, m = 'concrete') => add(m, g.translate(x, 0, z), c);
        at(box3(-2.6, 0, -2.6, 2.6, h * 0.5, 2.6), 0xffe6c0);
        at(new THREE.CylinderGeometry(1.7, 2, h * 0.5, 12).translate(0, h * 0.75, 0), 0xffe6c0);
        at(new THREE.CylinderGeometry(2.7, 2.1, 0.8, 12).translate(0, h * 0.86, 0), TRIM);
        at(new THREE.CylinderGeometry(2.2, 2.2, 0.4, 12).translate(0, h, 0), TRIM);
        at(new THREE.SphereGeometry(1.8, 16, 10).scale(1, 1.3, 1).translate(0, h + 0.8, 0), 0x5f9a94, 'paint');
      };
      minaret(-34, -84, 36);
      minaret(-8, -86, 36);
      minaret(86, 26, 30);
      minaret(-88, 18, 32);
      add('concrete', box3(-30, 0, -100, -12, 19, -84), 0xffd9a3);
      add('paint', new THREE.SphereGeometry(8, 28, 16).translate(-21, 19.5, -92), 0x5f9a94);
    },
  },
};

function buildScenery(out) {
  const scenery = SCENERY[MAP.scenery] || SCENERY.port;
  const floor = MAP.boxes.findIndex((b) => b.tex === 'floor');
  if (floor >= 0) scenery.markings(out, floor, MAP.boxes[floor].max[1] + 0.004);
  scenery.outside((m, g, c, o) => out.add(m, g, -1, c, o), mulberry32(99), MAP.size / 2);
}

// --- Materials ---------------------------------------------------------------------------------------------------

const NOISE_GLSL = /* glsl */ `
  float wHash(vec2 p) { vec3 q = fract(vec3(p.xyx) * 0.1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
  float wNoise(vec2 p) {
    vec2 i = floor(p), f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(mix(wHash(i), wHash(i + vec2(1, 0)), f.x), mix(wHash(i + vec2(0, 1)), wHash(i + 1.0), f.x), f.y);
  }
  float wFbm(vec2 p) { return 0.5 * wNoise(p) + 0.3 * wNoise(p * 2.3 + 7.1) + 0.2 * wNoise(p * 5.1 + 3.7); }
`;

// Extends MeshStandardMaterial: baked light replaces ambient light, reflections fade out where little sky is
// visible, large-scale grime breaks up texture tiling, and floors get slab joints and puddles.
function patchMaterial(mat, { baked, floor, lightmap, wetness }) {
  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, lightmap.traceUniforms, { uWetness: wetness.amount, uTraced: wetness.traced });
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vWorldPos;\nvarying vec3 vWorldNor;')
      .replace('#include <fog_vertex>', '#include <fog_vertex>\nvWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;\nvWorldNor = normalize(mat3(modelMatrix) * objectNormal);');
    let f = shader.fragmentShader
      .replace('#include <common>', `#include <common>\nvarying vec3 vWorldPos;\nvarying vec3 vWorldNor;\nuniform float uWetness;\nuniform float uTraced;\n${NOISE_GLSL}\n${floor ? SKY_GLSL + TRACE_GLSL : ''}`)
      .replace('#include <color_fragment>', /* glsl */ `#include <color_fragment>
        float wet = 0.0;
        vec2 wPlane = abs(vWorldNor.y) > 0.6 ? vWorldPos.xz : vec2(vWorldPos.x + vWorldPos.z, vWorldPos.y);
        float macro = wFbm(wPlane * 0.33);
        diffuseColor.rgb *= mix(0.68, 1.22, macro);
        if (abs(vWorldNor.y) < 0.6) {
          float streak = wNoise(vec2(wPlane.x * 3.1, vWorldPos.y * 0.22)) * wNoise(vec2(wPlane.x * 9.0, 2.0));
          diffuseColor.rgb *= 1.0 - 0.45 * smoothstep(0.22, 0.7, streak);
          diffuseColor.rgb *= mix(vec3(0.62, 0.57, 0.5), vec3(1.0), smoothstep(-0.1, 0.9, vWorldPos.y + (macro - 0.5) * 0.9));
        }
        ${floor ? /* glsl */ `
        vec2 slab = abs(fract(vWorldPos.xz / 5.0) - 0.5) * 5.0;
        float joint = 2.5 - max(slab.x, slab.y);
        float jw = fwidth(vWorldPos.x) + fwidth(vWorldPos.z);
        float jointMask = 1.0 - smoothstep(0.012, 0.03 + jw, joint);
        diffuseColor.rgb *= mix(1.0, 0.35, jointMask / (1.0 + jw * 14.0));
        diffuseColor.rgb *= 0.86 + 0.28 * wHash(floor(vWorldPos.xz / 5.0 + 0.5));
        float pool = wFbm(vWorldPos.xz * 0.16 + 11.3) + 0.05 * wNoise(vWorldPos.xz * 3.0);
        float damp = smoothstep(0.54, 0.655, pool) * uWetness;
        wet = smoothstep(0.615, 0.655, pool) * uWetness;
        diffuseColor.rgb *= mix(1.0, 0.5, max(damp * 0.8, wet));` : ''}`)
      .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>\nroughnessFactor = clamp(roughnessFactor * mix(1.15, 0.85, macro), 0.05, 1.0);\n${floor ? 'roughnessFactor = mix(mix(roughnessFactor, roughnessFactor * 0.6, damp), 0.04, wet);' : ''}`);
    if (floor) {
      f = f.replace('#include <normal_fragment_maps>', '#include <normal_fragment_maps>\nnormal = normalize(mix(normal, nonPerturbedNormal, wet * 0.985));');
    }
    if (baked) {
      f = f.replace('#include <lights_fragment_maps>', /* glsl */ `#include <lights_fragment_maps>
        iblIrradiance = vec3(0.0);
        float skyVisible = clamp(dot(lightMapIrradiance, vec3(0.333)) * ${(1 / (LIGHT.skyGain * 0.75)).toFixed(3)}, 0.0, 1.0);
        ${floor ? /* glsl */ `
        if (wet > 0.05 && uTraced > 0.5) {
          vec3 rd = reflect(normalize(vWorldPos - cameraPosition), normalize(vec3(0.0, 1.0, 0.0) + (vWorldNor - vWorldNor)));
          rd.y = max(rd.y, 0.001);
          vec3 hn, ha;
          float hit = traceBoxes(vWorldPos + vec3(0.0, 0.01, 0.0), rd, hn, ha);
          vec3 sky = radiance;
          vec3 seen = hit < 0.0 ? sky : shadeHit(vWorldPos + rd * hit, hn, ha);
          radiance = mix(radiance * skyVisible, seen, wet);
        } else ` : ''}radiance *= skyVisible;`);
    }
    shader.fragmentShader = f;
  };
  mat.customProgramCacheKey = () => `world-${baked}-${floor}`;
  return mat;
}

// --- Sky ---------------------------------------------------------------------------------------------------------

function buildSky(scene) {
  const map = texture('sky.webp', { placeholder: [150, 165, 180], anisotropy: 1 });
  map.wrapT = THREE.ClampToEdgeWrapping;
  map.generateMipmaps = false;
  map.minFilter = THREE.LinearFilter;
  const mat = new THREE.ShaderMaterial({
    uniforms: { map: { value: map }, gain: { value: LIGHT.skyTint.clone().multiplyScalar(LIGHT.skyGain) } },
    side: THREE.BackSide,
    depthWrite: false,
    vertexShader: `varying vec3 vDir;
      void main() { vDir = position; vec4 p = projectionMatrix * vec4(mat3(viewMatrix) * position, 1.0); gl_Position = p.xyww; }`,
    // The file holds the upper half of the panorama (plus a sliver below the horizon) as x/(x+1) with gamma 2.2.
    fragmentShader: /* glsl */ `
      varying vec3 vDir;
      uniform sampler2D map;
      uniform vec3 gain;
      void main() {
        vec3 d = normalize(vDir);
        float v = acos(clamp(d.y, -1.0, 1.0)) / 3.14159265 * (2048.0 / 1088.0);
        vec3 t = pow(texture2D(map, vec2(atan(d.z, d.x) / 6.2831853 + 0.5, 1.0 - min(v, 0.999))).rgb, vec3(2.2));
        gl_FragColor = vec4(min(t / max(1.0 - t, 0.02), vec3(40.0)) * gain, 1.0);
      }`,
  });
  const sky = new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2), mat);
  sky.frustumCulled = false;
  sky.renderOrder = -1000;
  scene.add(sky);

  // Light from the sky for everything that isn't baked. A flat color stands in until the panorama arrives.
  scene.environmentIntensity = LIGHT.skyGain;
  // It has the panorama's exact size because that size is compiled into every shader.
  const W = 512;
  const H = 256;
  const half = THREE.DataUtils.toHalfFloat;
  const pixel = [half(0.3), half(0.32), half(0.36), half(1)];
  const flat = new THREE.DataTexture(new Uint16Array(W * H * 4).map((_, i) => pixel[i & 3]), W, H, THREE.RGBAFormat, THREE.HalfFloatType);
  flat.mapping = THREE.EquirectangularReflectionMapping;
  flat.needsUpdate = true;
  scene.environment = flat;
  hdr('env.hdr').then((tex) => {
    if (!tex) return;
    tex.mapping = THREE.EquirectangularReflectionMapping;
    scene.environment = tex;
  });
  return sky;
}

// --- Assembly ----------------------------------------------------------------------------------------------------

export function buildWorld(scene) {
  const sky = buildSky(scene);

  const sun = new THREE.DirectionalLight(LIGHT.sunColor, LIGHT.sunIntensity);
  sun.castShadow = true;
  sun.shadow.mapSize.set(4096, 4096);
  sun.position.copy(LIGHT.sunDir).multiplyScalar(80);
  sun.shadow.bias = -0.0004;
  sun.shadow.normalBias = 0.03;
  fitShadowCamera(sun);
  scene.add(sun, sun.target);

  const surfaceOf = (b) => SURFACES[BOX_SURFACE[b.tex] || 'paint'];
  const albedos = MAP.boxes.map((b) => {
    const a = surfaceOf(b).albedo;
    const c = new THREE.Color(b.color);
    return new THREE.Color().setRGB(c.r * a[0], c.g * a[1], c.b * a[2], THREE.LinearSRGBColorSpace);
  });
  const lightmap = new Lightmap(MAP.boxes, albedos, { bounds: MAP.size / 2 + 0.6 });

  const out = new Collector(lightmap);
  out.lamps = [];
  const atlas = decalAtlas();
  MAP.boxes.forEach((b, id) => (BUILDERS[b.tex] || BUILDERS.block)(out, b, id, mulberry32(id * 7919 + 13)));
  buildScenery(out);

  const wetness = { amount: { value: MAP.wetness ?? 1 }, traced: { value: 1 } };
  const group = new THREE.Group();
  const meshes = [];
  const materials = {};
  for (const key of out.buckets.keys()) {
    const [name, ext] = key.split('|');
    const s = SURFACES[name] || SURFACES.concrete;
    const common = { vertexColors: true, lightMap: ext ? null : lightmap.texture };
    let mat;
    if (name === 'decal') {
      mat = new THREE.MeshStandardMaterial({ ...common, map: atlas, transparent: true, depthWrite: false, roughness: 0.7, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
    } else {
      const maps = surface(s.tex);
      mat = new THREE.MeshStandardMaterial({
        ...common,
        map: maps.map,
        normalMap: maps.normalMap,
        normalScale: new THREE.Vector2(s.normal, s.normal),
        roughnessMap: maps.arm,
        metalnessMap: maps.arm,
        roughness: 1,
        metalness: s.metalness ?? 0,
      });
    }
    patchMaterial(mat, { baked: !ext, floor: name === 'floor', lightmap, wetness });
    materials[key] = mat;
    const mesh = new THREE.Mesh(out.geometry(key), mat);
    mesh.castShadow = name === 'barrier';
    mesh.receiveShadow = !ext;
    mesh.userData.kind = name;
    if (name === 'decal') mesh.renderOrder = 1;
    group.add(mesh);
    meshes.push(mesh);
  }

  group.add(...shadowCasters(lightmap));

  if (out.lamps.length) {
    const tubes = new THREE.InstancedMesh(new THREE.BoxGeometry(0.95, 0.03, 0.12), new THREE.MeshBasicMaterial({ color: new THREE.Color(9, 7.4, 5) }), out.lamps.length);
    const m = new THREE.Matrix4();
    out.lamps.forEach((l, i) => {
      m.makeRotationY(l.alongX ? 0 : Math.PI / 2).setPosition(l.alongX ? l.a : l.at, l.y, l.alongX ? l.at : l.a);
      tubes.setMatrixAt(i, m);
    });
    group.add(tubes);
  }
  group.updateMatrixWorld(true);
  group.traverse((o) => (o.matrixAutoUpdate = false));
  scene.add(group);

  dressBarriers(meshes.find((m) => m.userData.kind === 'barrier'), lightmap);

  return { group, meshes, sun, sky, lightmap, wetness, materials, update: (renderer, dt) => lightmap.update(renderer, dt) };
}

function shadowCasters(lightmap) {
  const material = new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false });
  const solid = MAP.boxes.filter((b) => !SHADOW_FROM_MODEL.has(b.tex) && !NO_BOX_SHADOW.has(b.tex));
  const boxes = new THREE.InstancedMesh(new THREE.BoxGeometry(), material, solid.length);
  const matrix = new THREE.Matrix4();
  const size = new THREE.Vector3();
  solid.forEach((b, i) => {
    size.set(b.max[0] - b.min[0], b.max[1] - b.min[1], b.max[2] - b.min[2]);
    matrix.makeScale(size.x, size.y, size.z).setPosition(b.min[0] + size.x / 2, b.min[1] + size.y / 2, b.min[2] + size.z / 2);
    boxes.setMatrixAt(i, matrix);
  });

  const detailed = new Collector(lightmap);
  detailed.lamps = [];
  MAP.boxes.forEach((b, id) => {
    if (SHADOW_FROM_MODEL.has(b.tex)) BUILDERS[b.tex](detailed, b, id, mulberry32(id * 7919 + 13));
  });
  const casters = [boxes, ...[...detailed.buckets.keys()].filter((key) => !key.startsWith('decal')).map((key) => new THREE.Mesh(detailed.geometry(key), material))];
  for (const caster of casters) {
    caster.castShadow = true;
    caster.frustumCulled = false;
  }
  return casters;
}

// Replaces the plain barrier boxes with rows of the photoscanned barrier, stretched slightly to fill each box.
async function dressBarriers(mesh, lightmap) {
  if (!mesh) return;
  const scan = await model('barrier.glb');
  let source = null;
  scan?.traverse((o) => (source ||= o.isMesh ? o : null));
  if (!source) return;
  scan.updateMatrixWorld(true);
  const geo = source.geometry.clone();
  // Quantized attributes can't hold world coordinates; convert to plain floats
  for (const name of Object.keys(geo.attributes)) {
    const a = geo.attributes[name];
    if (!['position', 'normal', 'uv'].includes(name)) {
      geo.deleteAttribute(name);
      continue;
    }
    const f = new Float32Array(a.count * a.itemSize);
    for (let i = 0; i < a.count; i++) for (let k = 0; k < a.itemSize; k++) f[i * a.itemSize + k] = a.getComponent(i, k);
    geo.setAttribute(name, new THREE.BufferAttribute(f, a.itemSize));
  }
  geo.applyMatrix4(source.matrixWorld);
  geo.computeBoundingBox();
  const bb = geo.boundingBox;
  const size = bb.getSize(new THREE.Vector3());
  geo.translate(-(bb.min.x + bb.max.x) / 2, -bb.min.y, -(bb.min.z + bb.max.z) / 2);

  const out = new Collector(lightmap);
  MAP.boxes.forEach((b, id) => {
    if (b.tex !== 'barrier') return;
    const [w, h, d] = [0, 1, 2].map((i) => b.max[i] - b.min[i]);
    const len = Math.max(w, d);
    const n = Math.max(1, Math.round(len / 1.75));
    for (let i = 0; i < n; i++) {
      const g = geo.clone().scale(len / n / size.x, h / size.y, Math.min(w, d) / size.z);
      if (i & 1) g.rotateY(Math.PI);
      g.translate(-len / 2 + ((i + 0.5) * len) / n, 0, 0);
      if (d > w) g.rotateY(Math.PI / 2);
      g.translate((b.min[0] + b.max[0]) / 2, b.min[1], (b.min[2] + b.max[2]) / 2);
      out.add('barrier', g, id, b.color, { keepUV: true });
    }
  });
  const src = source.material;
  Object.assign(mesh.material, { map: src.map, normalMap: src.normalMap, roughnessMap: src.roughnessMap, metalnessMap: src.metalnessMap, metalness: 0 });
  mesh.geometry.dispose();
  mesh.geometry = out.geometry('barrier');
}

// Fits the shadow camera tightly around the playable volume as seen from the sun.
function fitShadowCamera(sun) {
  const half = MAP.size / 2 + 1.2;
  const top = Math.max(...MAP.boxes.map((b) => b.max[1])) + 0.5;
  const view = new THREE.Matrix4().lookAt(sun.position, new THREE.Vector3(), new THREE.Vector3(0, 1, 0)).setPosition(sun.position).invert();
  const bounds = new THREE.Box3();
  const p = new THREE.Vector3();
  for (const x of [-half, half]) for (const y of [-0.5, top]) for (const z of [-half, half]) bounds.expandByPoint(p.set(x, y, z).applyMatrix4(view));
  Object.assign(sun.shadow.camera, { left: bounds.min.x, right: bounds.max.x, bottom: bounds.min.y, top: bounds.max.y, near: Math.max(0.5, -bounds.max.z - 1), far: -bounds.min.z + 1 });
  sun.shadow.camera.updateProjectionMatrix();
}
