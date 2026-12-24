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
 */

import * as THREE from 'three';
import type { Region } from '../types/rail';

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
const LAYERS = [
  { dist: 125, height: 0.42, haze: 0.0, step: 9 },
  { dist: 185, height: 0.6, haze: 0.22, step: 11 },
  { dist: 265, height: 0.82, haze: 0.42, step: 13 },
  { dist: 370, height: 1.0, haze: 0.6, step: 16 },
];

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
  /** 0..1 snow on the route: snow reaches further down */
  snow: number;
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

  // Cross-section of a ridge: front foot → front shoulder → crest → back shoulder → back foot
  // (offsets across, as a share of the ridge's local height; heights as a share of the crest)
  const ACROSS = [-1.5, -0.7, 0, 0.6, 1.4];
  const UP = [-0.12, 0.52, 1, 0.5, -0.12];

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
          const jitter = (k === 0 || k === 4) ? 0 : (hash1(r * 7 + k, seed + 13) - 0.5);
          const lat = layer.dist + wander + ACROSS[k] * Math.max(40, crest * 1.2) + jitter * 14;
          const y = UP[k] * crest + (k === 2 ? 0 : jitter * crest * 0.18) - 4;
          // Follow the track loosely (far ridges hardly at all)
          const cx = o.centre(z) * (1 - li * 0.2);
          ring.push(new THREE.Vector3(cx + side * o.rightSign * lat, y, z));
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
      // Two triangles per quad; each triangle gets its own vertices (flat facets)
      const push = (v: THREE.Vector3, cc: THREE.Color) => { pos.push(v.x, v.y, v.z); col.push(cc.r, cc.g, cc.b); };
      for (let r = 0; r < ringCount - 1; r++) {
        for (let k = 0; k < ACROSS.length - 1; k++) {
          const a = grid[r][k], b = grid[r][k + 1], cc = grid[r + 1][k], d = grid[r + 1][k + 1];
          // Colour each triangle by its highest corner (peaks get the snow)
          const tri = (p: THREE.Vector3, q: THREE.Vector3, s: THREE.Vector3) => {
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
  geo.computeVertexNormals();
  geo.computeBoundingSphere();
  const mat = new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true, side: THREE.DoubleSide });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = 'ridgelines';
  return mesh;
}
