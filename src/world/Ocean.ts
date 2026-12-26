/**
 * Ocean - Animated sea along one side of the track, with a sandy beach.
 *
 * Built as long "ribbons" that follow the track spline, so the shoreline
 * hugs the route through every curve:
 *   track → grass → dunes and tufts → dry sand → damp sand → wet sheen →
 *   foam → shallow turquoise → open water → horizon
 *
 * THE BEACH is a ribbon with a real cross-section (see beachHeight): a low
 * sandy berm with small dunes on the landward side that slopes down into the
 * sea. The water is a flat sheet at WATER_Y, so the shoreline is simply where
 * the sloping sand dips under it - it wanders naturally with the slope, with
 * no hard polygon edge. The sand colour is worked out per pixel in a small
 * shader patch (see makeBeachMaterial): dry → damp → wet bands by height
 * above the water, all blended with noise so there are no straight lines,
 * plus a fine grain, faint wind ripples, a wet sheen that reflects the sky,
 * and the swash (wet line) creeping up and down. The landward edge dissolves
 * into the grass with ordered dithering (pixel-art style) instead of a hard
 * edge. Grass tufts, rocks and driftwood logs sit on it (instanced).
 *
 * THE WATER shader (no textures):
 *   - gentle rolling waves from a few overlapping sine waves (their slope
 *     gives the surface normal, which drives all the lighting)
 *   - colour by distance from the shore: sand showing through the shallows
 *     → turquoise → deep blue
 *   - Fresnel: looking across the water at a low angle reflects the sky
 *   - sun glitter: a sharp highlight brighter than white, so it blooms
 *   - a broken foam fringe at the edge and lines of breaking waves rolling in
 */

import * as THREE from 'three';
import { RUN_ON, type RailTrack } from '../rail/RailTrack';
import type { SkyDome } from './SkyDome';
import { grassGeometry } from './plants';
import { PARK_FAR, PARK_HALF, RAMP_TO } from './carPark';

const SHORE_OFFSET = 15;   // roughly where the water's edge is (m from track centre)
const BEACH_START = 6.5;   // sand starts just past the track's grassy shoulder
const BEACH_END = 23;      // the sand runs on under the shallows to here
const SEA_REACH = 700;     // how far out the water ribbon extends
const WATER_NEAR = SHORE_OFFSET - 3; // the water sheet starts under the beach (hidden by the sand)
const WATER_Y = -0.5;      // height of the sea surface
const STEP = 4;            // metres between water ribbon cross-sections
const BEACH_STEP = 2;      // ...and beach cross-sections (finer, for the dunes)

/** Cheap smooth 0..1 step (same as GLSL smoothstep) */
function smooth(a: number, b: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

/** The coast carries on this far past both ends of the job (m) */
const COAST_ON = 1500;
/**
 * Distances to build the coast's cross-sections at: every `step` metres along
 * the job, wider apart further out.
 */
function coastSections(len: number, step: number): number[] {
  const out: number[] = [];
  let u = 0;
  while (u < COAST_ON) { u += u < 120 ? step : u < 700 ? 12 : 60; out.unshift(-u); }
  for (let d = 0; d < len; d += step) out.push(d);
  for (u = 0; u < COAST_ON; u += u < 120 ? step : u < 700 ? 12 : 60) out.push(len + u);
  return out;
}

/** The track centre at any distance, even past the end of the line (it carries straight on) */
function alongTrack(track: RailTrack, d: number): { p: THREE.Vector3; right: THREE.Vector3 } {
  const on = Math.max(-RUN_ON, Math.min(track.totalLength + RUN_ON, d));
  const tp = track.getTrackPoint(on);
  const p = tp.position.clone().addScaledVector(tp.forward, d - on);
  // Flatten "right" to horizontal so banking doesn't tilt the sea
  return { p, right: new THREE.Vector3(tp.right.x, 0, tp.right.z).normalize() };
}

/** How far the shoreline is pushed out (+) or in (−) at track distance d (m) */
function shoreWobble(d: number): number {
  return Math.sin(d * 0.09) * 0.6 + Math.sin(d * 0.23) * 0.3 + Math.sin(d * 0.031 + 1) * 0.5;
}

/** Where the sand dips under the water at track distance d (m from the track centre) */
function shoreLat(d: number): number {
  // halve the search range until we find where beachHeight crosses WATER_Y
  let lo = 9.5, hi = BEACH_END;
  for (let i = 0; i < 24; i++) {
    const m = (lo + hi) / 2;
    if (beachHeight(m, d) > WATER_Y) lo = m; else hi = m;
  }
  return (lo + hi) / 2;
}

/**
 * The beach's height at `lat` metres from the track centre, `d` metres along.
 *   6.5 m   meets the grass just under ground level (-0.6)
 *   ~9.5 m  top of the berm, with small dunes
 *   ~15 m   dips under the water (WATER_Y): that's the shoreline
 *   23 m    under the shallows
 */
function beachHeight(lat: number, d: number): number {
  const L = lat - shoreWobble(d);
  // small dunes on the berm: bumps along the beach, only on the landward side
  const dune = (Math.max(0, Math.sin(d * 0.21 + Math.sin(d * 0.057) * 2)) ** 2 * 0.35
    + Math.max(0, Math.sin(d * 0.53 + 1.3)) * 0.08) * smooth(7.2, 8.6, lat) * (1 - smooth(9.4, 11.5, lat));
  return -0.59
    + 0.27 * smooth(BEACH_START, 9.5, lat)   // up onto the berm
    + dune
    - 0.2 * smooth(10.5, 16, L)               // gentle slope down to the sea
    - 0.25 * smooth(16, BEACH_END, L);        // and on down under it
}

/** The sand is dug away under the car park at track distance `park`, and under its ramp */
function beachWithCarPark(lat: number, d: number, park: number | null): number {
  const h = beachHeight(lat, d);
  if (park === null) return h;
  const half = lat < RAMP_TO ? 4 : PARK_HALF - 0.5; // (the ramp is narrower than the car park)
  const away = Math.max(Math.abs(d - park) - half, lat - PARK_FAR);
  return Math.min(h, -0.72 + Math.max(0, away) * 0.2);
}

const vertexShader = /* glsl */ `
  #include <common>
  #include <fog_pars_vertex>
  #include <logdepthbuf_pars_vertex>
  attribute float aDist;      // metres from the shoreline (− = under the sand)
  varying vec3 vWorld;
  varying float vDist;
  void main() {
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vWorld = wp.xyz;
    vDist = aDist;
    vec4 mvPosition = viewMatrix * wp;
    gl_Position = projectionMatrix * mvPosition;
    #include <logdepthbuf_vertex>
    #include <fog_vertex>
  }
`;

const fragmentShader = /* glsl */ `
  #include <common>
  #include <fog_pars_fragment>
  #include <logdepthbuf_pars_fragment>
  uniform float uTime;
  uniform vec3 uDeep;
  uniform vec3 uShallow;    // turquoise
  uniform vec3 uSandWater;  // sand seen through a few cm of water
  uniform vec3 uSky;        // horizon colour, reflected at grazing angles
  uniform vec3 uSunDir;
  uniform vec3 uSunColor;
  uniform float uLight;     // overall brightness for time of day
  uniform vec3 uMirror;     // what the open water mirrors: the sky above the horizon
  uniform float uMirrorAmount; // 0 = noon (you see into the water), more when the sun is low
  varying vec3 vWorld;
  varying float vDist;

  // Height field = sum of travelling sine waves; we only need its slope
  vec2 waveSlope(vec2 p, float t) {
    vec2 s = vec2(0.0);
    // direction, wavelength, amplitude, speed
    vec2 d1 = normalize(vec2(1.0, 0.25));  float k1 = 6.2832 / 9.0;
    vec2 d2 = normalize(vec2(0.7, -0.6));  float k2 = 6.2832 / 5.5;
    vec2 d3 = normalize(vec2(0.2, 1.0));   float k3 = 6.2832 / 3.1;
    s += d1 * k1 * 0.10 * cos(dot(d1, p) * k1 - t * 1.1);
    s += d2 * k2 * 0.06 * cos(dot(d2, p) * k2 - t * 1.6);
    s += d3 * k3 * 0.03 * cos(dot(d3, p) * k3 - t * 2.3);
    return s;
  }
  // Smooth value noise (0..1)
  float h21(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
  float vnoise(vec2 p) {
    vec2 i = floor(p), f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(mix(h21(i), h21(i + vec2(1.0, 0.0)), f.x), mix(h21(i + vec2(0.0, 1.0)), h21(i + vec2(1.0, 1.0)), f.x), f.y);
  }

  void main() {
    #include <logdepthbuf_fragment>
    vec2 slope = waveSlope(vWorld.xz, uTime);
    vec3 n = normalize(vec3(-slope.x, 1.0, -slope.y));
    vec3 v = normalize(cameraPosition - vWorld);
    // metres out from the shoreline
    float dist = max(vDist, 0.0);

    // Water colour by depth: sand showing through → turquoise → deep blue
    vec3 water = mix(uSandWater, uShallow, smoothstep(0.0, 2.5, dist));
    water = mix(water, uDeep, smoothstep(6.0, 60.0, dist)) * uLight;

    // Low sun: the sea stops being turquoise and takes on the sky's colours,
    // broken up by the swell
    float swell = 0.5 + 0.5 * sin(dot(vWorld.xz, vec2(0.5, 0.31)) + slope.x * 9.0 + uTime * 0.6);
    water = mix(water, uMirror * (0.62 + 0.3 * swell), uMirrorAmount * mix(0.45, 1.0, smoothstep(0.5, 9.0, dist)));

    // Fresnel: grazing view angles reflect the sky (less in the shallows, so
    // they stay turquoise instead of turning white)
    float fresnel = 0.04 + 0.96 * pow(1.0 - max(dot(n, v), 0.0), 5.0);
    fresnel *= 0.45 * smoothstep(1.0, 12.0, dist);
    vec3 col = mix(water, uSky * mix(vec3(0.8), water * 2.0, 0.35), fresnel);

    // Sun / moon glitter (HDR, so bloom makes it sparkle)
    vec3 r = reflect(-normalize(uSunDir), n);
    float glint = pow(max(dot(r, v), 0.0), 180.0);
    col += uSunColor * glint * 4.0 * smoothstep(0.5, 4.0, dist);

    vec3 foamCol = vec3(0.9, 0.94, 0.95) * (0.4 + uLight * 0.6);
    // Swash fringe: broken, lacy foam right at the edge that washes in and out
    float surge = 0.5 + 0.5 * sin(uTime * 1.3 + vWorld.x * 0.25 + vWorld.z * 0.18);
    float lace = vnoise(vWorld.xz * 3.1 + vec2(uTime * 0.3, 0.0)) * 0.6 + vnoise(vWorld.xz * 7.3) * 0.4;
    float fringe = (1.0 - smoothstep(0.1 + 0.4 * surge, 0.4 + 0.7 * surge, dist)) * smoothstep(0.4, 0.6, lace);
    col = mix(col, foamCol, fringe * 0.7);
    // Breaking waves: foam lines that roll in toward the shore, broken up
    // along their length, strongest just before they reach the beach
    float roll = dist / 13.0 + uTime * 0.22;
    float crest = fract(roll);
    float along = sin(vWorld.z * 0.21 + floor(roll) * 3.1) * 0.45 + sin(vWorld.z * 0.53 + vWorld.x * 0.11) * 0.35
                + sin(vWorld.z * 1.7 + vWorld.x * 0.9 + uTime) * 0.2;
    // A sharp front edge, a softer trailing tail of foam
    float band = smoothstep(0.82, 0.93, crest) * (1.0 - smoothstep(0.95, 1.0, crest));
    float breaking = band * smoothstep(-0.1, 0.5, along) * (1.0 - smoothstep(8.0, 45.0, dist)) * smoothstep(3.0, 7.0, dist);
    col = mix(col, foamCol, breaking * 0.55 * smoothstep(0.3, 0.6, lace + 0.2));

    gl_FragColor = vec4(col, 1.0);
    #include <fog_fragment>
  }
`;

/**
 * Build the water sheet: a strip that follows the track from WATER_NEAR out
 * to SEA_REACH on `side`, flat at WATER_Y. Each vertex carries aDist, its
 * distance in metres from the (wobbly) shoreline, which the shader uses for
 * the shallows and the foam.
 */
function buildWater(track: RailTrack, side: number): THREE.BufferGeometry {
  const positions: number[] = [];
  const dists: number[] = [];
  const indices: number[] = [];
  const near = WATER_NEAR, far = SEA_REACH;
  let i = 0;
  for (const d of coastSections(track.totalLength, STEP)) {
    const { p, right } = alongTrack(track, d);
    positions.push(p.x + right.x * near * side, WATER_Y, p.z + right.z * near * side);
    positions.push(p.x + right.x * far * side, WATER_Y, p.z + right.z * far * side);
    // How far out the sand dips under the water here (see beachHeight)
    const shore = shoreLat(d);
    dists.push(near - shore, far - shore);
    if (i > 0) {
      const a = (i - 1) * 2, b = a + 1, c = i * 2, dd = c + 1;
      indices.push(a, c, b, b, c, dd);
    }
    i++;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('aDist', new THREE.Float32BufferAttribute(dists, 1));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

/** Lateral positions (m from the track centre) of the beach's rows of vertices */
const BEACH_ROWS: number[] = [];
for (let lat = BEACH_START; lat <= BEACH_END + 0.01; lat += lat < 12 ? 0.7 : 1) BEACH_ROWS.push(lat);

/** The beach ribbon: rows of vertices across, every BEACH_STEP metres along */
function buildBeach(track: RailTrack, side: number, park: number | null): THREE.BufferGeometry {
  const positions: number[] = [];
  const lats: number[] = [];
  const indices: number[] = [];
  const rows = BEACH_ROWS.length;
  let ring = 0;
  for (const d of coastSections(track.totalLength, BEACH_STEP)) {
    const { p, right } = alongTrack(track, d);
    for (let k = 0; k < rows; k++) {
      const lat = BEACH_ROWS[k];
      positions.push(p.x + right.x * lat * side, beachWithCarPark(lat, d, park), p.z + right.z * lat * side);
      lats.push(lat);
    }
    if (ring > 0) {
      const a0 = (ring - 1) * rows, b0 = ring * rows;
      for (let k = 0; k < rows - 1; k++) {
        const a = a0 + k, b = a + 1, cc = b0 + k, dd = cc + 1;
        if (side < 0) indices.push(a, b, cc, b, dd, cc); else indices.push(a, cc, b, b, cc, dd);
      }
    }
    ring++;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('aLat', new THREE.Float32BufferAttribute(lats, 1));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

/** GLSL helpers for the sand shader: noise and an ordered-dither threshold */
const BEACH_HELPERS = /* glsl */ `
  float bh21(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
  float bnoise(vec2 p) {
    vec2 i = floor(p), f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(mix(bh21(i), bh21(i + vec2(1.0, 0.0)), f.x), mix(bh21(i + vec2(0.0, 1.0)), bh21(i + vec2(1.0, 1.0)), f.x), f.y);
  }
  // 4x4 ordered dither threshold, in screen (game) pixels
  float bbayer(vec2 p) {
    int i = int(mod(p.x, 4.0)) + int(mod(p.y, 4.0)) * 4;
    float m[16] = float[16](0.0, 8.0, 2.0, 10.0, 12.0, 4.0, 14.0, 6.0, 3.0, 11.0, 1.0, 9.0, 15.0, 7.0, 13.0, 5.0);
    return (m[i] + 0.5) / 16.0;
  }
`;

interface BeachUniforms {
  uTime: THREE.IUniform<number>;
  uSky: THREE.IUniform<THREE.Color>;
}

/**
 * The sand material: an ordinary Lambert material (so it gets the sun,
 * shadows and fog like the rest of the world) with its colour worked out per
 * pixel. Bands are chosen by height above the water (h), so they follow the
 * slope and the wobbly shoreline, and every band edge is broken up by noise.
 */
function makeBeachMaterial(): { mat: THREE.MeshLambertMaterial; uniforms: BeachUniforms } {
  const mat = new THREE.MeshLambertMaterial({ color: 0xffffff });
  const uniforms: BeachUniforms = { uTime: { value: 0 }, uSky: { value: new THREE.Color(0xa8ddf0) } };
  // Sand colours (sRGB hex; THREE.Color converts them to linear)
  const sand = {
    uGrassSand: { value: new THREE.Color(0x9c9a64) },  // sand with grass growing through
    uDry: { value: new THREE.Color(0xe0cc9c) },        // dry, sun-bleached
    uPale: { value: new THREE.Color(0xece0bc) },       // the palest drifts
    uDamp: { value: new THREE.Color(0xc0a578) },       // damp, just above the waves' reach
    uWet: { value: new THREE.Color(0x8a7254) },        // wet sand: dark and shiny
  };
  mat.customProgramCacheKey = () => 'beach-sand';
  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms, sand);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>
        attribute float aLat;
        varying float vLat;
        varying vec3 vBeach;`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        vLat = aLat;
        vBeach = (modelMatrix * vec4(position, 1.0)).xyz;`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
        uniform float uTime;
        uniform vec3 uSky, uGrassSand, uDry, uPale, uDamp, uWet;
        varying float vLat;
        varying vec3 vBeach;
        ${BEACH_HELPERS}`)
      .replace('#include <color_fragment>', `#include <color_fragment>
        vec2 wp = vBeach.xz;
        float big = bnoise(wp * 0.11);                    // broad patches
        float mid = bnoise(wp * 0.55 + 7.0);              // breaks up band edges
        float grain = bh21(floor(wp * 16.0));             // fine sand grain
        // Landward edge: dissolve into the grass with dithering (no hard line)
        float edge = smoothstep(${BEACH_START.toFixed(1)}, ${(BEACH_START + 1.8).toFixed(1)}, vLat + (mid - 0.5) * 1.4);
        if (edge < bbayer(gl_FragCoord.xy)) discard;
        // Height above the sea, with the swash washing up and down over it
        float surge = 0.5 + 0.5 * sin(uTime * 1.3 + wp.x * 0.25 + wp.y * 0.18);
        float h = vBeach.y - (${WATER_Y.toFixed(2)}) + (mid - 0.5) * 0.03;
        // Dry sand: grassy near the track, pale drifts, faint wind ripples
        vec3 s = mix(uGrassSand, uDry, smoothstep(7.0, 8.6, vLat + (big - 0.5) * 2.0));
        s = mix(s, uPale, smoothstep(0.55, 0.85, big) * 0.6);
        s *= 1.0 + 0.04 * sin(vLat * 9.0 + big * 6.0 + wp.x * 0.3) * smoothstep(8.5, 10.0, vLat);
        // Damp, then wet as it nears the water
        float damp = 1.0 - smoothstep(0.03, 0.07, h);
        float wet = 1.0 - smoothstep(0.0, 0.015 + 0.015 * surge, h);
        s = mix(s, uDamp, damp * 0.85);
        s = mix(s, uWet, wet);
        // Grain: every few cm a touch lighter or darker
        s *= 0.97 + grain * 0.06;
        diffuseColor.rgb = s;
        float sheen = wet * (0.6 + 0.4 * mid);`)
      // Wet sand reflects a little sky (added as a glow so it shows in shade too)
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
        totalEmissiveRadiance += uSky * sheen * 0.1;`);
  };
  return { mat, uniforms };
}

/** Rocks, driftwood and grass tufts on the beach (three instanced meshes) */
function buildBeachDebris(track: RailTrack, side: number, park: number | null): THREE.Object3D[] {
  const len = track.totalLength;
  /** On (or right beside) the car park or its ramp? */
  const paved = (d: number, lat: number) => park !== null
    && Math.abs(d - park) < (lat < RAMP_TO - 1 ? 4.5 : PARK_HALF + 3);
  const rocks: THREE.Matrix4[] = [];
  const logs: THREE.Matrix4[] = [];
  const tufts: THREE.Matrix4[] = [];
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const e = new THREE.Euler();
  const s = new THREE.Vector3();
  for (let d = 10; d < len; d += 6 + Math.random() * 14) {
    if (paved(d, RAMP_TO)) continue;
    const tp = track.getTrackPoint(d);
    if (Math.random() < 0.55) {
      // A small cluster of rocks, mostly near the water
      const n = 1 + Math.floor(Math.random() * 4);
      // Either pebbly stones on the dry sand or boulders out in the surf.
      // Nothing at 13-19 m: the chase camera flies along there
      const surf = Math.random() < 0.6;
      const base = surf ? 21 + Math.random() * 3 : 10 + Math.random() * 1.5;
      for (let i = 0; i < n; i++) {
        const lat = base + (Math.random() - 0.5) * 3;
        const along = (Math.random() - 0.5) * 4;
        const p = tp.position.clone().addScaledVector(tp.right, lat * side).addScaledVector(tp.forward, along);
        const r = surf ? 0.4 + Math.random() * Math.random() * 1.1 : 0.12 + Math.random() * 0.22;
        p.y = Math.max(beachHeight(lat, d + along), WATER_Y - 0.15) + r * 0.05; // half-buried in the sand
        e.set(Math.random() * 3, Math.random() * 3, Math.random() * 3);
        rocks.push(m.compose(p, q.setFromEuler(e), s.set(r, r * (0.5 + Math.random() * 0.4), r * (0.8 + Math.random() * 0.4))).clone());
      }
    } else if (Math.random() < 0.6) {
      // A bleached driftwood log above the wet line
      const lat = 9 + Math.random() * 3.5;
      const p = tp.position.clone().addScaledVector(tp.right, lat * side);
      const l = 1 + Math.random() * 1.8;
      p.y = beachHeight(lat, d) + 0.08;
      e.set(Math.PI / 2 + (Math.random() - 0.5) * 0.2, 0, Math.random() * Math.PI);
      logs.push(m.compose(p, q.setFromEuler(e), s.set(1, l, 1)).clone());
    }
  }
  // Marram-grass tufts along the dunes, thickest near the track
  for (let d = -40; d < len + 40; d += 0.8 + Math.random() * 1.6) {
    const lat = BEACH_START + 0.4 + Math.random() * Math.random() * 4.5;
    if (paved(d, lat)) continue;
    const tp = track.getTrackPoint(d);
    const p = tp.position.clone().addScaledVector(tp.right, lat * side);
    p.y = beachHeight(lat, d) - 0.03;
    const k = 0.9 + Math.random() * 0.8;
    e.set(0, Math.random() * Math.PI * 2, 0);
    tufts.push(m.compose(p, q.setFromEuler(e), s.set(k, k * (0.8 + Math.random() * 0.5), k)).clone());
  }
  const out: THREE.Object3D[] = [];
  const make = (geo: THREE.BufferGeometry, mat: THREE.Material, list: THREE.Matrix4[], shadow: boolean, tint?: number[]) => {
    if (!list.length) return;
    const inst = new THREE.InstancedMesh(geo, mat, list.length);
    list.forEach((mx, i) => {
      inst.setMatrixAt(i, mx);
      // tufts: each a slightly different green / straw colour
      if (tint) inst.setColorAt(i, new THREE.Color(tint[i % tint.length]));
    });
    inst.instanceMatrix.needsUpdate = true;
    inst.computeBoundingSphere();
    inst.castShadow = shadow;
    inst.receiveShadow = true;
    out.push(inst);
  };
  make(new THREE.DodecahedronGeometry(1, 0), new THREE.MeshLambertMaterial({ color: 0xb0a28c, flatShading: true }), rocks, true);
  make(new THREE.CylinderGeometry(0.11, 0.17, 1, 5), new THREE.MeshLambertMaterial({ color: 0xa8987c, flatShading: true }), logs, false);
  make(grassGeometry().scale(0.6, 0.5, 0.6), new THREE.MeshLambertMaterial({ color: 0xffffff, vertexColors: true }), tufts, false,
    [0xb4bc6c, 0xc6c67c, 0xa0ae60, 0xd6cc8c, 0xb8c270]);
  return out;
}

export class Ocean {
  readonly group = new THREE.Group();
  private uniforms: Record<string, THREE.IUniform>;
  private beachUniforms: BeachUniforms;

  /**
   * @param side which side of the track the sea is on (-1 = left / −x)
   * @param park how far along the track the beach car park is (null: there isn't one)
   */
  constructor(track: RailTrack, side: -1 | 1 = -1, park: number | null = null) {
    // Sand beach (slopes down under the water, so the shoreline is where they meet)
    const { mat, uniforms } = makeBeachMaterial();
    this.beachUniforms = uniforms;
    const beach = new THREE.Mesh(buildBeach(track, side, park), mat);
    beach.receiveShadow = true;
    this.group.add(beach);
    for (const o of buildBeachDebris(track, side, park)) this.group.add(o);

    this.uniforms = THREE.UniformsUtils.merge([
      THREE.UniformsLib.fog,
      {
        uTime: { value: 0 },
        uDeep: { value: new THREE.Color(0x1f6f9c) },
        uShallow: { value: new THREE.Color(0x3cbcb4) },
        uSandWater: { value: new THREE.Color(0x9cc4b0) },
        uSky: { value: new THREE.Color(0xa8ddf0) },
        uSunDir: { value: new THREE.Vector3(0, 1, 0) },
        uSunColor: { value: new THREE.Color(0xffffff) },
        uLight: { value: 1 },
        uMirror: { value: new THREE.Color(0xffffff) },
        uMirrorAmount: { value: 0 },
      },
    ]);
    const water = new THREE.Mesh(
      buildWater(track, side),
      new THREE.ShaderMaterial({
        uniforms: this.uniforms,
        vertexShader,
        fragmentShader,
        fog: true,
        side: THREE.DoubleSide, // the far edge folds over itself on tight bends
      }),
    );
    this.group.add(water);
  }

  /** Follow the sky: reflect its horizon, glint in the sun/moon, dim at night */
  update(dt: number, sky: SkyDome, horizon: THREE.Color): void {
    const u = this.uniforms;
    u.uTime.value += dt;
    u.uSky.value.copy(horizon);
    u.uSunDir.value.copy(sky.uniforms.uSunDir.value);
    u.uSunColor.value.copy(sky.uniforms.uSunColor.value);
    u.uMirror.value.copy(sky.uniforms.uMid.value).lerp(horizon, 0.35);
    // (y of the sun's direction: about 0.25 at dawn and dusk, 0.7 by day)
    // Under a grey sky the sea turns grey too
    u.uMirrorAmount.value = Math.max(0.65 * sky.uniforms.uOvercast.value,
      0.75 * (1 - THREE.MathUtils.smoothstep(sky.uniforms.uSunDir.value.y, 0.25, 0.6)));
    // Brightness from how bright the horizon is (day ≈ 1, night ≈ 0.15)
    const lum = horizon.r * 0.3 + horizon.g * 0.59 + horizon.b * 0.11;
    u.uLight.value = 0.15 + Math.min(1, lum * 1.4);
    // The beach's swash and wet sheen move with the water
    this.beachUniforms.uTime.value = u.uTime.value;
    this.beachUniforms.uSky.value.copy(horizon);
  }
}
