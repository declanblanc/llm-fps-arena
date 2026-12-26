// Bakes global illumination for the static map on the GPU while the player sits in the menu.
// Every visible face of every map box gets a rectangle ("chart") in one lightmap. Each frame a few tiles of the
// lightmap shoot random rays against the map boxes and add up sky light and sunlight bounced off other surfaces.
// Nothing to maintain when the map changes: it works from MAP.boxes and re-bakes on every page load.

import * as THREE from 'three';
import { SKY_GLSL, TRACE_GLSL } from './lighting.js';
import { FullscreenPass } from './fullscreen.js';

const AXES = [[2, 1], [0, 2], [0, 1]]; // in-plane axes (u, v) for faces along x, y, z
const TILE = 128;
const RAYS_PER_DRAW = 2;
const PASSES = 48;
const MIN_TILES_PER_FRAME = 4;

export class Lightmap {
  // albedos: one THREE.Color (linear) per box
  constructor(boxes, albedos, { size = 1024, density = 6, bounds = Infinity } = {}) {
    this.boxes = boxes;
    this.size = size;
    this.done = false;
    this.pass = 0;
    this.tile = 0;
    this.tilesPerFrame = MIN_TILES_PER_FRAME;
    while (!this.pack(density, bounds)) density *= 0.85;

    const packed = new Float32Array(boxes.length * 8);
    boxes.forEach((b, i) => {
      const c = albedos[i];
      const q = (v) => Math.round(Math.min(1, Math.max(0, v)) * 255);
      packed.set([...b.min, q(c.r) + q(c.g) * 256 + q(c.b) * 65536, ...b.max, 0], i * 8);
    });
    this.boxTex = new THREE.DataTexture(packed, 2, boxes.length, THREE.RGBAFormat, THREE.FloatType);
    this.boxTex.needsUpdate = true;
    this.traceUniforms = { boxTex: { value: this.boxTex }, boxCount: { value: boxes.length } };

    const rt = { type: THREE.HalfFloatType, depthBuffer: false, generateMipmaps: false };
    this.sum = new THREE.WebGLRenderTarget(size, size, { ...rt, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter });
    this.result = new THREE.WebGLRenderTarget(size, size, rt);
    this.texture = this.result.texture;
    this.texture.channel = 1;
  }

  // Shelf-packs all charts; returns false if they don't fit.
  pack(density, bounds) {
    const charts = [];
    this.boxes.forEach((b, box) => {
      for (let face = 0; face < 6; face++) {
        const axis = face >> 1;
        const at = face & 1 ? b.min[axis] : b.max[axis];
        if (axis === 1 ? face === 3 && at <= 0.01 : Math.abs(at) > bounds && Math.sign(at) === (face & 1 ? -1 : 1)) continue;
        const [ua, va] = AXES[axis];
        const texels = (a) => Math.max(2, Math.min(this.size, Math.ceil((b.max[a] - b.min[a]) * density) + 1));
        charts.push({ box, face, at, w: texels(ua), h: texels(va), x: 0, y: 0 });
      }
    });
    charts.sort((a, b) => b.h - a.h || b.w - a.w);
    let x = 0;
    let y = 0;
    let shelf = 0;
    for (const c of charts) {
      if (x + c.w > this.size) {
        x = 0;
        y += shelf;
        shelf = 0;
      }
      if (y + c.h > this.size) return false;
      c.x = x;
      c.y = y;
      x += c.w;
      shelf = Math.max(shelf, c.h);
    }
    this.usedHeight = y + shelf;
    this.lookup = new Map(charts.map((c) => [c.box * 6 + c.face, c]));

    // World position of every texel; w = face number + 1 (0 = unused).
    const data = new Float32Array(this.size * this.size * 4);
    const p = [0, 0, 0];
    for (const c of charts) {
      const b = this.boxes[c.box];
      const axis = c.face >> 1;
      const [ua, va] = AXES[axis];
      p[axis] = c.at;
      for (let j = 0; j < c.h; j++) {
        p[va] = b.min[va] + (j / (c.h - 1)) * (b.max[va] - b.min[va]);
        for (let i = 0; i < c.w; i++) {
          p[ua] = b.min[ua] + (i / (c.w - 1)) * (b.max[ua] - b.min[ua]);
          const o = ((c.y + j) * this.size + c.x + i) * 4;
          data[o] = p[0];
          data[o + 1] = p[1];
          data[o + 2] = p[2];
          data[o + 3] = c.face + 1;
        }
      }
    }
    this.posTex = new THREE.DataTexture(data, this.size, this.size, THREE.RGBAFormat, THREE.FloatType);
    this.posTex.needsUpdate = true;
    return true;
  }

  // Lightmap UV of a world position on (or near) a face of a box.
  uv(box, face, p) {
    const c = this.lookup.get(box * 6 + face) || this.lookup.get(box * 6 + 2);
    if (!c) return [0, 0];
    const b = this.boxes[box];
    const [ua, va] = AXES[c.face >> 1];
    const t = (a) => Math.min(1, Math.max(0, (p[a] - b.min[a]) / (b.max[a] - b.min[a] || 1)));
    return [(c.x + 0.5 + t(ua) * (c.w - 1)) / this.size, (c.y + 0.5 + t(va) * (c.h - 1)) / this.size];
  }

  start(renderer) {
    this.started = true;
    this.bakePass = new FullscreenPass({
      uniforms: { posTex: { value: this.posTex }, seed: { value: 0 }, ...this.traceUniforms },
      blending: THREE.CustomBlending,
      blendSrc: THREE.OneFactor,
      blendDst: THREE.OneFactor,
      transparent: true,
      fragmentShader: /* glsl */ `
        uniform highp sampler2D posTex;
        uniform float seed;
        ${SKY_GLSL}
        ${TRACE_GLSL}
        uint state;
        float rnd() {
          state = state * 747796405u + 2891336453u;
          uint w = ((state >> ((state >> 28u) + 4u)) ^ state) * 277803737u;
          return float((w >> 22u) ^ w) / 4294967296.0;
        }
        void main() {
          ivec2 px = ivec2(gl_FragCoord.xy);
          vec4 t = texelFetch(posTex, px, 0);
          if (t.w < 0.5) discard;
          int face = int(t.w) - 1;
          vec3 n = vec3(0.0);
          n[face / 2] = face % 2 == 0 ? 1.0 : -1.0;
          vec3 o = t.xyz + n * 0.03;
          for (int i = 0; i < boxCount; i++) {
            vec3 a = texelFetch(boxTex, ivec2(0, i), 0).xyz, b = texelFetch(boxTex, ivec2(1, i), 0).xyz;
            if (all(greaterThan(o, a + 0.001)) && all(lessThan(o, b - 0.001))) discard; // covered by another box
          }
          state = uint(px.x) * 1973u + uint(px.y) * 9277u + uint(seed) * 26699u;
          vec3 tx = normalize(abs(n.y) > 0.5 ? cross(n, vec3(1, 0, 0)) : cross(n, vec3(0, 1, 0)));
          vec3 ty = cross(n, tx);
          vec3 sum = vec3(0.0);
          for (int r = 0; r < ${RAYS_PER_DRAW}; r++) {
            float u = rnd(), phi = 6.2831853 * rnd(), s = sqrt(u);
            vec3 d = normalize(tx * cos(phi) * s + ty * sin(phi) * s + n * sqrt(1.0 - u) + 1e-5);
            vec3 hn, albedo;
            float dist = traceBoxes(o, d, hn, albedo);
            sum += dist < 0.0 ? (d.y > 0.0 ? skyRadiance(d) : vec3(0.15)) : shadeHit(o + d * dist, hn, albedo);
          }
          gl_FragColor = vec4(min(sum / ${RAYS_PER_DRAW.toFixed(1)}, vec3(20.0)), 1.0);
        }`,
    });
    // Averages the samples, smooths noise within a surface, and fills texels hidden under other boxes.
    this.resolvePass = new FullscreenPass({
      uniforms: { posTex: { value: this.posTex }, sumTex: { value: this.sum.texture }, radius: { value: 2 } },
      fragmentShader: /* glsl */ `
        uniform highp sampler2D posTex;
        uniform highp sampler2D sumTex;
        uniform int radius;
        void main() {
          ivec2 px = ivec2(gl_FragCoord.xy);
          vec4 t = texelFetch(posTex, px, 0);
          bool covered = texelFetch(sumTex, px, 0).a < 0.5;
          int r = covered ? 4 : radius;
          vec4 acc = vec4(0.0);
          for (int y = -r; y <= r; y++) for (int x = -r; x <= r; x++) {
            ivec2 q = clamp(px + ivec2(x, y), ivec2(0), textureSize(posTex, 0) - 1);
            vec4 p = texelFetch(posTex, q, 0);
            float d = distance(p.xyz, t.xyz);
            if (p.w != t.w || d > 1.4) continue;
            vec4 s = texelFetch(sumTex, q, 0);
            if (s.a < 0.5) continue;
            float w = exp(-d * d * (covered ? 12.0 : 7.0));
            acc += vec4(s.rgb / s.a, 1.0) * w;
          }
          gl_FragColor = vec4(acc.a > 0.0 ? acc.rgb / acc.a * 3.14159265 : vec3(0.35), 1.0);
        }`,
    });
    const clear = renderer.getClearColor(new THREE.Color()).clone();
    const alpha = renderer.getClearAlpha();
    renderer.setRenderTarget(this.sum);
    renderer.setClearColor(0x000000, 0);
    renderer.clear();
    renderer.setRenderTarget(this.result);
    renderer.setClearColor(new THREE.Color().setRGB(1.6, 1.65, 1.8, THREE.LinearSRGBColorSpace), 1);
    renderer.clear();
    renderer.setRenderTarget(null);
    renderer.setClearColor(clear, alpha);
  }

  // Call once per frame. Does more work per frame while frames are fast.
  update(renderer, dt) {
    if (this.done) return;
    if (!this.started) this.start(renderer);
    this.tilesPerFrame = Math.max(MIN_TILES_PER_FRAME, Math.min(64, dt < 0.02 ? this.tilesPerFrame + 1 : dt > 0.03 ? this.tilesPerFrame >> 1 : this.tilesPerFrame));
    const cols = Math.ceil(this.size / TILE);
    const total = cols * Math.ceil(this.usedHeight / TILE);
    const rt = this.sum;
    rt.scissorTest = true;
    for (let i = 0; i < this.tilesPerFrame && !this.done; i++) {
      rt.scissor.set((this.tile % cols) * TILE, Math.floor(this.tile / cols) * TILE, TILE, TILE);
      this.bakePass.uniforms.seed.value = this.pass + 1;
      this.bakePass.render(renderer, rt);
      if (++this.tile < total) continue;
      this.tile = 0;
      this.pass++;
      const finished = this.pass >= PASSES;
      if (finished || this.pass === 1 || this.pass === 3 || this.pass % 12 === 0) {
        this.resolvePass.uniforms.radius.value = finished ? 2 : 3;
        this.resolvePass.render(renderer, this.result);
      }
      if (finished) this.finish();
    }
  }

  finish() {
    this.done = true;
    this.sum.dispose();
    this.posTex.dispose();
    this.bakePass.dispose();
    this.resolvePass.dispose();
  }
}
