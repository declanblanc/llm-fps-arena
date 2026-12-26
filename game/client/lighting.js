// The one place that defines how the scene is lit. The sun light, the baked lightmap, fog, reflections and the sky
// all read these values, so they stay consistent with each other. Colors are linear RGB.

import * as THREE from 'three';
import { MAP } from '../shared/map.js';

const ELEVATION = THREE.MathUtils.degToRad(29);
const AZIMUTH = 0.868; // matches the sun's position in assets/sky.webp

export const LIGHT = {
  sunDir: new THREE.Vector3(Math.cos(AZIMUTH) * Math.cos(ELEVATION), Math.sin(ELEVATION), Math.sin(AZIMUTH) * Math.cos(ELEVATION)),
  sunColor: new THREE.Color().setRGB(1, 0.75, 0.48),
  sunIntensity: 14,
  skyGain: 3.6, // multiplies the sky photo, both as background and as light source
  fogDensity: 0.0019,
  skyTint: new THREE.Color(MAP.skyColor ?? 0xffffff),
  exposure: 0.66,
};

// GLSL approximation of the sky photo, for places that can't sample it (lightmap baking, traced reflections, fog).
export const SKY_GLSL = /* glsl */ `
  const vec3 SUN_DIR = vec3(${LIGHT.sunDir.toArray().map((v) => v.toFixed(5)).join(', ')});
  const vec3 SUN_E = vec3(${LIGHT.sunColor.toArray().map((v) => (v * LIGHT.sunIntensity).toFixed(4)).join(', ')});
  vec3 skyRadiance(vec3 d) {
    float e = max(d.y, 0.0);
    vec3 c = mix(vec3(0.62, 0.66, 0.62), vec3(0.24, 0.28, 0.37), smoothstep(0.0, 0.34, e));
    c = mix(c, vec3(0.09, 0.10, 0.135), smoothstep(0.3, 1.0, e));
    float s = max(dot(normalize(vec3(d.x, d.y * 0.6, d.z)), normalize(vec3(SUN_DIR.x, 0.12, SUN_DIR.z))), 0.0);
    c += vec3(0.95, 0.62, 0.30) * pow(s, 7.0) * 0.8;
    return c * vec3(${LIGHT.skyTint.toArray().map((v) => (v * LIGHT.skyGain).toFixed(4)).join(', ')});
  }
`;

// GLSL ray tracing against the map's boxes, stored two texels per box: (min, packed albedo), (max, -).
export const TRACE_GLSL = /* glsl */ `
  uniform highp sampler2D boxTex;
  uniform int boxCount;
  vec3 unpackAlbedo(float f) {
    return vec3(mod(f, 256.0), mod(floor(f / 256.0), 256.0), floor(f / 65536.0)) / 255.0;
  }
  bool occluded(vec3 o, vec3 d) {
    vec3 inv = 1.0 / d;
    for (int i = 0; i < boxCount; i++) {
      vec3 a = (texelFetch(boxTex, ivec2(0, i), 0).xyz - o) * inv;
      vec3 b = (texelFetch(boxTex, ivec2(1, i), 0).xyz - o) * inv;
      vec3 lo = min(a, b), hi = max(a, b);
      float n = max(max(lo.x, lo.y), lo.z), f = min(min(hi.x, hi.y), hi.z);
      if (f > max(n, 0.0) && f > 0.0) return true;
    }
    return false;
  }
  // Returns the distance to the nearest box, or -1.
  float traceBoxes(vec3 o, vec3 d, out vec3 normal, out vec3 albedo) {
    vec3 inv = 1.0 / d;
    float best = 1e9;
    int id = -1;
    for (int i = 0; i < boxCount; i++) {
      vec3 a = (texelFetch(boxTex, ivec2(0, i), 0).xyz - o) * inv;
      vec3 b = (texelFetch(boxTex, ivec2(1, i), 0).xyz - o) * inv;
      vec3 lo = min(a, b), hi = max(a, b);
      float n = max(max(lo.x, lo.y), lo.z), f = min(min(hi.x, hi.y), hi.z);
      if (f > n && n > 0.0 && n < best) {
        best = n;
        id = i;
        normal = -sign(d) * step(lo.yzx, lo.xyz) * step(lo.zxy, lo.xyz);
      }
    }
    if (id < 0) return -1.0;
    albedo = unpackAlbedo(texelFetch(boxTex, ivec2(0, id), 0).w);
    return best;
  }
  // Light leaving a surface toward the viewer: direct sun (with a shadow ray) plus a flat ambient estimate.
  vec3 shadeHit(vec3 p, vec3 n, vec3 albedo) {
    float ndl = dot(n, SUN_DIR);
    vec3 e = vec3(0.9, 0.95, 1.05) * (0.55 + 0.45 * n.y) * ${(LIGHT.skyGain * 0.42).toFixed(3)};
    if (ndl > 0.0 && !occluded(p + n * 0.02, SUN_DIR)) e += SUN_E * ndl;
    return albedo * e / 3.14159265;
  }
`;
