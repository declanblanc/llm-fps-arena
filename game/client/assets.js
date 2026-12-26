// Streams textures and models from client/assets/. The game never waits for them: every texture starts as a
// 1x1 placeholder and swaps itself in when loaded, so a slow connection or a missing file can't stop the page booting.

import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { HDRLoader } from 'three/addons/loaders/HDRLoader.js';

const BASE = '/client/assets/';
const imageLoader = new THREE.ImageLoader();
const progress = { total: 0, done: 0 };
const cache = new Map();

export const assetProgress = () => (progress.total ? progress.done / progress.total : 1);

function track(promise, what) {
  progress.total++;
  return promise
    .catch((err) => {
      console.warn(`Asset ${what} failed to load`, err?.message || err);
      return null;
    })
    .finally(() => progress.done++);
}

// placeholder: [r, g, b] in 0..255 shown until the image arrives.
export function texture(file, { srgb = false, placeholder = [128, 128, 128], anisotropy = 8 } = {}) {
  if (cache.has(file)) return cache.get(file);
  const c = document.createElement('canvas');
  c.width = c.height = 1;
  const g = c.getContext('2d');
  g.fillStyle = `rgb(${placeholder.join(',')})`;
  g.fillRect(0, 0, 1, 1);
  const tex = new THREE.Texture(c);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  tex.anisotropy = anisotropy;
  tex.needsUpdate = true;
  cache.set(file, tex);
  track(imageLoader.loadAsync(BASE + file), file).then((img) => {
    if (!img) return;
    tex.dispose(); // storage is allocated per size, so drop the 1x1 version first
    tex.image = img;
    tex.needsUpdate = true;
  });
  return tex;
}

// Color / normal / (AO, roughness, metalness) maps of a surface.
export function surface(name) {
  return {
    map: texture(`${name}_diff.webp`, { srgb: true, placeholder: [150, 146, 138] }),
    normalMap: texture(`${name}_nor.webp`, { placeholder: [128, 128, 255] }),
    arm: texture(`${name}_arm.webp`, { placeholder: [255, 170, 0] }),
  };
}

// Resolves to the glTF scene, or null if it could not be loaded.
export function model(file) {
  if (!cache.has(file)) cache.set(file, track(new GLTFLoader().loadAsync(BASE + file).then((g) => g.scene), file));
  return cache.get(file);
}

export function hdr(file) {
  return track(new HDRLoader().loadAsync(BASE + file), file);
}

// A soft procedural grain used as roughness/bump detail on guns and characters.
export function noiseTexture(size = 256, { scratches = 0, weave = false } = {}) {
  const key = `noise-${size}-${scratches}-${weave}`;
  if (cache.has(key)) return cache.get(key);
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d');
  const img = g.createImageData(size, size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = (y * size + x) * 4;
      let v = 175 + Math.random() * 60;
      if (weave) v = 120 + 70 * Math.abs(Math.sin((x * Math.PI) / 4)) * ((y >> 2) & 1 ? 1 : 0.6) + 45 * Math.abs(Math.cos((y * Math.PI) / 4)) + Math.random() * 20;
      img.data[i] = img.data[i + 1] = img.data[i + 2] = v;
      img.data[i + 3] = 255;
    }
  }
  g.putImageData(img, 0, 0);
  for (let i = 0; i < scratches; i++) {
    const dark = Math.random() < 0.5;
    g.strokeStyle = dark ? `rgba(90,90,90,${0.1 + Math.random() * 0.3})` : `rgba(255,255,255,${0.1 + Math.random() * 0.3})`;
    g.lineWidth = 0.4 + Math.random();
    const x = Math.random() * size;
    const y = Math.random() * size;
    const a = Math.random() * 6.28;
    const l = 6 + Math.random() * size * 0.25;
    g.beginPath();
    g.moveTo(x, y);
    g.lineTo(x + Math.cos(a) * l, y + Math.sin(a) * l);
    g.stroke();
  }
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 4;
  if (weave) tex.repeat.set(3, 3);
  cache.set(key, tex);
  return tex;
}
