// The rendering pipeline. Each frame:
//   1. the world is drawn in HDR with multisampling                 -> worldRT (+ depth)
//   2. the first-person weapon is drawn separately, never clipping  -> gunRT
//   3. half-res ambient occlusion + light shafts from depth         -> fxRT -> fxBlurRT
//   4. those are combined with distance fog                         -> hdrRT
//   5. bloom, color grading, tone mapping, vignette and grain       -> screen
//      (or the view through the sniper scope: eyepiece, reticle, lens distortion)
// Quality follows the frame rate by itself (quality.js); F8 picks a level by hand.

import * as THREE from 'three';
import { LIGHT, SKY_GLSL } from './lighting.js';
import { FullscreenPass } from './fullscreen.js';
import { AutoQuality } from './quality.js';

export const LEVELS = [
  { name: 'Low', scale: 0.7, samples: 0, shadow: 1024, fx: false, traced: false, bloom: 3 },
  { name: 'Medium', scale: 0.85, samples: 2, shadow: 2048, fx: true, traced: false, bloom: 4 },
  { name: 'High', scale: 1, samples: 4, shadow: 2048, fx: true, traced: true, bloom: 5 },
  { name: 'Ultra', scale: 1.5, samples: 4, shadow: 4096, fx: true, traced: true, bloom: 5 },
];
const DEFAULT_LEVEL = 2;
const STORE = 'arena.gfx';

const DEPTH_GLSL = /* glsl */ `
  uniform highp sampler2D depthTex;
  uniform mat4 invProj;
  vec3 viewPos(vec2 uv) {
    vec4 p = invProj * vec4(vec3(uv, texture2D(depthTex, uv).r) * 2.0 - 1.0, 1.0);
    return p.xyz / p.w;
  }
`;

export class Graphics {
  constructor(renderer, scene, camera, viewmodel, world) {
    Object.assign(this, { renderer, scene, camera, viewmodel, world });
    renderer.toneMapping = THREE.NoToneMapping;
    renderer.info.autoReset = false;
    this.exposure = LIGHT.exposure;
    this.hurt = 0;
    this.onChange = () => {};

    let saved = null;
    try {
      saved = JSON.parse(localStorage.getItem(STORE));
    } catch {}
    this.level = LEVELS[saved?.level] ? saved.level : DEFAULT_LEVEL;
    this.quality = saved?.manual ? null : new AutoQuality({ level: this.level, best: DEFAULT_LEVEL, saved });
    this.createPasses();
    this.applyLevel();
  }

  createPasses() {
    const depth = { depthTex: { value: null }, invProj: { value: this.camera.projectionMatrixInverse } };
    this.fxPass = new FullscreenPass({
      uniforms: {
        ...depth,
        proj: { value: this.camera.projectionMatrix },
        camWorld: { value: this.camera.matrixWorld },
        shadowMap: { value: null },
        shadowMatrix: { value: this.world.sun.shadow.matrix },
        texel: { value: new THREE.Vector2() },
        frame: { value: 0 },
      },
      // r: ambient occlusion, g: sunlight scattered along the view ray, b: distance
      fragmentShader: /* glsl */ `
        varying vec2 vUv;
        uniform mat4 proj, camWorld, shadowMatrix;
        uniform highp sampler2DShadow shadowMap;
        uniform vec2 texel;
        ${DEPTH_GLSL}
        float ign(vec2 p) { return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))); }
        void main() {
          float raw = texture2D(depthTex, vUv).r;
          vec3 p = viewPos(vUv);
          float noise = ign(gl_FragCoord.xy);
          float ao = 1.0;
          if (raw < 1.0) {
            vec3 r = viewPos(vUv + vec2(texel.x, 0.0)), l = viewPos(vUv - vec2(texel.x, 0.0));
            vec3 u = viewPos(vUv + vec2(0.0, texel.y)), d = viewPos(vUv - vec2(0.0, texel.y));
            vec3 dx = abs(r.z - p.z) < abs(l.z - p.z) ? r - p : p - l;
            vec3 dy = abs(u.z - p.z) < abs(d.z - p.z) ? u - p : p - d;
            vec3 n = normalize(cross(dx, dy));
            const float R = 0.75;
            float px = min(proj[1][1] * R / -p.z * 0.5, 0.22);
            float occ = 0.0;
            for (int i = 0; i < 12; i++) {
              float t = (float(i) + 0.5 + noise * 0.5) / 12.0;
              float a = float(i) * 2.399963 + noise * 6.2831853;
              vec3 q = viewPos(vUv + vec2(cos(a) * proj[0][0] / proj[1][1], sin(a)) * t * px) - p;
              float len = length(q) + 1e-4;
              occ += max(dot(q / len, n) - 0.12, 0.0) * smoothstep(R * 1.6, R * 0.3, len);
            }
            ao = clamp(1.0 - occ / 12.0 * 2.6, 0.0, 1.0);
          }
          vec3 origin = camWorld[3].xyz;
          vec3 world = (camWorld * vec4(p, 1.0)).xyz;
          float far = min(length(world - origin), 62.0);
          vec3 dir = normalize(world - origin);
          float lit = 0.0;
          for (int i = 0; i < 18; i++) {
            float t = (float(i) + noise) / 18.0;
            vec4 s = shadowMatrix * vec4(origin + dir * far * t, 1.0);
            s.xyz /= s.w;
            bool outside = any(lessThan(s.xy, vec2(0.0))) || any(greaterThan(s.xy, vec2(1.0)));
            lit += outside ? 1.0 : texture(shadowMap, vec3(s.xy, s.z - 0.0005));
          }
          gl_FragColor = vec4(ao, lit / 18.0 * far / 62.0, min(-p.z, 400.0), 1.0);
        }`,
    });
    this.fxBlurPass = new FullscreenPass({
      uniforms: { tex: { value: null }, texel: this.fxPass.uniforms.texel },
      fragmentShader: /* glsl */ `
        varying vec2 vUv;
        uniform sampler2D tex;
        uniform vec2 texel;
        void main() {
          vec4 c = texture2D(tex, vUv);
          vec3 sum = vec3(0.0);
          for (int y = -2; y <= 2; y++) for (int x = -2; x <= 2; x++) {
            vec4 s = texture2D(tex, vUv + vec2(x, y) * texel);
            sum += vec3(s.rg, 1.0) * max(1e-3, 1.0 - abs(s.b - c.b) / (0.04 * c.b + 0.05));
          }
          gl_FragColor = vec4(sum.rg / sum.b, c.b, 1.0);
        }`,
    });
    this.combinePass = new FullscreenPass({
      uniforms: { ...depth, worldTex: { value: null }, gunTex: { value: null }, fxTex: { value: null }, texel: this.fxPass.uniforms.texel, camWorld: { value: this.camera.matrixWorld }, useFx: { value: 1 }, showGun: { value: 1 } },
      fragmentShader: /* glsl */ `
        varying vec2 vUv;
        uniform sampler2D worldTex, gunTex, fxTex;
        uniform mat4 camWorld;
        uniform vec2 texel;
        uniform float useFx, showGun;
        ${DEPTH_GLSL}
        ${SKY_GLSL}
        void main() {
          vec3 c = min(texture2D(worldTex, vUv).rgb, vec3(200.0));
          float raw = texture2D(depthTex, vUv).r;
          vec3 p = viewPos(vUv);
          vec3 dir = normalize(mat3(camWorld) * p);
          float dist = length(p);
          vec2 fx = vec2(1.0, 0.35 * min(dist, 62.0) / 62.0);
          if (useFx > 0.5) {
            // Depth-aware upsample from half resolution
            vec3 sum = vec3(0.0);
            for (int i = 0; i < 4; i++) {
              vec4 s = texture2D(fxTex, vUv + (vec2(i & 1, i >> 1) - 0.5) * texel);
              sum += vec3(s.rg, 1.0) / (0.02 + abs(s.b - min(-p.z, 400.0)) / (1.0 + -p.z));
            }
            fx = sum.rg / sum.b;
          }
          if (raw < 1.0) {
            c *= mix(1.0, fx.r, 0.9);
            float height = exp(-max(camWorld[3].y + dir.y * dist, 0.0) * 0.018);
            float f = 1.0 - exp(-dist * ${LIGHT.fogDensity.toFixed(5)} * height);
            c = mix(c, skyRadiance(normalize(vec3(dir.x, max(dir.y, 0.03), dir.z))) * 0.75, f);
          }
          float mu = dot(dir, SUN_DIR);
          float phase = 0.004 + 0.022 * pow(max(mu, 0.0), 4.0) + 0.03 * pow(max(mu, 0.0), 24.0);
          c += SUN_E * fx.g * phase;
          vec4 gun = texture2D(gunTex, vUv) * showGun; // when hidden, the texture still holds the last frame
          c = c * (1.0 - clamp(gun.a, 0.0, 1.0)) + min(gun.rgb, vec3(200.0));
          gl_FragColor = vec4(c, 1.0);
        }`,
    });
    this.downPass = new FullscreenPass({
      uniforms: { tex: { value: null }, texel: { value: new THREE.Vector2() }, first: { value: 0 } },
      fragmentShader: /* glsl */ `
        varying vec2 vUv;
        uniform sampler2D tex;
        uniform vec2 texel;
        uniform float first;
        vec4 tap(vec2 o) {
          vec3 c = texture2D(tex, vUv + o * texel).rgb;
          float w = first > 0.5 ? 1.0 / (1.0 + max(c.r, max(c.g, c.b))) : 1.0; // keeps tiny highlights from flickering
          return vec4(c, 1.0) * w;
        }
        void main() {
          vec4 s = tap(vec2(0.0)) * 4.0 + tap(vec2(-1, -1)) * 3.0 + tap(vec2(1, -1)) * 3.0 + tap(vec2(-1, 1)) * 3.0 + tap(vec2(1, 1)) * 3.0
            + tap(vec2(-2, 0)) + tap(vec2(2, 0)) + tap(vec2(0, -2)) + tap(vec2(0, 2));
          gl_FragColor = vec4(s.rgb / s.a, 1.0);
        }`,
    });
    this.upPass = new FullscreenPass({
      uniforms: { tex: { value: null }, texel: { value: new THREE.Vector2() } },
      transparent: true,
      blending: THREE.CustomBlending,
      blendSrc: THREE.OneFactor,
      blendDst: THREE.OneFactor,
      fragmentShader: /* glsl */ `
        varying vec2 vUv;
        uniform sampler2D tex;
        uniform vec2 texel;
        void main() {
          vec3 c = vec3(0.0);
          for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) c += texture2D(tex, vUv + vec2(x, y) * texel).rgb * float((2 - abs(x)) * (2 - abs(y)));
          gl_FragColor = vec4(c / 16.0 * 0.85, 1.0);
        }`,
    });
    this.finalPass = new FullscreenPass({
      uniforms: {
        hdrTex: { value: null }, bloomTex: { value: null }, bloomNorm: { value: 0.2 }, exposure: { value: 1 }, time: { value: 0 },
        hurt: { value: 0 }, texel: { value: new THREE.Vector2() }, aspect: { value: 1 },
        scope: { value: 0 }, eye: { value: new THREE.Vector2() }, blurTex: { value: null },
      },
      fragmentShader: /* glsl */ `
        varying vec2 vUv;
        uniform sampler2D hdrTex, bloomTex;
        uniform float exposure, time, hurt, bloomNorm, aspect;
        uniform vec2 texel, eye;
        uniform float scope;
        uniform sampler2D blurTex;
        vec3 aces(vec3 v) { // fitted ACES (Stephen Hill)
          v = mat3(0.59719, 0.07600, 0.02840, 0.35458, 0.90834, 0.13383, 0.04823, 0.01566, 0.83777) * v;
          v = (v * (v + 0.0245786) - 0.000090537) / (v * (0.983729 * v + 0.4329510) + 0.238081);
          return clamp(mat3(1.60475, -0.10208, -0.00327, -0.53108, 1.10813, -0.07276, -0.07367, -0.00605, 1.07602) * v, 0.0, 1.0);
        }
        vec3 grade(vec3 c) {
          c = aces(c * exposure);
          c = mix(c * 12.92, 1.055 * pow(max(c, 1e-5), vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c));
          float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
          c = mix(vec3(l), c, 1.06);
          c += (1.0 - l) * (1.0 - l) * vec3(-0.012, 0.004, 0.018) + l * l * vec3(0.016, 0.004, -0.02); // cool shadows, warm highlights
          return clamp(c, 0.0, 1.0);
        }
        float hash(vec2 p) { vec3 q = fract(vec3(p.xyx) * 0.1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
        // 1 inside a line of the given half-width, antialiased
        float line(float d, float halfWidth) { return 1.0 - smoothstep(-0.5, 0.5, (abs(d) - halfWidth) / (2.0 * texel.y)); }
        // Everything seen through (and around) a rifle scope. p: position on screen, 1 = half the screen height
        vec3 scopeView(vec2 p) {
          const float R = 0.86; // radius of the image in the eyepiece
          float r = length(p);
          // The image: slight barrel distortion and color fringes toward the rim, softer focus at the very edge
          float k = r / R;
          vec2 bend = (vUv - 0.5) * k * k * k * k;
          vec2 uv = vUv + bend * 0.035;
          vec3 c = vec3(texture2D(hdrTex, uv + bend * 0.006).r, texture2D(hdrTex, uv).g, texture2D(hdrTex, uv - bend * 0.006).b);
          c = mix(c, texture2D(bloomTex, uv).rgb * bloomNorm, 0.06 + 0.5 * smoothstep(0.86, 1.0, k));
          c = grade(c * vec3(1.2, 1.26, 1.22));
          // Scope shadow: the image darkens on one side when the eye is not centered (turning, recoil, raising the gun)
          float open = smoothstep(0.0, 1.0, scope);
          float pupil = length(p - eye);
          c *= 1.0 - smoothstep(0.80, 1.0, pupil / (R * mix(0.35, 1.04, open)));
          c *= smoothstep(0.35, 0.8, scope);
          // Etched mil-dot reticle: hairlines in the middle, heavy posts outside
          float mil = 0.082;
          vec2 a = abs(p);
          float ink = max(line(p.x, 0.0011) * step(a.y, 5.2 * mil), line(p.y, 0.0011) * step(a.x, 5.2 * mil));
          ink = max(ink, line(p.y, 0.0085) * step(5.2 * mil, a.x));
          ink = max(ink, line(p.x, 0.0085) * step(5.2 * mil, -p.y));
          ink = max(ink, line(p.x, 0.0011));
          vec2 m = vec2(clamp(floor(a.x / mil + 0.5), 1.0, 4.0), clamp(floor(a.y / mil + 0.5), 1.0, 4.0)) * mil;
          float dots = min(length(vec2(a.x - m.x, a.y)), length(vec2(a.x, a.y - m.y)));
          ink = max(ink, 1.0 - smoothstep(-0.5, 0.5, (dots - 0.0062) / (2.0 * texel.y)));
          c = mix(c, vec3(0.012), ink * 0.96);
          // Eyepiece: black inner tube, then a rounded rubber rim catching a little sky light
          float rim = (r - R) / 0.15;
          vec2 dir = p / max(r, 1e-4);
          float slope = (rim - 0.55) * 1.9;
          float sky = max(0.0, dir.y * slope * 0.8 + 0.35 * sqrt(max(0.0, 1.0 - slope * slope)));
          vec3 tube = vec3(0.010, 0.011, 0.012) + vec3(0.050, 0.055, 0.062) * sky * smoothstep(0.08, 0.35, rim);
          tube += vec3(0.05, 0.055, 0.065) * exp(-pow((rim - 0.1) / 0.035, 2.0)) * (0.35 + 0.65 * max(0.0, -dir.y));
          c = mix(c, tube, smoothstep(-1.5, 1.5, (r - R) / (2.0 * texel.y)));
          // The world past the scope is far out of focus and shaded by the head and the rifle
          vec3 around = grade(texture2D(blurTex, vUv).rgb * bloomNorm * 0.16) * (1.0 - 0.55 * smoothstep(0.95, 1.9, r));
          return mix(c, around, smoothstep(0.86, 1.12, rim));
        }
        void main() {
          vec2 q = vUv - 0.5;
          if (scope > 0.0) {
            vec3 v = scopeView(q * vec2(aspect, 1.0) * 2.0);
            gl_FragColor = vec4(v + (hash(gl_FragCoord.xy + fract(time) * 517.0) - 0.5) * 0.016, 1.0);
            gl_FragColor.r += hurt * 0.12 * dot(q, q) * 4.0;
            return;
          }
          float r2 = dot(q * vec2(min(aspect, 1.8) / 1.8 + 0.2, 1.0), q);
          vec2 shift = q * r2 * (0.006 + hurt * 0.03);
          vec3 c = vec3(texture2D(hdrTex, vUv + shift).r, texture2D(hdrTex, vUv).g, texture2D(hdrTex, vUv - shift).b);
          vec3 bloom = texture2D(bloomTex, vUv).rgb * bloomNorm;
          c = mix(c, bloom, 0.075) + max(bloom - 1.6, 0.0) * 0.05;
          c *= 1.0 - r2 * 0.75;
          c = grade(c);
          // Light sharpening in display space, using brightness only
          vec3 n = grade(texture2D(hdrTex, vUv + vec2(texel.x, 0.0)).rgb), s = grade(texture2D(hdrTex, vUv - vec2(texel.x, 0.0)).rgb);
          vec3 e = grade(texture2D(hdrTex, vUv + vec2(0.0, texel.y)).rgb), w = grade(texture2D(hdrTex, vUv - vec2(0.0, texel.y)).rgb);
          vec3 lw = vec3(0.3, 0.6, 0.1);
          float mid = dot(grade(texture2D(hdrTex, vUv).rgb), lw);
          c += clamp((mid - dot(n + s + e + w, lw) * 0.25) * 0.35, -0.05, 0.05);
          c += (hash(gl_FragCoord.xy + fract(time) * 517.0) - 0.5) * 0.022;
          gl_FragColor = vec4(c, 1.0);
        }`,
    });
  }

  applyLevel() {
    const q = LEVELS[this.level];
    const { sun, wetness } = this.world;
    if (sun.shadow.mapSize.x !== q.shadow) {
      sun.shadow.mapSize.set(q.shadow, q.shadow);
      sun.shadow.map?.dispose();
      sun.shadow.map = null;
    }
    wetness.traced.value = q.traced ? 1 : 0;
    this.resize();
  }

  setLevel(level, manual = true) {
    this.level = THREE.MathUtils.clamp(level, 0, LEVELS.length - 1);
    if (manual) this.quality = null;
    try {
      localStorage.setItem(STORE, JSON.stringify({ level: this.level, manual: !this.quality, ...this.quality?.memory }));
    } catch {}
    this.applyLevel();
    this.onChange(LEVELS[this.level].name, manual);
  }

  cycleLevel() {
    this.setLevel((this.level + 1) % LEVELS.length);
  }

  resize() {
    const q = LEVELS[this.level];
    const scale = q.scale > 1 ? Math.max(1, Math.min(q.scale, devicePixelRatio)) : q.scale;
    const w = Math.max(2, Math.round(innerWidth * scale));
    const h = Math.max(2, Math.round(innerHeight * scale));
    if (this.w === w && this.h === h && this.built === this.level) return;
    Object.assign(this, { w, h, built: this.level });
    this.renderer.setPixelRatio(1);
    this.renderer.setSize(w, h, false);
    for (const rt of this.targets || []) rt.dispose();
    this.targets = [];
    const make = (tw, th, options = {}) => {
      const rt = new THREE.WebGLRenderTarget(Math.max(1, tw | 0), Math.max(1, th | 0), { type: THREE.HalfFloatType, depthBuffer: false, ...options });
      this.targets.push(rt);
      return rt;
    };
    const depthTexture = new THREE.DepthTexture(w, h, THREE.UnsignedIntType);
    this.worldRT = make(w, h, { depthBuffer: true, samples: q.samples, depthTexture });
    this.gunRT = make(w, h, { depthBuffer: true, samples: q.samples });
    this.hdrRT = make(w, h);
    if (q.fx) {
      this.fxRT = make(w / 2, h / 2);
      this.fxBlurRT = make(w / 2, h / 2);
    }
    this.bloomRTs = Array.from({ length: q.bloom }, (_, i) => make(w >> (i + 1), h >> (i + 1)));
    this.fxPass.uniforms.texel.value.set(2 / w, 2 / h);
    this.finalPass.uniforms.texel.value.set(1 / w, 1 / h);
    this.finalPass.uniforms.aspect.value = w / h;
    this.finalPass.uniforms.bloomNorm.value = 1 / Array.from({ length: q.bloom }, (_, i) => 0.85 ** i).reduce((a, b) => a + b, 0);
  }

  render(dt, now) {
    const { renderer, scene, camera, viewmodel, world } = this;
    const q = LEVELS[this.level];
    renderer.info.reset();
    world.update(renderer, dt);

    renderer.setRenderTarget(this.worldRT);
    renderer.setClearColor(0x000000, 0);
    renderer.clear();
    renderer.render(scene, camera);
    if (viewmodel.visible) {
      renderer.setRenderTarget(this.gunRT);
      renderer.clear();
      renderer.render(viewmodel.scene, viewmodel.camera);
    }

    const depthTex = this.worldRT.depthTexture;
    const shadow = world.sun.shadow.map;
    const useFx = q.fx && !!shadow;
    if (useFx) {
      const u = this.fxPass.uniforms;
      u.depthTex.value = depthTex;
      u.shadowMap.value = shadow.depthTexture;
      this.fxPass.render(renderer, this.fxRT);
      this.fxBlurPass.uniforms.tex.value = this.fxRT.texture;
      this.fxBlurPass.render(renderer, this.fxBlurRT);
    }
    const c = this.combinePass.uniforms;
    c.depthTex.value = depthTex;
    c.worldTex.value = this.worldRT.texture;
    c.gunTex.value = this.gunRT.texture;
    c.fxTex.value = useFx ? this.fxBlurRT.texture : null;
    c.useFx.value = useFx ? 1 : 0;
    c.showGun.value = viewmodel.visible ? 1 : 0;
    this.combinePass.render(renderer, this.hdrRT);

    let src = this.hdrRT;
    this.bloomRTs.forEach((rt, i) => {
      const u = this.downPass.uniforms;
      u.tex.value = src.texture;
      u.texel.value.set(1 / src.width, 1 / src.height);
      u.first.value = i === 0 ? 1 : 0;
      this.downPass.render(renderer, rt);
      src = rt;
    });
    for (let i = this.bloomRTs.length - 1; i > 0; i--) {
      const from = this.bloomRTs[i];
      this.upPass.uniforms.tex.value = from.texture;
      this.upPass.uniforms.texel.value.set(1 / from.width, 1 / from.height);
      this.upPass.render(renderer, this.bloomRTs[i - 1]);
    }

    this.hurt = Math.max(0, this.hurt - dt * 2.5);
    const f = this.finalPass.uniforms;
    f.hdrTex.value = this.hdrRT.texture;
    f.bloomTex.value = this.bloomRTs[0].texture;
    f.exposure.value = this.exposure;
    f.time.value = (now % 100000) / 1000;
    f.hurt.value = this.hurt;
    f.scope.value = viewmodel.scope;
    f.eye.value.copy(viewmodel.scopeEye);
    f.blurTex.value = this.bloomRTs[Math.min(3, this.bloomRTs.length - 1)].texture;
    this.finalPass.render(renderer, null);
  }

  // Compiles all shaders in parallel without blocking the page. Resolves when they are ready (or after 12 s: then
  // the first frame just waits for whatever is left).
  prepare() {
    const { renderer, scene, camera, viewmodel } = this;
    const jobs = [];
    for (const [s, c, rt] of [[scene, camera, this.worldRT], [viewmodel.scene, viewmodel.camera, this.gunRT]]) {
      s.environment = scene.environment;
      renderer.setRenderTarget(rt); // output encoding is part of the shader
      jobs.push(renderer.compileAsync(s, c));
    }
    renderer.setRenderTarget(null);
    return Promise.race([Promise.all(jobs), new Promise((r) => setTimeout(r, 12000))]).catch((err) => console.warn('Shader warm-up failed', err));
  }

  monitor(rawDt, ready) {
    if (!this.quality) return;
    if (!ready || document.hidden || rawDt > 0.5) return this.quality.pause();
    const level = this.quality.sample(rawDt);
    if (level !== null) this.setLevel(level, false);
  }

  async warm(object) {
    const { renderer, scene, camera, viewmodel } = this;
    object.traverse((o) => {
      if (!o.isMesh) return;
      for (const value of Object.values(o.material)) if (value?.isTexture) renderer.initTexture(value);
    });
    const jobs = [];
    for (const [s, c, rt] of [[scene, camera, this.worldRT], [viewmodel.scene, viewmodel.camera, this.gunRT]]) {
      renderer.setRenderTarget(rt);
      jobs.push(renderer.compileAsync(object, c, s));
    }
    renderer.setRenderTarget(null);
    await Promise.race([Promise.all(jobs), new Promise((r) => setTimeout(r, 5000))]);
  }
}
