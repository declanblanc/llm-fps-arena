// Materials and generated textures for the weapons in gunmodels.js.
// Edges of machined parts carry a `wear` vertex attribute; the shader rubs the finish off there in irregular patches.

import * as THREE from 'three';

// Tileable value noise in 0..1. px, py: number of cells across the texture.
function noise(px, py, seed) {
  const cells = new Float32Array(px * py);
  let s = seed * 7919 + 13;
  for (let i = 0; i < cells.length; i++) cells[i] = (s = (s * 16807) % 2147483647) / 2147483647;
  return (u, v) => {
    const x = u * px;
    const y = v * py;
    const x0 = Math.floor(x);
    const y0 = Math.floor(y);
    const fx = x - x0;
    const fy = y - y0;
    const sx = fx * fx * (3 - 2 * fx);
    const sy = fy * fy * (3 - 2 * fy);
    const at = (a, b) => cells[(((b % py) + py) % py) * px + (((a % px) + px) % px)];
    const top = at(x0, y0) + (at(x0 + 1, y0) - at(x0, y0)) * sx;
    const bottom = at(x0, y0 + 1) + (at(x0 + 1, y0 + 1) - at(x0, y0 + 1)) * sx;
    return top + (bottom - top) * sy;
  };
}

function paint(size, pixel, { srgb = false, after } = {}) {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d');
  const img = g.createImageData(size, size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const rgb = pixel(x / size, y / size);
      const i = (y * size + x) * 4;
      for (let k = 0; k < 3; k++) img.data[i + k] = rgb[k] ?? rgb[0];
      img.data[i + 3] = 255;
    }
  }
  g.putImageData(img, 0, 0);
  after?.(g, size);
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 8;
  if (srgb) tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

// Handling marks: fine hairline scratches
function scratch(count) {
  return (g, size) => {
    for (let i = 0; i < count; i++) {
      const x = Math.random() * size;
      const y = Math.random() * size;
      const a = Math.random() < 0.6 ? (Math.random() - 0.5) * 0.5 : Math.random() * 6.28;
      const l = 4 + Math.random() ** 3 * size * 0.3;
      g.strokeStyle = `rgba(${Math.random() < 0.6 ? '70,70,70' : '250,250,250'},${0.08 + Math.random() * 0.22})`;
      g.lineWidth = 0.3 + Math.random() * 0.7;
      g.beginPath();
      g.moveTo(x, y);
      g.lineTo(x + Math.cos(a) * l, y + Math.sin(a) * l);
      g.stroke();
    }
  };
}

// Roughness of a blasted + coated metal: fine speckle, with smooth patches where hands have polished it
function finishTexture(size, speckle, scratches) {
  const big = noise(5, 5, 3);
  const mid = noise(17, 17, 5);
  return paint(size, (u, v) => [150 + big(u, v) * 55 + mid(u, v) * 28 + (Math.random() - 0.5) * speckle], { after: scratch(scratches) });
}

// Molded grip texture: tiny irregular pebbles
function pebbleTexture(size) {
  const a = noise(110, 110, 11);
  const b = noise(190, 190, 12);
  const big = noise(6, 6, 14);
  return paint(size, (u, v) => [110 + a(u, v) * 75 + b(u, v) * 40 + big(u, v) * 30]);
}

// Oiled walnut; the grain runs along u
function woodTextures(size) {
  const bend = noise(3, 5, 21);
  const rings = noise(2, 26, 22);
  const fine = noise(6, 170, 23);
  const pores = noise(34, 256, 24);
  const blotch = noise(4, 6, 25);
  const sample = (u, v) => {
    const w = v + (bend(u, v) - 0.5) * 0.09;
    const ring = rings(u, w);
    const pore = Math.max(0, pores(u, w) - 0.72) / 0.28;
    return [0.55 * ring + 0.25 * fine(u, w) + 0.2 * blotch(u, v), pore];
  };
  const dark = [30, 17, 10];
  const light = [96, 62, 38];
  return {
    map: paint(size, (u, v) => {
      const [k, pore] = sample(u, v);
      const t = Math.min(1, Math.max(0, (k - 0.22) * 1.7)) * (1 - pore * 0.55);
      return dark.map((d, i) => d + (light[i] - d) * t);
    }, { srgb: true }),
    detail: paint(size, (u, v) => {
      const [k, pore] = sample(u, v);
      return [205 - k * 40 + pore * 40 - pore * 90 * 0.5];
    }),
  };
}

// White roll marks on the receiver
function labelTexture() {
  const c = document.createElement('canvas');
  c.width = 512;
  c.height = 128;
  const g = c.getContext('2d');
  g.fillStyle = '#fff';
  g.font = '700 34px "Barlow Condensed", "Arial Narrow", sans-serif';
  g.fillText('MERIDIAN ARMS', 8, 36);
  g.font = '500 27px "Barlow Condensed", "Arial Narrow", sans-serif';
  g.fillText('MODEL M4-07   CAL 5.56 MM', 8, 72);
  g.fillText('SER. NO.  MF 204917', 8, 106);
  const tex = new THREE.CanvasTexture(c);
  tex.anisotropy = 8;
  return tex;
}

function addWear(material, color, amount, roughness, metalness) {
  const uniforms = {
    wearColor: { value: new THREE.Color(color) },
    wearSurface: { value: new THREE.Vector3(amount, roughness, metalness) },
  };
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute float wear;\nvarying float vWear;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvWear = wear;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying float vWear;\nuniform vec3 wearColor, wearSurface;')
      .replace('#include <metalnessmap_fragment>', `#include <metalnessmap_fragment>
        {
          float patches = texture2D(roughnessMap, vRoughnessMapUv * 0.37).g * 0.65 + texture2D(roughnessMap, vRoughnessMapUv * 1.9).g * 0.35;
          float rub = smoothstep(0.62, 0.95, vWear * 0.62 + patches * 0.52) * wearSurface.x;
          diffuseColor.rgb = mix(diffuseColor.rgb, wearColor, rub);
          roughnessFactor = mix(roughnessFactor, wearSurface.y, rub);
          metalnessFactor = mix(metalnessFactor, wearSurface.z, rub);
        }`);
  };
  material.customProgramCacheKey = () => 'gun-wear';
  return material;
}

let materials = null;
export function gunMaterials() {
  if (materials) return materials;
  const finish = finishTexture(512, 34, 240);
  const pebble = pebbleTexture(512);
  const walnut = woodTextures(512);
  const make = (color, metalness, roughness, map, bump, wear) => {
    const m = new THREE.MeshStandardMaterial({ color, metalness, roughness, roughnessMap: map, bumpMap: map, bumpScale: bump });
    return addWear(m, ...(wear || [0, 0, 0, 0]));
  };
  materials = {
    steel: make(0x34363a, 0.9, 0.5, finish, 0.25, [0x9a9a98, 0.75, 0.34, 1]), // parkerized steel
    blued: make(0x3b3f47, 1, 0.36, finish, 0.1, [0xa09c96, 0.7, 0.28, 1]), // polished, blued steel
    dark: make(0x1d1e20, 0.55, 0.66, finish, 0.3, [0x84868a, 0.7, 0.4, 0.95]), // anodized aluminium
    bright: make(0xa7abb0, 1, 0.36, finish, 0.2),
    polymer: make(0x18191a, 0, 0.78, pebble, 0.8, [0x3a3b3c, 0.55, 0.5, 0]),
    rubber: make(0x101011, 0, 0.98, pebble, 0.5),
    tan: make(0x76664c, 0, 0.75, pebble, 0.6, [0x9a8a70, 0.5, 0.55, 0]),
    brass: make(0xb98a3c, 1, 0.34, finish, 0.15),
    red: make(0x5a130f, 0, 0.62, pebble, 0.2),
    cavity: new THREE.MeshBasicMaterial({ color: 0x020202 }),
    wood: new THREE.MeshPhysicalMaterial({
      map: walnut.map, roughness: 0.62, roughnessMap: walnut.detail, bumpMap: walnut.detail, bumpScale: 0.5, clearcoat: 0.22, clearcoatRoughness: 0.38,
    }),
    label: new THREE.MeshStandardMaterial({ color: 0xb9b9b4, roughness: 0.7, transparent: true, opacity: 0.6, depthWrite: false }),
    glass: new THREE.MeshStandardMaterial({ color: 0x3a2438, metalness: 0.7, roughness: 0.04, transparent: true, opacity: 0.14, depthWrite: false }),
    dot: new THREE.MeshBasicMaterial({ color: new THREE.Color(14, 0.35, 0.2) }),
  };
  materials.label.map = labelTexture();
  return materials;
}
