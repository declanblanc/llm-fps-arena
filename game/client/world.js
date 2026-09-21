// Builds the static scene: sky, fog, lights, and map boxes with procedural pixel textures.

import * as THREE from 'three';
import { MAP } from '../shared/map.js';

const TEX_SCALE = { floor: 4, wall: 2, crate: 1, block: 1 };

function makeTexture(kind) {
  const size = 32;
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d');
  const rand = mulberry32(kind.length * 9973);
  const shade = (v) => `rgb(${v},${v},${v})`;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      g.fillStyle = shade(Math.floor(225 + rand() * 30));
      g.fillRect(x, y, 1, 1);
    }
  }
  g.fillStyle = shade(170);
  if (kind === 'floor') {
    g.fillRect(0, 0, size, 1);
    g.fillRect(0, 0, 1, size);
    g.fillRect(0, 16, size, 1);
    g.fillRect(16, 0, 1, size);
  } else if (kind === 'wall') {
    for (let row = 0; row < 4; row++) {
      const y = row * 8;
      g.fillRect(0, y, size, 1);
      const off = row % 2 ? 8 : 0;
      for (let x = off; x < size + 8; x += 16) g.fillRect(x % size, y, 1, 8);
    }
  } else if (kind === 'crate') {
    g.fillStyle = shade(150);
    g.fillRect(0, 0, size, 3);
    g.fillRect(0, size - 3, size, 3);
    g.fillRect(0, 0, 3, size);
    g.fillRect(size - 3, 0, 3, size);
    for (let i = 3; i < size - 3; i++) {
      g.fillRect(i, i, 2, 2);
      g.fillRect(size - i - 2, i, 2, 2);
    }
  } else {
    g.fillStyle = shade(190);
    g.fillRect(0, 0, size, 2);
    g.fillRect(0, 0, 2, size);
    g.fillStyle = shade(255);
    g.fillRect(size - 2, 0, 2, size);
    g.fillRect(0, size - 2, size, 2);
  }
  const tex = new THREE.CanvasTexture(c);
  tex.magFilter = THREE.NearestFilter;
  tex.minFilter = THREE.NearestMipmapLinearFilter;
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function mulberry32(a) {
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Scale box UVs so textures tile at a constant world size instead of stretching.
function scaleUVs(geo, w, h, d, scale) {
  const uv = geo.attributes.uv;
  // BoxGeometry face order: +x, -x, +y, -y, +z, -z (4 vertices each)
  const dims = [[d, h], [d, h], [w, d], [w, d], [w, h], [w, h]];
  for (let face = 0; face < 6; face++) {
    const [su, sv] = dims[face];
    for (let i = 0; i < 4; i++) {
      const idx = face * 4 + i;
      uv.setXY(idx, (uv.getX(idx) * su) / scale, (uv.getY(idx) * sv) / scale);
    }
  }
  uv.needsUpdate = true;
}

// Concatenates indexed box geometries (position, normal, uv, color) into one geometry.
function mergeBoxes(geos) {
  let vertexCount = 0;
  let indexCount = 0;
  for (const g of geos) {
    vertexCount += g.attributes.position.count;
    indexCount += g.index.count;
  }
  const merged = new THREE.BufferGeometry();
  for (const name of ['position', 'normal', 'uv', 'color']) {
    const size = geos[0].attributes[name].itemSize;
    const array = new Float32Array(vertexCount * size);
    let offset = 0;
    for (const g of geos) {
      array.set(g.attributes[name].array, offset * size);
      offset += g.attributes[name].count;
    }
    merged.setAttribute(name, new THREE.BufferAttribute(array, size));
  }
  const index = new Uint32Array(indexCount);
  let vertexOffset = 0;
  let indexOffset = 0;
  for (const g of geos) {
    const src = g.index.array;
    for (let i = 0; i < src.length; i++) index[indexOffset + i] = src[i] + vertexOffset;
    indexOffset += src.length;
    vertexOffset += g.attributes.position.count;
    g.dispose();
  }
  merged.setIndex(new THREE.BufferAttribute(index, 1));
  merged.computeBoundingSphere();
  return merged;
}

export function buildWorld(scene) {
  scene.background = new THREE.Color(MAP.skyColor);
  scene.fog = new THREE.Fog(MAP.fogColor, MAP.fogNear, MAP.fogFar);

  const hemi = new THREE.HemisphereLight(0xeaf6ff, 0x8a7a5a, 1.5);
  scene.add(hemi);

  const sun = new THREE.DirectionalLight(0xfff4e0, 2.2);
  sun.position.set(30, 60, 20);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  const s = MAP.size / 2 + 5;
  Object.assign(sun.shadow.camera, { left: -s, right: s, top: s, bottom: -s, near: 1, far: 150 });
  sun.shadow.bias = -0.0005;
  scene.add(sun);

  // The map is static, so all boxes that share a texture are merged into one mesh, with each box's color stored
  // as vertex colors. One mesh per box cost ~130 draw calls a frame (counting the shadow pass); this is 7.
  const byKind = new Map();
  const color = new THREE.Color();
  for (const b of MAP.boxes) {
    const w = b.max[0] - b.min[0];
    const h = b.max[1] - b.min[1];
    const d = b.max[2] - b.min[2];
    const kind = b.tex || 'block';
    const geo = new THREE.BoxGeometry(w, h, d);
    scaleUVs(geo, w, h, d, TEX_SCALE[kind] || 1);
    geo.translate((b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2, (b.min[2] + b.max[2]) / 2);
    color.set(b.color);
    const colors = new Float32Array(geo.attributes.position.count * 3);
    for (let i = 0; i < colors.length; i += 3) {
      colors[i] = color.r;
      colors[i + 1] = color.g;
      colors[i + 2] = color.b;
    }
    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    if (!byKind.has(kind)) byKind.set(kind, []);
    byKind.get(kind).push(geo);
  }

  const group = new THREE.Group();
  const meshes = [];
  for (const [kind, geos] of byKind) {
    const mat = new THREE.MeshLambertMaterial({ vertexColors: true, map: makeTexture(kind) });
    const mesh = new THREE.Mesh(mergeBoxes(geos), mat);
    mesh.castShadow = kind !== 'floor';
    mesh.receiveShadow = true;
    mesh.userData.kind = kind;
    group.add(mesh);
    meshes.push(mesh);
  }
  scene.add(group);

  return { group, meshes, sun, hemi };
}
