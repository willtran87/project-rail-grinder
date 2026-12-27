/**
 * Ridgelines - Distant mountain ranges as layered ridges.
 *
 * Instead of single cones, each side of the route gets up to four long
 * ridges, one behind the other (like stage scenery):
 *
 *   near   dark, forested lower slopes, rock above
 *   …      each layer further back is taller and paler / bluer
 *   far    the highest peaks, snow-capped on the mountain routes
 *
 * The crest of each ridge is shaped by "ridged" noise, which gives sharp
 * peaks and soft saddles; the slopes are jittered so flat shading picks out
 * facets in the sunlight. Colour is per vertex (forest → rock → snow by
 * height, then faded toward the sky's haze for distance), so ALL ranges on
 * both sides are one mesh: a single draw call.
 *
 * On snowy routes the snow lies all the way down: it thins out softly over
 * the woods and on the steep rock, and the hills' feet are as white as the
 * land around them, with a gentler slope where the two meet.
 *
 * VALLEYS: where a road or a river goes through, the nearer ranges sink away
 * to let it pass (it used to run straight into the hillside). The furthest
 * range closes the view behind.
 */

import * as THREE from 'three';
import { weld } from '../core/weld';
import type { Region } from '../types/rail';
import { valueNoise } from './Terrain';

interface RangeLook {
  forest: number;    // lower slopes
  rock: number;      // bare rock above the tree line
  snow: number;      // snow caps
  haze: number;      // the colour distance fades toward
  treeLine: number;  // 0..1 of a ridge's height where trees stop (0 = no trees)
  snowLine: number;  // 0..1 of height where snow starts (> 1 = no snow)
}

const LOOKS: Record<Region, RangeLook> = {
  mountain:   { forest: 0x4c7a5a, rock: 0x8c8c98, snow: 0xf2f5f8, haze: 0x9fb2c8, treeLine: 0.5,  snowLine: 0.66 },
  forest:     { forest: 0x477a54, rock: 0x7c848c, snow: 0xeef2f6, haze: 0x93a8b8, treeLine: 0.62, snowLine: 0.74 },
  appalachia: { forest: 0x64905c, rock: 0x7c8070, snow: 0xffffff, haze: 0x8ea4b8, treeLine: 1.2,  snowLine: 9 },
  coast:      { forest: 0x94a25e, rock: 0xb4a27a, snow: 0xffffff, haze: 0xb4c4c8, treeLine: 0.55, snowLine: 9 },
  desert:     { forest: 0xbc946e, rock: 0xc4866a, snow: 0xffffff, haze: 0xc8b8ac, treeLine: 0.2,  snowLine: 9 },
  prairie:    { forest: 0x7c9458, rock: 0x8c9080, snow: 0xffffff, haze: 0xb0c0cc, treeLine: 0.7,  snowLine: 9 },
  city:       { forest: 0x7a9068, rock: 0x8c8c8a, snow: 0xffffff, haze: 0xb0b8c0, treeLine: 0.6,  snowLine: 9 },
};

/** How much further the ranges go than the 520 m past each end that they always had (m) */
const PAST_ENDS = 700;

/** Layers from nearest to furthest: distance from the track (m), height share, haze */
// (valley: how far from a road or river a range is back to its full height (m); 0 = no valleys)
const LAYERS = [
  { dist: 125, height: 0.42, haze: 0.0, step: 9, valley: 70 },
  { dist: 185, height: 0.6, haze: 0.22, step: 11, valley: 95 },
  { dist: 265, height: 0.82, haze: 0.42, step: 13, valley: 130 },
  { dist: 370, height: 1.0, haze: 0.6, step: 16, valley: 0 },
];

/** Smooth 0..1 step (same as GLSL smoothstep) */
function smooth(a: number, b: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

/**
 * How much of a range's height is left at a spot, 0..1.
 * @param away - metres to the nearest road or river (Infinity = none)
 * @param valley - how wide the valley around it is
 */
export function valleyShare(away: number, valley: number): number {
  return valley > 0 ? smooth(4, valley, away) : 1;
}

/**
 * How a snowy hillside is covered at some height, each 0..1: `woods` = how
 * dark with snow-dusted trees, `rock` = how much bare rock shows. What's left
 * is snow. Soft patches, and none of either at the foot, where the hill meets
 * the snowy ground.
 * @param up - metres above the foot
 * @param share - height as a share of the tallest range
 * @param treeLine - the share where trees stop
 * @param patch - soft noise, 0..1
 */
export function snowCover(up: number, share: number, treeLine: number, patch: number): { woods: number; rock: number } {
  const woods = smooth(0.36, 0.62, patch) * smooth(3, 11, up) * (1 - smooth(treeLine * 0.55, treeLine, share));
  const rock = smooth(0.5, 0.8, 1 - patch) * smooth(treeLine * 0.7, treeLine * 1.2, share);
  return { woods: woods * 0.72, rock: rock * 0.55 };
}

function hash1(i: number, seed: number): number {
  let h = Math.imul(i, 374761393) ^ Math.imul(seed, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}
/** Smooth 1D value noise, 0..1 */
function noise1(x: number, seed: number): number {
  const i = Math.floor(x);
  let f = x - i;
  f = f * f * (3 - 2 * f);
  return hash1(i, seed) * (1 - f) + hash1(i + 1, seed) * f;
}
/** Ridged noise: sharp peaks, round valleys */
function ridged(x: number, seed: number): number {
  const a = 1 - Math.abs(noise1(x, seed) * 2 - 1);
  const b = 1 - Math.abs(noise1(x * 2.3, seed + 5) * 2 - 1);
  return Math.pow(a * 0.7 + b * 0.3, 1.6);
}

export interface RidgeOptions {
  /** Track centre x at a given z */
  centre: (z: number) => number;
  zStart: number;
  zEnd: number;
  /** +1 if the track's right is +x */
  rightSign: number;
  region: Region | null;
  /** Range height scale (Environment's `mountains`): 1 = normal */
  scale: number;
  /** No ranges on this side (open sea) */
  clearSide?: -1 | 1;
  /** 0..1 snow on the route: over 0.3, the hills are white all the way down */
  snow: number;
  /** Metres from a spot to the nearest road or river: the ranges open up around them */
  passes?: (x: number, z: number) => number;
  seed: number;
}

/** Build every range as one mesh (null if the route has none) */
export function buildRidgelines(o: RidgeOptions): THREE.Mesh | null {
  if (o.scale <= 0) return null;
  const look = LOOKS[o.region ?? 'mountain'];
  const maxH = 62 * o.scale;
  const pos: number[] = [];
  const col: number[] = [];
  const cForest = new THREE.Color(look.forest);
  const cRock = new THREE.Color(look.rock);
  const cSnow = new THREE.Color(look.snow);
  const cHaze = new THREE.Color(look.haze);
  const c = new THREE.Color();
  const snowLine = look.snowLine - o.snow * 0.35;

  const snowy = o.snow > 0.3;
  const cDusted = new THREE.Color(0x5c7d78); // woods under snow, seen from afar
  const cFoot = new THREE.Color(0xe6ebf2);   // the snow at the foot, like the ground's

  // Cross-section of a ridge: front foot → front shoulder → crest → back shoulder → back foot
  // (offsets across, as a share of the ridge's local height; heights as a share of the crest).
  // Snowy hills get two more steps at the front, easing out into the land.
  const ACROSS = snowy ? [-2.1, -1.5, -1.0, -0.6, 0, 0.6, 1.4] : [-1.5, -0.7, 0, 0.6, 1.4];
  const UP = snowy ? [-0.12, 0.1, 0.28, 0.56, 1, 0.5, -0.12] : [-0.12, 0.52, 1, 0.5, -0.12];
  const last = ACROSS.length - 1, crestAt = UP.indexOf(1);

  for (const side of [-1, 1] as const) {
    if (o.clearSide === side) continue;
    LAYERS.forEach((layer, li) => {
      const seed = o.seed + li * 31 + (side > 0 ? 7 : 0);
      const H = maxH * layer.height;
      const z0 = o.zStart - 520, z1 = o.zEnd + 520;
      // The ranges run on past the ends of the job, like the railway does
      // (numbered so that the ones beside the job keep their shapes)
      const extra = Math.ceil(PAST_ENDS / layer.step);
      const ringCount = Math.ceil((z1 - z0) / layer.step) + 1 + extra * 2;
      // Vertex grid for this ridge: ringCount × 5, then triangles between rings
      const grid: THREE.Vector3[][] = [];
      for (let r = -extra; r < ringCount - extra; r++) {
        const z = z0 + r * layer.step;
        const crest = H * (0.3 + 0.7 * ridged(z / (95 + li * 30), seed)) + H * 0.12 * (noise1(z / 23, seed + 9) - 0.5);
        const wander = (noise1(z / 160, seed + 3) - 0.5) * 70; // the ridge weaves nearer and further
        const ring: THREE.Vector3[] = [];
        for (let k = 0; k < ACROSS.length; k++) {
          const jitter = (k === 0 || k === last) ? 0 : (hash1(r * 7 + k, seed + 13) - 0.5);
          const lat = layer.dist + wander + ACROSS[k] * Math.max(40, crest * 1.2) + jitter * 14;
          const y = UP[k] * crest + (k === crestAt ? 0 : jitter * crest * 0.18) - 4;
          // Follow the track loosely (far ridges hardly at all)
          const x = o.centre(z) * (1 - li * 0.2) + side * o.rightSign * lat;
          ring.push(new THREE.Vector3(x, y, z));
        }
        // Sink away around a road or river, down under the ground right beside it.
        // (The whole slice together: a hill then ends in a ridge, not in odd little peaks)
        if (o.passes && layer.valley) {
          const away = Math.min(...ring.map((v) => o.passes!(v.x, v.z)));
          const share = valleyShare(away, layer.valley);
          for (const v of ring) v.y = v.y * share - 14 * (1 - share);
        }
        grid.push(ring);
      }
      const colourAt = (v: THREE.Vector3, k: number, r: number): THREE.Color => {
        const hf = Math.max(0, v.y) / maxH;
        const n = hash1(r * 5 + k, seed + 17) * 0.12;
        if (hf + n > snowLine * (0.85 + li * 0.05)) c.copy(cSnow);
        else if (hf + n * 0.5 < look.treeLine * 0.65 + li * 0.04) c.copy(cForest);
        else c.copy(cRock).lerp(cForest, 0.25 * Math.max(0, 1 - hf * 2));
        return c.lerp(cHaze, layer.haze);
      };
      /** Snowy routes: each corner has its own colour, so snow, woods and rock run into each other */
      const snowAt = (v: THREE.Vector3): THREE.Color => {
        const patch = valueNoise(v.x / 34, v.z / 34, seed) * 0.65 + valueNoise(v.x / 13, v.z / 13, seed + 1) * 0.35;
        const { woods, rock } = snowCover(v.y + 1, Math.max(0, v.y) / maxH, look.treeLine, patch);
        c.copy(cFoot).lerp(cSnow, smooth(2, 14, v.y)).lerp(cDusted, woods).lerp(cRock, rock);
        return c.lerp(cHaze, layer.haze);
      };
      // Two triangles per quad, each with its own colour
      const push = (v: THREE.Vector3, cc: THREE.Color) => { pos.push(v.x, v.y, v.z); col.push(cc.r, cc.g, cc.b); };
      for (let r = 0; r < ringCount - 1; r++) {
        for (let k = 0; k < ACROSS.length - 1; k++) {
          const a = grid[r][k], b = grid[r][k + 1], cc = grid[r + 1][k], d = grid[r + 1][k + 1];
          // Colour each triangle by its highest corner (peaks get the snow)
          const tri = (p: THREE.Vector3, q: THREE.Vector3, s: THREE.Vector3) => {
            if (snowy) {
              const order = side * o.rightSign > 0 ? [p, s, q] : [p, q, s];
              for (const v of order) push(v, snowAt(v));
              return;
            }
            const top = p.y > q.y ? (p.y > s.y ? p : s) : (q.y > s.y ? q : s);
            const tc = colourAt(top, k, r - extra).clone();
            // Face the outside of the ridge toward the track (front faces)
            const flip = side * o.rightSign > 0;
            if (flip) { push(p, tc); push(s, tc); push(q, tc); } else { push(p, tc); push(q, tc); push(s, tc); }
          };
          tri(a, b, cc);
          tri(b, d, cc);
        }
      }
    });
  }
  if (!pos.length) return null;
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  geo.computeBoundingSphere();
  // Corners with the same place and colour are stored once. (No normals: flat
  // shading works out which way a triangle faces from the picture itself)
  weld(geo);
  const mat = new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true, side: THREE.DoubleSide });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = 'ridgelines';
  return mesh;
}
