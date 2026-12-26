// Weapon models, shared by the first-person view and by other players' hands.
// Barrels point toward -z, y is up, the origin is just above the trigger, units are meters.
//
// buildGun(id, { low }) returns a Group whose userData has: muzzle, sight (y of the sight line), grip and support (hand
// positions), eject (shell port) and optional moving parts: mag, pump, bolt.

import * as THREE from 'three';
import { mergeGeometries, toCreasedNormals } from 'three/addons/utils/BufferGeometryUtils.js';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { model } from './assets.js';
import { gunMaterials } from './gunmaterials.js';

const bevelWear = (k) => (k < 0.05 || k > 0.985 ? 0 : 1);
const boxWear = (x, y, z) => THREE.MathUtils.smoothstep(1 - Math.max(Math.abs(x), Math.abs(y), Math.abs(z)), 0.02, 0.2);

// Closed outline with rounded corners. points: [a, b, radius?]
function outline(points, path = new THREE.Shape()) {
  const pts = points.map(([a, b]) => new THREE.Vector2(a, b));
  points.forEach(([, , r = 0], i) => {
    const p = pts[i];
    const prev = pts[(i + pts.length - 1) % pts.length];
    const next = pts[(i + 1) % pts.length];
    const inR = Math.min(r, p.distanceTo(prev) * 0.49);
    const outR = Math.min(r, p.distanceTo(next) * 0.49);
    const from = p.clone().lerp(prev, inR / p.distanceTo(prev));
    if (i) path.lineTo(from.x, from.y);
    else path.moveTo(from.x, from.y);
    if (r) {
      const to = p.clone().lerp(next, outR / p.distanceTo(next));
      path.quadraticCurveTo(p.x, p.y, to.x, to.y);
    }
  });
  path.closePath();
  return path;
}

// Collects primitives per material and merges them, so a gun with ~100 parts costs a handful of draw calls.
export class Parts {
  constructor({ low = false } = {}) {
    this.low = low;
    this.lists = new Map();
  }

  // wear(nx, ny, nz) -> 0..1: how much finish has rubbed off (only on bevels). keepUv: the geometry has its own mapping.
  // smooth: blend normals of faces that meet at less than this angle.
  add(mat, geometry, { wear = null, keepUv = false, smooth = 0 } = {}) {
    const g = geometry.index ? geometry.toNonIndexed() : geometry;
    const p = g.attributes.position;
    let n = g.attributes.normal;
    const uv = keepUv ? g.attributes.uv.array : new Float32Array(p.count * 2);
    for (let i = 0; i < p.count && !keepUv; i += 3) {
      const a = [0, 0, 0].map((_, k) => Math.abs(n.getComponent(i, k) + n.getComponent(i + 1, k) + n.getComponent(i + 2, k)));
      const [u, v] = a[0] >= a[1] && a[0] >= a[2] ? [2, 1] : a[1] >= a[2] ? [2, 0] : [0, 1];
      for (let k = i; k < i + 3; k++) {
        uv[k * 2] = p.getComponent(k, u) * 5;
        uv[k * 2 + 1] = p.getComponent(k, v) * 5;
      }
    }
    const out = new THREE.BufferGeometry();
    out.setAttribute('position', p);
    out.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    const worn = new Float32Array(p.count);
    if (wear) for (let i = 0; i < p.count; i++) worn[i] = wear(n.getX(i), n.getY(i), n.getZ(i));
    if (smooth) n = toCreasedNormals(new THREE.BufferGeometry().setAttribute('position', p), smooth).attributes.normal;
    out.setAttribute('normal', n);
    out.setAttribute('wear', new THREE.BufferAttribute(worn, 1));
    if (!this.lists.has(mat)) this.lists.set(mat, []);
    this.lists.get(mat).push(out);
    return this;
  }

  box(mat, w, h, d, x, y, z, r = 0.003, rx = 0) {
    const g = r > 0 && !this.low ? new RoundedBoxGeometry(w, h, d, 2, Math.min(r, w * 0.45, h * 0.45, d * 0.45)) : new THREE.BoxGeometry(w, h, d);
    if (rx) g.rotateX(rx);
    return this.add(mat, g.translate(x, y, z), { wear: rx ? null : boxWear });
  }

  // Cylinder along z from z0 (rear) forward to z1
  tube(mat, r, z0, z1, x, y, { r2 = r, open = false, seg = 24 } = {}) {
    const g = new THREE.CylinderGeometry(r2, r, Math.abs(z1 - z0), this.low ? 8 : seg, 1, open).rotateX(-Math.PI / 2);
    return this.add(mat, g.translate(x, y, (z0 + z1) / 2));
  }

  // Side profile given as [forward, up, cornerRadius?] points, extruded to `width` with beveled edges
  profile(mat, points, width, { bevel = 0.004, x = 0, holes = [] } = {}) {
    const shape = outline(points);
    for (const h of holes) shape.holes.push(outline(h, new THREE.Path()));
    const g = new THREE.ExtrudeGeometry(shape, { depth: width - bevel * 2, bevelEnabled: !this.low, bevelThickness: bevel, bevelSize: bevel, bevelOffset: -bevel, bevelSegments: 1, curveSegments: this.low ? 1 : 5 });
    g.translate(0, 0, -(width - bevel * 2) / 2).rotateY(Math.PI / 2).translate(x, 0, 0);
    return this.add(mat, g, { smooth: 0.6, wear: (nx) => bevelWear(Math.abs(nx)) });
  }

  // Cross-section given as [x, y, cornerRadius?] points, extruded along z from z0 (rear) forward to z1
  along(mat, points, z0, z1, { bevel = 0.0015 } = {}) {
    const g = new THREE.ExtrudeGeometry(outline(points), { depth: Math.abs(z1 - z0) - bevel * 2, bevelEnabled: !this.low, bevelThickness: bevel, bevelSize: bevel, bevelOffset: -bevel, bevelSegments: 1, curveSegments: this.low ? 1 : 5 });
    g.translate(0, 0, Math.min(z0, z1) + bevel);
    return this.add(mat, g, { smooth: 0.6, wear: (nx, ny, nz) => bevelWear(Math.abs(nz)) });
  }

  // Lathe around the z axis at height y. points: [forward, radius]
  turn(mat, points, x, y, seg = 28) {
    const g = new THREE.LatheGeometry(points.map(([f, r]) => new THREE.Vector2(r, f)), this.low ? 10 : seg).rotateX(-Math.PI / 2);
    return this.add(mat, toCreasedNormals(g.translate(x, y, 0), 0.6), { wear: (nx, ny, nz) => bevelWear(Math.abs(nz)) });
  }

  // Organic shapes (stocks, grips): oval sections [forward, up, width, height] joined by smooth curves.
  // Height is measured across the path. n: 2 = ellipse, higher = squarer.
  sweep(mat, sections, { n = 2.6, rings = 36, seg = 30, scale = 5 } = {}) {
    if (this.low) [rings, seg] = [12, 8];
    const curve = (k) => {
      const c = new THREE.CatmullRomCurve3(sections.map((s, i) => new THREE.Vector3(s[k] ?? n, i, 0)), false, 'catmullrom', 0.5);
      return (t) => c.getPoint(t).x;
    };
    const [f, y, w, h, e] = [0, 1, 2, 3, 4].map(curve);
    const pos = [];
    const uv = [];
    const index = [];
    let length = 0;
    for (let i = 0; i <= rings; i++) {
      const t = i / rings;
      const lo = Math.max(0, t - 0.02);
      const hi = Math.min(1, t + 0.02);
      const df = f(hi) - f(lo);
      const dy = y(hi) - y(lo);
      const d = Math.hypot(df, dy) || 1;
      if (i) length += Math.hypot(f(t) - f(t - 1 / rings), y(t) - y(t - 1 / rings));
      const [cf, cy, cw, ch, ce] = [f(t), y(t), w(t), h(t), e(t)];
      const side = df < 0 ? -1 : 1; // keep "up" up, whichever way the path runs
      let around = 0;
      for (let j = 0; j <= seg; j++) {
        const a = (j / seg) * Math.PI * 2;
        const c = Math.cos(a);
        const s = Math.sin(a);
        const px = Math.sign(c) * Math.abs(c) ** (2 / ce) * cw * 0.5;
        const q = Math.sign(s) * Math.abs(s) ** (2 / ce) * ch * 0.5 * side;
        pos.push(px, cy + (q * df) / d, -(cf - (q * dy) / d));
        around = (j / seg) * (cw + ch) * 1.55;
        uv.push(length * scale, around * scale);
        if (i && j < seg) {
          const k = i * (seg + 1) + j;
          const m = k - seg - 1;
          if (side < 0) index.push(m, m + 1, k, k, m + 1, k + 1);
          else index.push(m, k, m + 1, k, k + 1, m + 1);
        }
      }
    }
    // Flat ends
    for (const [ring, flip] of [[0, 1], [rings, 0]]) {
      const base = pos.length / 3;
      const first = ring * (seg + 1);
      const t = ring / rings;
      pos.push(0, y(t), -f(t));
      uv.push(0, 0);
      for (let j = 0; j <= seg; j++) {
        pos.push(...pos.slice((first + j) * 3, (first + j) * 3 + 3));
        uv.push(pos[(first + j) * 3] * scale, pos[(first + j) * 3 + 1] * scale);
      }
      const ends = f(1) < f(0) ? flip : !flip;
      for (let j = 1; j <= seg; j++) index.push(base, ends ? base + j + 1 : base + j, ends ? base + j : base + j + 1);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    g.setIndex(index);
    g.computeVertexNormals();
    // The seam's two edges share a position; average their normals so it can't be seen
    const nor = g.attributes.normal;
    for (let i = 0; i <= rings; i++) {
      const a = i * (seg + 1);
      const b = a + seg;
      const v = new THREE.Vector3(nor.getX(a) + nor.getX(b), nor.getY(a) + nor.getY(b), nor.getZ(a) + nor.getZ(b)).normalize();
      nor.setXYZ(a, v.x, v.y, v.z);
      nor.setXYZ(b, v.x, v.y, v.z);
    }
    return this.add(mat, g, { keepUv: true });
  }

  // Pin or screw head across the gun, showing on both sides
  pin(mat, r, width, f, y, x = 0, seg = 16) {
    return this.add(mat, new THREE.CylinderGeometry(r, r, width, seg).rotateZ(Math.PI / 2).translate(x, y, -f));
  }

  build(group = new THREE.Group(), mats = gunMaterials()) {
    for (const [name, list] of this.lists) {
      const mesh = new THREE.Mesh(mergeGeometries(list), mats[name]);
      mesh.castShadow = name !== 'glass' && name !== 'dot' && name !== 'label';
      mesh.receiveShadow = true;
      if (name === 'glass') mesh.renderOrder = 3;
      group.add(mesh);
    }
    return group;
  }
}

const rail = (p, z0, z1, y, w = 0.0212) => {
  const h = w / 2;
  p.along('dark', [[-h * 0.72, y - 0.004], [h * 0.72, y - 0.004], [h * 0.72, y], [h, y + 0.0022], [-h, y + 0.0022], [-h * 0.72, y]], z0, z1, { bevel: 0.0004 });
  for (let z = z0 - 0.004; z > z1 + 0.003; z -= 0.01) {
    p.along('dark', [[-h, y + 0.0018], [h, y + 0.0018], [h, y + 0.004], [h * 0.76, y + 0.0062], [-h * 0.76, y + 0.0062], [-h, y + 0.004]], z, z - 0.0053, { bevel: 0.0004 });
  }
};

// Rounded slot (seen from the side) as a thin dark inset. Centered at [forward, up].
const slot = (p, x, f, y, length, height, mat = 'cavity') => {
  const [l, h] = [length / 2, height / 2];
  p.profile(mat, [[f - l, y - h, h], [f + l, y - h, h], [f + l, y + h, h], [f - l, y + h, h]], 0.0016, { bevel: 0.0003, x });
};

function rifle(simple) {
  const g = new THREE.Group();
  const p = new Parts({ low: simple });
  const BORE = 0.036;
  // Upper receiver: a slab with the round bolt tunnel bulging out of it
  p.profile('dark', [[-0.092, 0.017], [-0.092, 0.05, 0.007], [-0.083, 0.0575, 0.004], [0.128, 0.0575, 0.002], [0.128, 0.0155, 0.003], [0.05, 0.0155]], 0.0315, { bevel: 0.0016 });
  p.turn('dark', [[-0.09, 0], [-0.09, 0.0168], [-0.087, 0.0182], [0.126, 0.0182], [0.128, 0.0168], [0.128, 0]], 0, BORE);
  // Ejection port with the bolt carrier inside, open dust cover, brass deflector, forward assist
  slot(p, 0.0178, 0.045, 0.04, 0.066, 0.02);
  p.box('bright', 0.002, 0.0125, 0.058, 0.0182, 0.0395, -0.045, 0.0008);
  for (const z of [-0.026, -0.05]) p.box('cavity', 0.001, 0.0128, 0.0012, 0.0191, 0.0395, z, 0);
  p.add('steel', new RoundedBoxGeometry(0.0016, 0.021, 0.064, 1, 0.0007).rotateZ(0.5).translate(0.0235, 0.0195, -0.045));
  p.tube('steel', 0.0016, -0.01, -0.082, 0.0186, 0.0285, { seg: 10 });
  p.profile('dark', [[-0.004, 0.034, 0.003], [-0.004, 0.052, 0.004], [0.008, 0.049, 0.002], [0.0095, 0.036, 0.002]], 0.01, { bevel: 0.002, x: 0.018 });
  p.add('dark', new THREE.CylinderGeometry(0.0068, 0.0074, 0.03, 18).rotateX(Math.PI / 2).rotateY(0.42).translate(0.0205, 0.037, 0.04));
  p.add('steel', new THREE.CylinderGeometry(0.0052, 0.0056, 0.009, 18).rotateX(Math.PI / 2).rotateY(0.42).translate(0.0285, 0.037, 0.0585));
  // Charging handle
  p.box('dark', 0.012, 0.007, 0.03, 0, 0.0555, 0.088, 0.0015);
  p.profile('dark', [[-0.1, 0.0515, 0.002], [-0.1, 0.0595, 0.002], [-0.089, 0.0595, 0.002], [-0.089, 0.0515, 0.002]], 0.043, { bevel: 0.0015 });
  p.box('steel', 0.012, 0.006, 0.012, -0.0185, 0.0555, 0.091, 0.002);
  // Lower receiver, flared magazine well, buffer tower
  p.profile('dark', [[-0.106, 0.0175, 0.004], [0.128, 0.0175, 0.002], [0.128, 0.001, 0.004], [0.119, -0.004, 0.003], [0.119, -0.045, 0.003], [0.048, -0.049, 0.003], [0.045, -0.018, 0.006], [0.03, -0.0135, 0.004], [-0.045, -0.0135, 0.003], [-0.066, -0.019, 0.004], [-0.082, -0.013, 0.006], [-0.106, 0.004, 0.01]], 0.0285, { bevel: 0.0018 });
  p.profile('dark', [[0.043, -0.004, 0.003], [0.122, 0.0, 0.003], [0.122, -0.047, 0.003], [0.117, -0.053, 0.003], [0.05, -0.0565, 0.003], [0.045, -0.052, 0.003]], 0.0325, { bevel: 0.002 });
  p.turn('dark', [[-0.108, 0], [-0.108, 0.0178], [-0.105, 0.0192], [-0.088, 0.0192], [-0.086, 0.018], [-0.086, 0]], 0, BORE);
  for (const [f, y, r] of [[-0.088, 0.0085, 0.0042], [0.108, 0.0085, 0.0042], [0.012, 0.0005, 0.0026], [-0.022, 0.003, 0.0026]]) {
    p.pin('steel', r, 0.0302, f, y);
    p.pin('cavity', r * 0.42, 0.0306, f, y);
  }
  // Left: safety lever, bolt catch, roll marks. Right: magazine release in its fence
  p.pin('steel', 0.0052, 0.034, -0.043, 0.002);
  p.box('steel', 0.0035, 0.006, 0.021, -0.0172, 0.002, 0.034, 0.0014, -0.12);
  p.box('steel', 0.004, 0.026, 0.0062, -0.016, 0.0, -0.038, 0.0014);
  p.box('steel', 0.006, 0.0095, 0.0125, -0.0175, 0.0135, -0.0385, 0.002);
  p.profile('dark', [[0.022, -0.009, 0.003], [0.022, 0.012, 0.003], [0.044, 0.012, 0.003], [0.044, -0.009, 0.003]], 0.004, { bevel: 0.001, x: 0.0152 });
  p.box('steel', 0.004, 0.0085, 0.0125, 0.0178, 0.0015, -0.033, 0.0015);
  for (const y of [-0.0015, 0.0015, 0.0045]) p.box('cavity', 0.0004, 0.0008, 0.01, 0.0199, y, -0.033, 0);
  p.add('label', new THREE.PlaneGeometry(0.054, 0.0135).rotateY(-Math.PI / 2).translate(-0.01655, -0.026, -0.083), { keepUv: true });
  // Curved trigger and guard
  p.profile('steel', [[-0.006, -0.01], [-0.0035, -0.026, 0.008], [0.0045, -0.0385, 0.001], [0.0075, -0.036, 0.001], [0.0025, -0.025, 0.008], [0.002, -0.01]], 0.0065, { bevel: 0.0012 });
  p.profile('dark', [[-0.049, -0.01], [-0.046, -0.05, 0.012], [0.05, -0.05, 0.008], [0.05, -0.046], [-0.0405, -0.046, 0.009], [-0.043, -0.01]], 0.0135, { bevel: 0.001 });
  // Pistol grip
  p.sweep('polymer', [[-0.05, -0.008, 0.026, 0.044], [-0.063, -0.03, 0.0275, 0.044], [-0.077, -0.06, 0.03, 0.045], [-0.088, -0.09, 0.0305, 0.044], [-0.098, -0.119, 0.031, 0.05]], { n: 3 });
  p.sweep('polymer', [[-0.0975, -0.118, 0.032, 0.052], [-0.099, -0.1225, 0.032, 0.052]], { n: 3, rings: 3 });
  for (const x of [-0.0148, 0.0148]) for (let i = 0; i < 11; i++) p.box('rubber', 0.0022, 0.0022, 0.03, x, -0.036 - i * 0.0065, 0.0655 + i * 0.0025, 0.0008, 0.35);
  // Buffer tube, castle nut, collapsible stock
  p.turn('dark', [[-0.29, 0], [-0.29, 0.0135], [-0.287, 0.0148], [-0.105, 0.0148], [-0.105, 0]], 0, BORE);
  p.turn('steel', [[-0.12, 0.0148], [-0.12, 0.0182], [-0.1105, 0.0182], [-0.1095, 0.0148]], 0, BORE, 20);
  for (let i = 0; i < 10; i++) {
    const a = (i / 10) * Math.PI * 2;
    p.add('cavity', new THREE.BoxGeometry(0.0035, 0.002, 0.004).translate(0, 0.0176, 0).rotateZ(a).translate(0, BORE, 0.1185));
  }
  p.box('dark', 0.009, 0.007, 0.17, 0, 0.0195, 0.2, 0.002);
  for (let i = 0; i < 4; i++) p.add('cavity', new THREE.CylinderGeometry(0.003, 0.003, 0.001, 12).translate(0, 0.0157, 0.135 + i * 0.018));
  p.sweep('polymer', [[-0.183, 0.0365, 0.038, 0.038], [-0.2, 0.0365, 0.041, 0.042], [-0.27, 0.0362, 0.043, 0.045], [-0.337, 0.036, 0.042, 0.048]], { n: 3, rings: 16 });
  p.profile('polymer', [[-0.19, 0.03], [-0.338, 0.03], [-0.343, -0.074, 0.01], [-0.325, -0.0815, 0.008], [-0.306, -0.066, 0.02], [-0.283, -0.026, 0.03], [-0.225, 0.006, 0.02], [-0.19, 0.012, 0.006]], 0.03, { bevel: 0.0055, holes: [[[-0.256, 0.0095, 0.004], [-0.318, 0.0095, 0.006], [-0.322, -0.036, 0.006], [-0.303, -0.028, 0.012]]] });
  p.profile('polymer', [[-0.205, 0.0125, 0.003], [-0.245, 0.006, 0.003], [-0.242, -0.002, 0.003], [-0.202, 0.004, 0.003]], 0.012, { bevel: 0.002 });
  p.sweep('rubber', [[-0.337, 0.0615, 0.03, 0.012], [-0.3425, 0.045, 0.037, 0.016], [-0.3445, -0.01, 0.037, 0.0165], [-0.3435, -0.065, 0.036, 0.016], [-0.339, -0.083, 0.028, 0.012]], { n: 3.5 });
  for (let i = 0; i < 9; i++) p.box('cavity', 0.028, 0.0016, 0.002, 0, 0.042 - i * 0.0125, 0.3518, 0);
  for (const x of [-0.0215, 0.0215]) {
    p.pin('steel', 0.0065, 0.002, -0.212, 0.036, x);
    p.pin('cavity', 0.0042, 0.0024, -0.212, 0.036, x);
  }
  // Free-float handguard with M-LOK slots on the sides, the diagonals and the bottom
  const [hw, top, low] = [0.0215, 0.0565, 0.0065];
  p.along('dark', [[-0.012, top, 0.002], [0.012, top, 0.002], [hw, top - 0.013, 0.004], [hw, low + 0.012, 0.004], [0.0105, low, 0.004], [-0.0105, low, 0.004], [-hw, low + 0.012, 0.004], [-hw, top - 0.013, 0.004]], -0.1285, -0.425, { bevel: 0.0018 });
  p.turn('steel', [[0.1275, 0.012], [0.1275, 0.0195], [0.1315, 0.0195], [0.1315, 0.012]], 0, BORE);
  for (let i = 0; i < 7; i++) {
    const f = 0.158 + i * 0.0395;
    for (const s of [-1, 1]) {
      slot(p, s * (hw - 0.0004), f, 0.031, 0.031, 0.0072);
      p.add('cavity', new RoundedBoxGeometry(0.0062, 0.001, 0.029, 2, 0.0004).rotateZ(-s * 0.94).translate(s * 0.0168, 0.0499, -f));
    }
    p.box('cavity', 0.0072, 0.001, 0.031, 0, low + 0.0001, -f, 0.0004);
  }
  for (const f of [0.137, 0.148]) for (const x of [-hw, hw]) {
    p.pin('steel', 0.003, 0.0016, f, 0.0165, x, 6);
  }
  rail(p, 0.086, -0.425, 0.059);
  // Barrel, gas tube, birdcage flash hider
  p.turn('steel', [[0.4, 0], [0.4, 0.0094], [0.462, 0.0094], [0.4635, 0.0086], [0.512, 0.0086], [0.512, 0]], 0, BORE);
  p.turn('steel', [[0.508, 0.0086], [0.508, 0.0108], [0.5115, 0.0108], [0.5125, 0.0095]], 0, BORE);
  p.turn('steel', [[0.513, 0.009], [0.514, 0.0109], [0.525, 0.0109], [0.527, 0.0105], [0.562, 0.0105], [0.565, 0.0094], [0.565, 0.0062], [0.545, 0.0055], [0.545, 0]], 0, BORE);
  p.turn('cavity', [[0.5456, 0.0055], [0.5456, 0]], 0, BORE);
  for (let i = 0; i < 5; i++) p.add('cavity', new THREE.CapsuleGeometry(0.0014, 0.021, 3, 8).rotateX(Math.PI / 2).translate(0, 0.0098, -0.5435).rotateZ((i - 2) * 1.05).translate(0, BORE, 0));
  // Angled foregrip
  p.profile('polymer', [[0.245, 0.007], [0.355, 0.007], [0.352, -0.003, 0.006], [0.31, -0.034, 0.014], [0.288, -0.041, 0.008], [0.272, -0.034, 0.01], [0.262, -0.006, 0.012]], 0.0265, { bevel: 0.0055 });
  for (let i = 0; i < 7; i++) p.box('rubber', 0.0272, 0.0018, 0.012, 0, -0.03 + i * 0.0045, -0.29 - i * 0.0022, 0.0006, 0.5);
  // Folded backup sights
  for (const f of [-0.066, 0.4]) {
    p.box('dark', 0.024, 0.009, 0.026, 0, 0.0685, -f, 0.002);
    p.box('dark', 0.014, 0.006, 0.032, 0, 0.0745, -f - 0.006, 0.002);
    p.pin('steel', 0.0032, 0.029, f, 0.0685);
  }
  // Red dot sight: clamp mount, turned tube, turrets, coated lens
  const AXIS = 0.108;
  p.profile('dark', [[-0.032, 0.062, 0.002], [-0.032, 0.074, 0.003], [-0.024, 0.093, 0.004], [0.012, 0.093, 0.004], [0.018, 0.074, 0.003], [0.018, 0.062, 0.002]], 0.019, { bevel: 0.0018, holes: [[[-0.021, 0.073, 0.002], [0.009, 0.073, 0.002], [0.005, 0.0845, 0.002], [-0.018, 0.0845, 0.002]]] });
  p.box('dark', 0.03, 0.0095, 0.05, 0, 0.0655, 0.007, 0.002);
  for (const f of [-0.02, 0.006]) {
    p.pin('steel', 0.0048, 0.007, f, 0.0655, 0.0175, 6);
    p.pin('cavity', 0.0022, 0.0074, f, 0.0655, 0.0175, 6);
  }
  p.turn('dark', [[-0.047, 0.0168], [-0.047, 0.0198], [-0.0455, 0.0208], [-0.036, 0.0208], [-0.034, 0.0192], [0.014, 0.0192], [0.017, 0.0208], [0.031, 0.0208], [0.033, 0.0198], [0.033, 0.0168]], 0, AXIS, 40);
  p.turn('rubber', [[0.033, 0.0168], [-0.047, 0.0168]], 0, AXIS, 40);
  for (const [f0, f1] of [[-0.044, -0.0425], [-0.04, -0.0385], [0.0205, 0.022], [0.0245, 0.026]]) p.turn('cavity', [[f0, 0.0208], [f0, 0.02095], [f1, 0.02095], [f1, 0.0208]], 0, AXIS, 40);
  const cap = (rot) => {
    const c = new THREE.LatheGeometry([[0, 0.0176], [0.0088, 0.0176], [0.0088, 0.021], [0.0076, 0.0215], [0.0076, 0.0285], [0.0068, 0.0295], [0, 0.0295]].map(([r, h]) => new THREE.Vector2(r, h)), 20);
    p.add('dark', toCreasedNormals(c.rotateZ(rot).translate(0, AXIS, 0.008), 0.6));
    p.add('cavity', new THREE.BoxGeometry(0.0105, 0.0006, 0.0016).translate(0, 0.0296, 0).rotateZ(rot).translate(0, AXIS, 0.008));
  };
  cap(0);
  cap(-Math.PI / 2);
  p.add('glass', new THREE.CircleGeometry(0.0168, 32).translate(0, AXIS, -0.026));
  p.add('dot', new THREE.CircleGeometry(0.0008, 14).translate(0, AXIS, -0.0245));
  p.build(g);

  // Curved, ribbed magazine
  const mag = new Parts({ low: simple });
  mag.profile('polymer', [[0.052, -0.035], [0.116, -0.035], [0.118, -0.09, 0.05], [0.138, -0.178, 0.003], [0.075, -0.194, 0.003], [0.056, -0.11, 0.05]], 0.0235, { bevel: 0.003 });
  for (const x of [-0.0118, 0.0118]) {
    for (const f of [0.0, 0.0155, 0.031]) mag.profile('polymer', [[0.066 + f, -0.062, 0.002], [0.072 + f, -0.062, 0.002], [0.0745 + f, -0.1, 0.04], [0.0925 + f, -0.172 + f * 0.12, 0.002], [0.0865 + f, -0.1735 + f * 0.12, 0.002], [0.068 + f, -0.1, 0.04]], 0.002, { bevel: 0.0007, x });
  }
  mag.profile('polymer', [[0.07, -0.1905, 0.003], [0.142, -0.172, 0.004], [0.1445, -0.182, 0.004], [0.0725, -0.2015, 0.004]], 0.0295, { bevel: 0.0028 });
  const m = mag.build();
  g.add(m);
  g.userData = { mag: m, muzzle: [0, BORE, -0.57], sight: AXIS, adsZ: -0.3, grip: [0, -0.055, 0.074], support: [0, 0.002, -0.29], eject: [0.03, 0.045, -0.045] };
  return g;
}

function shotgun(simple) {
  const g = new THREE.Group();
  const p = new Parts({ low: simple });
  // Milled receiver with a rounded top
  p.along('blued', [[-0.0185, -0.009, 0.004], [0.0185, -0.009, 0.004], [0.0185, 0.0665, 0.017], [-0.0185, 0.0665, 0.017]], 0.062, -0.142, { bevel: 0.0014 });
  p.sweep('blued', [[-0.06, 0.0288, 0.037, 0.0755, 5], [-0.078, 0.0262, 0.0366, 0.07, 4.6], [-0.094, 0.0205, 0.0355, 0.0565, 4], [-0.104, 0.017, 0.034, 0.047, 3.6]], { rings: 14 });
  slot(p, 0.0182, 0.055, 0.038, 0.078, 0.024);
  p.box('bright', 0.0016, 0.0165, 0.066, 0.0186, 0.0385, -0.054, 0.0008);
  p.box('cavity', 0.001, 0.0168, 0.0012, 0.0193, 0.0385, -0.038, 0);
  p.box('steel', 0.002, 0.005, 0.016, 0.0192, 0.0415, -0.077, 0.0008);
  p.box('cavity', 0.024, 0.002, 0.085, 0, -0.0093, -0.078, 0.0006);
  p.box('steel', 0.019, 0.0016, 0.074, 0, -0.0102, -0.078, 0.0006);
  for (const [f, y] of [[-0.03, 0.0015], [0.024, 0.0015]]) {
    p.pin('steel', 0.0034, 0.0382, f, y);
    p.pin('cavity', 0.0014, 0.0386, f, y);
  }
  p.pin('steel', 0.0038, 0.044, -0.044, -0.014); // safety button
  // Trigger group
  p.profile('dark', [[-0.076, -0.006], [-0.076, -0.0125, 0.004], [-0.058, -0.02, 0.008], [-0.047, -0.047, 0.012], [0.012, -0.049, 0.014], [0.026, -0.02, 0.012], [0.034, -0.006]], 0.0145, { bevel: 0.002, holes: [[[-0.05, -0.014, 0.004], [-0.0425, -0.0435, 0.01], [0.01, -0.0452, 0.012], [0.0205, -0.014, 0.006]]] });
  p.profile('steel', [[-0.022, -0.01], [-0.0195, -0.025, 0.008], [-0.012, -0.0385, 0.001], [-0.009, -0.036, 0.001], [-0.0145, -0.024, 0.008], [-0.014, -0.01]], 0.0075, { bevel: 0.0014 });
  // Barrel with ring clamp, magazine tube and cap
  p.turn('blued', [[0.138, 0], [0.138, 0.0152], [0.158, 0.0152], [0.172, 0.0126], [0.3, 0.0119], [0.6455, 0.0113], [0.647, 0.0102], [0.647, 0.0092], [0.62, 0.0092], [0.62, 0]], 0, 0.048, 32);
  p.turn('cavity', [[0.6205, 0.0092], [0.6205, 0]], 0, 0.048, 32);
  p.turn('blued', [[0.14, 0], [0.14, 0.0126], [0.556, 0.0126], [0.556, 0]], 0, 0.0165, 32);
  p.turn('steel', [[0.555, 0], [0.555, 0.0148], [0.558, 0.0156], [0.579, 0.0156], [0.583, 0.014], [0.586, 0.008], [0.587, 0]], 0, 0.0165, 32);
  for (let i = 0; i < 16; i++) p.add('cavity', new THREE.BoxGeometry(0.0014, 0.0008, 0.016).translate(0, 0.0156, 0).rotateZ((i / 16) * Math.PI * 2).translate(0, 0.0165, -0.5685));
  p.profile('steel', [[0.524, 0.0165], [0.524, 0.05, 0.006], [0.543, 0.05, 0.006], [0.543, 0.0165]], 0.011, { bevel: 0.0018 });
  for (const [y, r] of [[0.0165, 0.0126], [0.048, 0.0116]]) p.turn('steel', [[0.522, r], [0.522, r + 0.0026], [0.5235, r + 0.0034], [0.5435, r + 0.0034], [0.545, r + 0.0026], [0.545, r]], 0, y, 32);
  p.turn('steel', [[0.532, 0], [0.532, 0.0045], [0.5355, 0.0045], [0.5355, 0]], 0.0165, 0.0325, 12); // sling swivel
  // Ghost ring rear sight on a short rail, fiber optic front sight
  rail(p, 0.045, -0.12, 0.0675, 0.019);
  p.box('dark', 0.022, 0.0085, 0.03, 0, 0.0745, 0.02, 0.002);
  p.add('dark', new THREE.TorusGeometry(0.0082, 0.0019, 12, 32).translate(0, 0.0875, 0.02));
  for (const x of [-0.0112, 0.0112]) p.profile('dark', [[-0.029, 0.074], [-0.027, 0.094, 0.004], [-0.015, 0.094, 0.004], [-0.009, 0.074]], 0.0026, { bevel: 0.0006, x });
  p.pin('steel', 0.0028, 0.03, -0.012, 0.0755);
  p.profile('steel', [[0.594, 0.057], [0.6, 0.0815, 0.002], [0.626, 0.0855, 0.002], [0.63, 0.057]], 0.0052, { bevel: 0.0008 });
  p.add('dot', new THREE.CylinderGeometry(0.0014, 0.0014, 0.016, 10).rotateX(Math.PI / 2).translate(0, 0.0872, -0.614));
  // Walnut stock and recoil pad
  p.sweep('wood', [[-0.1, 0.0165, 0.034, 0.046, 3.4], [-0.118, 0.009, 0.0345, 0.045, 3], [-0.15, -0.006, 0.0335, 0.041, 2.4], [-0.182, -0.017, 0.0335, 0.046, 2.3], [-0.225, -0.022, 0.0365, 0.066, 2.4], [-0.29, -0.0285, 0.04, 0.094, 2.6], [-0.352, -0.036, 0.0405, 0.118, 2.8]], { rings: 48 });
  p.sweep('dark', [[-0.351, -0.036, 0.0408, 0.1186, 2.8], [-0.355, -0.0365, 0.0408, 0.1192, 2.8]], { rings: 2 });
  p.sweep('rubber', [[-0.3545, -0.0365, 0.041, 0.1195, 2.8], [-0.372, -0.038, 0.041, 0.12, 2.8], [-0.379, -0.0385, 0.036, 0.114, 2.6]], { rings: 10 });
  for (let i = 0; i < 9; i++) p.box('cavity', 0.0412, 0.0035, 0.008, 0, 0.004 - i * 0.0105, 0.3635, 0.001);
  p.pin('steel', 0.003, 0.0385, -0.32, -0.07);
  // Side saddle with spare shells
  p.profile('dark', [[-0.034, 0.002, 0.003], [-0.034, 0.057, 0.004], [0.09, 0.057, 0.004], [0.09, 0.002, 0.003]], 0.003, { bevel: 0.0008, x: -0.0202 });
  p.profile('polymer', [[-0.032, 0.021, 0.003], [-0.032, 0.041, 0.003], [0.088, 0.041, 0.003], [0.088, 0.021, 0.003]], 0.012, { bevel: 0.002, x: -0.0265 });
  for (let i = 0; i < 5; i++) {
    const [x, z] = [-0.0318, 0.0195 - i * 0.0236];
    const shell = (mat, pts) => p.add(mat, toCreasedNormals(new THREE.LatheGeometry(pts.map(([y, r]) => new THREE.Vector2(r, y)), 20).translate(x, 0, z), 0.6));
    shell('red', [[0.012, 0.0099], [0.0585, 0.0099], [0.0612, 0.0088], [0.0612, 0.0066], [0.0592, 0.0058], [0.0585, 0]]);
    shell('brass', [[-0.002, 0], [-0.002, 0.0108], [-0.0002, 0.0112], [0.0008, 0.0102], [0.0125, 0.0102], [0.0135, 0.0099]]);
  }
  p.build(g);

  // Ribbed walnut forend on its action bars
  const pump = new Parts({ low: simple });
  pump.sweep('wood', [[0.236, 0.0135, 0.036, 0.036, 3], [0.243, 0.013, 0.043, 0.042, 3], [0.27, 0.0125, 0.0465, 0.046, 3], [0.38, 0.0125, 0.0465, 0.046, 3], [0.408, 0.0135, 0.043, 0.041, 3], [0.416, 0.014, 0.036, 0.035, 3]], { rings: 40 });
  for (let i = 0; i < 11; i++) pump.sweep('cavity', [[0.272 + i * 0.0104, 0.0125, 0.0476, 0.0471, 3], [0.2742 + i * 0.0104, 0.0125, 0.0476, 0.0471, 3]], { rings: 1 });
  for (const x of [-0.0138, 0.0138]) pump.box('steel', 0.0024, 0.009, 0.12, x, 0.0165, -0.18, 0.0008);
  const m = pump.build();
  g.add(m);
  g.userData = { pump: m, muzzle: [0, 0.048, -0.65], sight: 0.0875, adsZ: -0.32, grip: [0, -0.03, 0.115], support: [0, -0.002, -0.32], eject: [0.03, 0.04, -0.05] };
  return g;
}

let stubPrototype = null;
function sniperStub() {
  if (stubPrototype) return stubPrototype;
  const p = new Parts();
  p.sweep('wood', [[-0.4, -0.04, 0.04, 0.12], [-0.12, -0.01, 0.036, 0.05], [0.1, 0.0, 0.044, 0.05], [0.42, 0.008, 0.034, 0.03]]);
  p.tube('steel', 0.01, 0.1, -0.8, 0, 0.035);
  stubPrototype = p.build();
  return stubPrototype;
}

let warm = async () => {};
export const warmModels = (compile) => {
  warm = compile;
};

let scanReady = null;
function sniperScan() {
  scanReady ??= model('sniper.glb').then(async (scan) => {
    if (!scan) return null;
    scan.traverse((o) => {
      if (o.isMesh) o.castShadow = o.receiveShadow = true;
    });
    await warm(scan).catch((err) => console.warn('Sniper warm-up failed', err));
    return scan;
  });
  return scanReady;
}

function sniper() {
  const g = new THREE.Group();
  const stub = sniperStub().clone();
  g.add(stub);
  g.userData = { muzzle: [0, 0.031, -0.87], sight: 0.082, adsZ: -0.3, grip: [0, -0.03, 0.1], support: [0.008, 0.004, -0.27], eject: [0.03, 0.05, -0.02] };
  sniperScan().then((scan) => {
    if (!scan) return;
    const rifle3d = scan.clone(true);
    rifle3d.rotation.y = Math.PI / 2;
    rifle3d.position.set(0, 0, -0.27);
    const bolt = [];
    rifle3d.traverse((o) => {
      if (/bolt_[ab]$/.test(o.name)) bolt.push(o);
    });
    for (const b of bolt) b.userData.homeX = b.position.x;
    g.userData.bolt = bolt;
    g.remove(stub);
    g.add(rifle3d);
  });
  return g;
}

export const BUILDERS = { rifle, shotgun, sniper };
const prototypes = new Map();

// Every call returns a separate model (moving parts are independent) that shares geometry and materials.
export function buildGun(id, { low = false } = {}) {
  const make = BUILDERS[id] || rifle;
  if (make === sniper) return sniper();
  if (!prototypes.has(make)) prototypes.set(make, {});
  const proto = (prototypes.get(make)[low ? 'low' : 'full'] ??= make(low));
  const g = proto.clone(true);
  g.userData = { ...proto.userData };
  for (const part of ['mag', 'pump']) if (proto.userData[part]) g.userData[part] = g.children[proto.children.indexOf(proto.userData[part])];
  return g;
}
