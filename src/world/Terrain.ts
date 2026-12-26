/**
 * Terrain - The ground the whole route sits on.
 *
 * Before this, the world was one flat 800 × 800 m plane. Real railways are
 * defined by their earthworks, so the ground now has (from the track outward):
 *
 *   formation   the raised gravel shoulder the track sits on (Environment
 *               draws it; here the ground just stays level underneath)
 *   toe + ditch the ground drops a little at the foot of the shoulder, into
 *               a drainage ditch, then climbs back to normal level
 *   access road a dirt service road running beside the line (some stretches)
 *   rolling     gentle hills well away from the track (bigger on mountain
 *               routes), rising toward the horizon so the valley feels enclosed
 *   cuttings    now and then the line runs through a cut: banks rise on both
 *               sides of the track
 *
 * The track itself and everything within a few metres of it stays exactly at
 * the old ground height (GROUND_LEVEL), so the train, the gameplay and every
 * object other systems place at that height are unchanged.
 *
 * HOW IT IS DRAWN
 * The game already has a ground mesh (made in Game.ts) with a grass/snow/sand
 * texture, cloud shadows and a time-of-day tint. Rather than adding a second
 * ground, the terrain simply swaps that mesh's flat geometry for a shaped one
 * (see install()), so all of those effects keep working. DayNightCycle hands
 * the mesh over via registerGroundMesh().
 *
 * The geometry is a grid: rows run across the route every 2 m (wider beyond
 * the ends), columns sit at fixed distances from the track centre (dense near
 * the track, sparse far away). Because each row is shifted sideways to follow
 * the track, the grid bends with the route and never folds over itself.
 *
 * GROUND DETAIL (one small shader patch, see patchGroundMaterial):
 *   - 2–3 ground tones blended with soft noise, plus faded bare-earth blotches
 *   - crop fields with rows on the prairie (wheat, green crop, ploughed soil)
 *   - the access road and the long grass at the foot of the shoulder
 */

import * as THREE from 'three';
import type { Region } from '../types/rail';
import { fitStrip } from '../core/inView';
import type { Steps } from '../core/slices';

/** The old flat ground height: the track bed and lineside objects stand on it */
export const GROUND_LEVEL = -0.6;

/**
 * Top of the "formation": the raised, gravelled shoulder both tracks sit on
 * (a little above the surrounding ground, so the line reads as built up)
 */
export const FORMATION_TOP = -0.52;
/** How far the formation's sides slope out beyond its top edges (m) */
export const FORMATION_SLOPE = 1.8;

/** Lateral distance (m) from the track centre to the edge of the formation, left side */
export const FORMATION_LEFT = 3.6;
/** ...and right side (the adjacent freight track runs at +5 m) */
export const FORMATION_RIGHT = 8.6;

/**
 * Shared state between the systems that build the world:
 *   mesh    Game's ground mesh (registered by DayNightCycle)
 *   region  the current route's region (set by DayNightCycle.region)
 *   current the terrain of the job being played (for groundHeightAt)
 */
export const worldGround: {
  mesh: THREE.Mesh | null;
  flatGeometry: THREE.BufferGeometry | null;
  region: Region | null;
  current: Terrain | null;
} = { mesh: null, flatGeometry: null, region: null, current: null };

/** DayNightCycle calls this with Game's ground mesh */
export function registerGroundMesh(mesh: THREE.Mesh): void {
  worldGround.mesh = mesh;
  worldGround.flatGeometry = mesh.geometry;
}

/**
 * Height of the ground at a world position (GROUND_LEVEL when there is no
 * terrain yet). Anything placed away from the track can use this to sit on
 * the hills instead of floating or sinking.
 */
export function groundHeightAt(x: number, z: number): number {
  return worldGround.current ? worldGround.current.heightAt(x, z) : GROUND_LEVEL;
}

/** How each kind of country is shaped and coloured */
interface TerrainLook {
  /** Rolling hill height (m) */
  hills: number;
  /** Rolling hill size (m between crests) */
  wave: number;
  /** 0..1: how much of the route runs through cuttings */
  cuttings: number;
  /** Height of the cutting banks (m) */
  cutHeight: number;
  /** 0..1: how much of the land is crop fields */
  fields: number;
  /** Three ground tones (multipliers on the ground texture): lush, dry, dark */
  tones: [number, number, number];
  /** Bare earth (blotches and the access road), as an sRGB hex colour */
  earth: number;
}

const LOOKS: Record<Region, TerrainLook> = {
  prairie:    { hills: 2.4, wave: 300, cuttings: 0.18, cutHeight: 2.2, fields: 1,    tones: [0xd6d494, 0xf4dca0, 0xaab878], earth: 0x9a7a52 },
  mountain:   { hills: 10,  wave: 170, cuttings: 0.5,  cutHeight: 6,   fields: 0,    tones: [0xc0dca8, 0xdcdcb0, 0x98b094], earth: 0x7a6a58 },
  city:       { hills: 1.2, wave: 220, cuttings: 0.15, cutHeight: 2.5, fields: 0,    tones: [0xc8d4b0, 0xe0dabc, 0xa8ae98], earth: 0x7c7064 },
  coast:      { hills: 6,   wave: 190, cuttings: 0.35, cutHeight: 4,   fields: 0,    tones: [0xcadca4, 0xecdca4, 0xa8b890], earth: 0x9c8462 },
  desert:     { hills: 4,   wave: 230, cuttings: 0.35, cutHeight: 3.5, fields: 0,    tones: [0xf0e8dc, 0xffe8c8, 0xd8c8b8], earth: 0xb08a68 },
  forest:     { hills: 8,   wave: 150, cuttings: 0.45, cutHeight: 5,   fields: 0,    tones: [0xb0d49c, 0xd0d8a4, 0x88a882], earth: 0x6c5a44 },
  appalachia: { hills: 7,   wave: 140, cuttings: 0.5,  cutHeight: 5,   fields: 0.3,  tones: [0xb8d8a4, 0xe0d8a8, 0x94b08a], earth: 0x6a5440 },
};

/** Distances across the track (m, + = right) where grid columns go: dense near the track */
const COLUMNS = [
  -1500, -1000, -640, -420, -320, -240, -180, -140, -110, -88, -70, -56, -45, -36, -29, -24.5, -21, -18.2,
  -16.8, -16, -15, -14, -13.2, -12, -10.4, -9, -8, -7.2, -6.6, -6.1, -5.6, -5.1, -4.6, -4.1, -3.6,
  -2.4, 0, 2.4, 5, 7.4, 8.6, 9.1, 9.6, 10.1, 10.6, 11.1, 11.6, 12.2, 13, 14, 15.2, 16.4,
  17.8, 18.6, 19.5, 20.4, 21.2, 22.6, 25, 28.5, 33, 39, 46, 55, 66, 80, 98, 120, 150, 190, 240, 320, 420, 640, 1000, 1500,
];

/** Rows of ground further than 320 m past the ends of the job (m from the end) */
const FAR_ROWS: number[] = [];
for (let far = 340; far <= 760; far += 20) FAR_ROWS.push(far);
FAR_ROWS.push(820, 900, 1000, 1120, 1280, 1500, 1800, 2200);

/** A road near some spot on the ground */
export interface RoadNear {
  /** Metres from the edge of the road (0 = on it) */
  away: number;
  /** Metres from the track, following the road */
  out: number;
  /** The nearest point on its centre line (world) */
  x: number;
  z: number;
}

export interface TerrainOptions {
  /** Which side stays flat for the sea: -1 left, 1 right; beyond = metres from the centre */
  clearSide?: { side: -1 | 1; beyond: number };
  /** Which side is built up and dead level (the city): -1 left, 1 right */
  flatSide?: -1 | 1;
  /** Places that must stay at GROUND_LEVEL (landmarks, roads, bridges, platforms) */
  blocked?: (x: number, z: number) => boolean;
  /** Metres from a spot to the nearest river's edge (negative = in the water): the ground dips to hold it */
  river?: (x: number, z: number) => number;
  /** The nearest road that runs off across the land, if there's one close by: the ground is levelled for it */
  road?: (x: number, z: number) => RoadNear | null;
  /** Snow on the ground (hides crop fields) */
  snow?: number;
  /** Fallback when the region is unknown: 0 = flat country, 1+ = hilly */
  mountains?: number;
  /** 1 = full detail, lower = fewer rows (Low graphics preset) */
  detail?: number;
}

/** Small, fast, repeatable pseudo-random numbers from integer coordinates */
function hash2(ix: number, iz: number, seed: number): number {
  let h = Math.imul(ix, 374761393) ^ Math.imul(iz, 668265263) ^ Math.imul(seed, 2246822519);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

/** Smooth value noise, 0..1, features about 1 unit apart */
export function valueNoise(x: number, z: number, seed: number): number {
  const ix = Math.floor(x), iz = Math.floor(z);
  let fx = x - ix, fz = z - iz;
  fx = fx * fx * (3 - 2 * fx);
  fz = fz * fz * (3 - 2 * fz);
  const a = hash2(ix, iz, seed), b = hash2(ix + 1, iz, seed);
  const c = hash2(ix, iz + 1, seed), d = hash2(ix + 1, iz + 1, seed);
  return a + (b - a) * fx + (c - a) * fz + (a - b - c + d) * fx * fz;
}

const smooth = (a: number, b: number, x: number) => {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

export class Terrain {
  private readonly look: TerrainLook;
  private readonly opts: TerrainOptions;
  /** Track centre x at each row's z, plus the row z values */
  private readonly rowZ: Float32Array;
  private readonly rowCx: Float32Array;
  /** The rows' z values again, unrounded (rowZ has them in the graphics card's precision) */
  private readonly zs: number[];
  /** sqrt(1 + slope²) per row: converts "metres across the track" into x offsets */
  private readonly rowStretch: Float32Array;
  /** Height of every grid vertex (row-major) */
  private readonly heights: Float32Array;
  /** Road and blocked weights per vertex (for colours) */
  private readonly road: Float32Array;
  private readonly cols = COLUMNS.length;
  /** +1 if the track's "right" points toward +x */
  private readonly rightSign: number;
  readonly seed: number;
  /** Which side the access road runs on (-1 left, 1 right) */
  readonly roadSide: -1 | 1;

  /**
   * @param centre - track centre x for a given z (the route heads generally +z)
   * @param zStart / zEnd - z range of the track
   * @param rightSign - +1 if the track's right-hand side is +x
   */
  constructor(centre: (z: number) => number, zStart: number, zEnd: number, rightSign: number,
              region: Region | null, opts: TerrainOptions = {}) {
    this.opts = opts;
    this.centre = centre;
    this.rightSign = rightSign >= 0 ? 1 : -1;
    const m = opts.mountains ?? 1;
    this.look = region ? LOOKS[region]
      : { ...LOOKS.forest, hills: 1.5 + m * 5, cuttings: m > 0 ? 0.4 : 0.1, fields: m > 0 ? 0 : 1 };
    this.seed = Math.floor(Math.abs(zEnd * 13.7 + centre(zEnd) * 7.1)) % 9973 + 1;
    this.roadSide = opts.clearSide?.side === -1 ? 1 : -1;

    // ---- rows: every 2 m along the track (3 m on Low), every 10 m beyond its
    // ends, then wider and wider out past where the haze hides everything ----
    const step = (opts.detail ?? 1) < 0.75 ? 3 : 2;
    const zs: number[] = [];
    for (const far of FAR_ROWS) zs.unshift(zStart - far);
    for (let z = zStart - 320; z < zStart - 20; z += 10) zs.push(z);
    for (let z = zStart - 20; z < zEnd + 20; z += step) zs.push(z);
    for (let z = zEnd + 20; z <= zEnd + 320; z += 10) zs.push(z);
    for (const far of FAR_ROWS) zs.push(zEnd + far);
    const rows = zs.length;
    this.zs = zs;
    this.rowZ = new Float32Array(zs);
    this.rowCx = new Float32Array(rows);
    this.rowStretch = new Float32Array(rows);
    for (let j = 0; j < rows; j++) {
      const z = zs[j];
      const cx = centre(z);
      const slope = (centre(z + 3) - centre(z - 3)) / 6;
      this.rowCx[j] = cx;
      this.rowStretch[j] = Math.sqrt(1 + slope * slope);
    }

    this.heights = new Float32Array(rows * this.cols);
    this.road = new Float32Array(rows * this.cols);
  }
  private readonly centre: (z: number) => number;

  /** Work out the height of every point of the grid (the slow part, so in steps: see core/slices.ts) */
  *shapeLand(): Steps {
    const cols = this.cols, rows = this.rowZ.length, zs = this.zs, centre = this.centre;
    const blockedRaw = new Uint8Array(rows * cols);
    const blocked = this.opts.blocked;
    if (blocked) {
      for (let j = 0; j < rows; j++) {
        if (j % 40 === 39) yield 0.4 * (j / rows);
        for (let i = 0; i < cols; i++) {
          const lat = COLUMNS[i];
          if (Math.abs(lat) > 130) continue; // nothing blocked that far out
          const x = this.rowCx[j] + lat * this.rowStretch[j] * this.rightSign;
          blockedRaw[j * cols + i] = blocked(x, zs[j]) ? 1 : 0;
        }
      }
    }
    for (let j = 0; j < rows; j++) {
      if (j % 40 === 39) yield 0.4 + 0.6 * (j / rows);
      for (let i = 0; i < cols; i++) {
        // Soft edge around blocked places: average the neighbours (±3 rows, ±2 columns)
        let w = 0;
        if (blocked) {
          if (blockedRaw[j * cols + i]) w = 1;
          else {
            let sum = 0, n = 0;
            for (let dj = -3; dj <= 3; dj += 3) {
              for (let di = -2; di <= 2; di++) {
                const jj = j + dj, ii = i + di;
                if (jj < 0 || jj >= rows || ii < 0 || ii >= cols) continue;
                sum += blockedRaw[jj * cols + ii]; n++;
              }
            }
            w = Math.min(1, (sum / Math.max(1, n)) * 2.2);
          }
        }
        const k = j * cols + i;
        const x = this.rowCx[j] + COLUMNS[i] * this.rowStretch[j] * this.rightSign;
        const { h, road } = this.shape(x, zs[j], COLUMNS[i], w);
        this.heights[k] = this.carve(x, zs[j], h, centre);
        this.road[k] = road;
      }
    }
  }

  /**
   * The ground shape at one spot.
   * @param lat - metres across the track (+ = right)
   * @param flat - 0..1: how much this spot must stay level (blocked places)
   */
  private shape(x: number, z: number, lat: number, flat: number): { h: number; road: number } {
    const L = this.look;
    const side = lat < 0 ? -1 : 1;
    // Distance beyond the edge of the formation (the track's gravel shoulder)
    const t = side < 0 ? -lat - FORMATION_LEFT : lat - FORMATION_RIGHT;
    if (t <= 0) return { h: GROUND_LEVEL, road: 0 };
    // The sea side stays flat under the beach and water
    const clear = this.opts.clearSide;
    if (clear && side === clear.side && Math.abs(lat) > clear.beyond - 0.5) return { h: GROUND_LEVEL, road: 0 };
    const keep = 1 - flat;

    // Toe of the shoulder and the drainage ditch beside it
    const toe = -0.2 * smooth(0.3, 1.1, t) * (1 - smooth(2.6, 3.8, t));
    const ditch = -0.42 * Math.max(0, 1 - Math.abs(t - 2.0) / 0.9);
    let h = (toe + ditch) * keep;

    // Cuttings: long stretches where banks rise either side of the line
    const cutNoise = valueNoise(z / 140, side * 0.5, this.seed + 11);
    const cut = smooth(1 - L.cuttings * 0.9, 1.05 - L.cuttings * 0.6, cutNoise);
    const roadHere = side === this.roadSide ? 1 : 0;
    const bankStart = roadHere ? 15 : 5;
    const bank = L.cutHeight * cut * smooth(bankStart, bankStart + 12, t);

    // Rolling hills: none near the line, full strength far away, plus a gentle
    // rise toward the horizon so the route sits in a broad valley
    const w = L.wave;
    const fbm = valueNoise(x / w, z / w, this.seed) * 0.6
      + valueNoise(x / (w * 0.43), z / (w * 0.43), this.seed + 1) * 0.3
      + valueNoise(x / (w * 0.18), z / (w * 0.18), this.seed + 2) * 0.1;
    const roll = L.hills * (fbm - 0.42) * smooth(14, 70, t) + L.hills * 0.7 * smooth(90, 400, t);
    if (this.opts.flatSide !== side) h += (bank + roll) * keep;

    // Access road: a dirt track ~3 m wide, on long stretches of one side
    let road = 0;
    if (roadHere) {
      const centreT = 11.4;
      road = 1 - smooth(1.2, 2.0, Math.abs(t - centreT));
      road *= smooth(0.38, 0.48, valueNoise(z / 90, 3.3, this.seed + 7)) * keep;
    }
    return { h: GROUND_LEVEL + h, road };
  }

  /** Level the ground along the roads and dig the river beds */
  private carve(x: number, z: number, natural: number, centre: (z: number) => number): number {
    let h = natural;
    const road = this.opts.road?.(x, z);
    if (road && road.away < 32) {
      // The road's own height: flat by the crossing, then up and down with
      // the land under its centre line. Its verges blend into the ground.
      const far = smooth(110, 300, Math.abs(road.out));
      const own = far > 0 ? this.shape(road.x, road.z, (road.x - centre(road.z)) * this.rightSign, 0).h - GROUND_LEVEL : 0;
      const level = GROUND_LEVEL + own * far;
      h = level + (h - level) * smooth(3, 6 + far * 26, road.away);
    }
    const river = this.opts.river?.(x, z) ?? Infinity;
    if (river < 45) {
      // A shallow valley down to the water, and a bed under it
      h = GROUND_LEVEL + (h - GROUND_LEVEL) * smooth(8, 45, river) - 1.1 * (1 - smooth(-2.5, 1.5, river));
    }
    return h;
  }

  /** Row index i such that rowZ[i] <= z < rowZ[i+1] (clamped) */
  private rowAt(z: number): number {
    const r = this.rowZ;
    if (z <= r[0]) return 0;
    if (z >= r[r.length - 1]) return r.length - 2;
    let lo = 0, hi = r.length - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (r[mid] <= z) lo = mid; else hi = mid;
    }
    return lo;
  }

  /** Height along one grid row at world x (linear between columns) */
  private rowHeight(j: number, x: number): number {
    const lat = ((x - this.rowCx[j]) * this.rightSign) / this.rowStretch[j];
    const c = COLUMNS;
    const base = j * this.cols;
    if (lat <= c[0]) return this.heights[base];
    if (lat >= c[c.length - 1]) return this.heights[base + c.length - 1];
    let lo = 0, hi = c.length - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (c[mid] <= lat) lo = mid; else hi = mid;
    }
    const k = (lat - c[lo]) / (c[hi] - c[lo]);
    return this.heights[base + lo] + (this.heights[base + hi] - this.heights[base + lo]) * k;
  }

  /** Ground height at a world position, matching the drawn mesh closely */
  heightAt(x: number, z: number): number {
    const j = this.rowAt(z);
    const z0 = this.rowZ[j], z1 = this.rowZ[j + 1];
    const k = Math.max(0, Math.min(1, (z - z0) / Math.max(1e-6, z1 - z0)));
    return this.rowHeight(j, x) * (1 - k) + this.rowHeight(j + 1, x) * k;
  }

  /**
   * Build the ground geometry. Attributes:
   *   position, normal, uv (world x/z ÷ 800, so the texture tiles as before)
   *   color   per-vertex tint: lush ditch bottoms, long pale grass at the shoulder
   *   aTerr   x = metres from the track, y = access road (0..1)
   */
  buildGeometry(): THREE.BufferGeometry {
    const rows = this.rowZ.length, cols = this.cols;
    const pos = new Float32Array(rows * cols * 3);
    const uv = new Float32Array(rows * cols * 2);
    const col = new Float32Array(rows * cols * 3);
    const terr = new Float32Array(rows * cols * 2);
    for (let j = 0; j < rows; j++) {
      for (let i = 0; i < cols; i++) {
        const k = j * cols + i;
        const lat = COLUMNS[i];
        const x = this.rowCx[j] + lat * this.rowStretch[j] * this.rightSign;
        const z = this.rowZ[j];
        pos[k * 3] = x; pos[k * 3 + 1] = this.heights[k]; pos[k * 3 + 2] = z;
        uv[k * 2] = x / 800; uv[k * 2 + 1] = z / 800;
        // Vertex tint by distance beyond the shoulder (t)
        const t = lat < 0 ? -lat - FORMATION_LEFT : lat - FORMATION_RIGHT;
        let r = 1, g = 1, b = 1;
        const tall = t > 0 ? 1 - smooth(0.8, 2.2, t) : 0;          // long pale grass at the shoulder foot
        const bare = 1 - Math.min(1, this.opts.snow ?? 0);           // (all of it hidden under snow)
        r += 0.08 * tall * bare; g += 0.06 * tall * bare; b -= 0.06 * tall * bare;
        const wet = Math.max(0, 1 - Math.abs(t - 2.0) / 1.1);       // damp, lush, shaded ditch bottom
        r -= 0.24 * wet * bare; g -= 0.14 * wet * bare; b -= 0.2 * wet * bare;
        col[k * 3] = r; col[k * 3 + 1] = g; col[k * 3 + 2] = b;
        terr[k * 2] = Math.abs(lat);
        terr[k * 2 + 1] = this.road[k];
      }
    }
    const idx = new Uint32Array((rows - 1) * (cols - 1) * 6);
    let n = 0;
    for (let j = 0; j < rows - 1; j++) {
      for (let i = 0; i < cols - 1; i++) {
        const a = j * cols + i, b = a + 1, c = a + cols, d = c + 1;
        // Wound so the faces point up (+y) whichever way "right" is
        if (this.rightSign > 0) { idx[n++] = a; idx[n++] = c; idx[n++] = b; idx[n++] = b; idx[n++] = c; idx[n++] = d; }
        else { idx[n++] = a; idx[n++] = b; idx[n++] = c; idx[n++] = b; idx[n++] = d; idx[n++] = c; }
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
    geo.setAttribute('aTerr', new THREE.BufferAttribute(terr, 2));
    geo.setIndex(new THREE.BufferAttribute(idx, 1));
    return geo;
  }

  /**
   * Put this terrain into Game's ground mesh (if one is registered): swap its
   * flat geometry for ours, and set the ground shader's colours for this route.
   */
  *install(): Steps {
    worldGround.current = this;
    const mesh = worldGround.mesh;
    if (!mesh) return;
    const old = mesh.geometry, geo = this.buildGeometry();
    yield 0.4;
    geo.computeVertexNormals();
    geo.computeBoundingSphere();
    geo.computeBoundingBox();
    yield 0.8;
    mesh.geometry = geo;
    if (old !== worldGround.flatGeometry) old.dispose(); // last job's terrain
    // The new geometry is already in world coordinates: freeze the mesh's own
    // transform at "none" (Game still moves the old plane about; that no longer matters)
    mesh.matrixAutoUpdate = false;
    mesh.matrix.identity();
    mesh.matrixWorldNeedsUpdate = true;
    mesh.updateMatrixWorld(true);
    fitStrip(mesh); // only draw the stretch in view
    const mat = mesh.material as THREE.MeshLambertMaterial;
    const u = patchGroundMaterial(mat);
    const L = this.look;
    // Tones are multipliers: keep their hue but set their brightness to about
    // 1 (lush), a touch brighter (dry) and darker (shade), so they vary the
    // ground without darkening it overall
    setTone(u.uToneA.value, L.tones[0], 1.0);
    setTone(u.uToneB.value, L.tones[1], 1.18);
    setTone(u.uToneC.value, L.tones[2], 0.85);
    u.uEarth.value.set(L.earth);
    const snow = this.opts.snow ?? 0;
    u.uFields.value = snow > 0.3 ? 0 : L.fields;
    u.uFieldSeed.value = this.seed % 97;
    u.uDetail.value = 1 - 0.7 * Math.min(1, snow);
  }
}

/** A colour used as a multiplier: hue from `hex`, brightness (luma) = `luma` */
function setTone(out: THREE.Color, hex: number, luma: number): void {
  const r = ((hex >> 16) & 255) / 255, g = ((hex >> 8) & 255) / 255, b = (hex & 255) / 255;
  const l = Math.max(0.01, r * 0.2126 + g * 0.7152 + b * 0.0722);
  out.r = (r / l) * luma; out.g = (g / l) * luma; out.b = (b / l) * luma;
}

/** Uniforms of the ground detail shader (one set, shared by every job) */
interface GroundDetailUniforms {
  uToneA: { value: THREE.Color };
  uToneB: { value: THREE.Color };
  uToneC: { value: THREE.Color };
  uEarth: { value: THREE.Color };
  uFields: { value: number };
  uFieldSeed: { value: number };
  uDetail: { value: number };
}
const detailUniforms = new WeakMap<THREE.Material, GroundDetailUniforms>();

/**
 * Add the ground detail to the ground material, once. It keeps whatever
 * shader patch the material already has (the cloud shadows) and adds ours.
 */
function patchGroundMaterial(mat: THREE.Material): GroundDetailUniforms {
  const had = detailUniforms.get(mat);
  if (had) return had;
  const u: GroundDetailUniforms = {
    uToneA: { value: new THREE.Color() },
    uToneB: { value: new THREE.Color() },
    uToneC: { value: new THREE.Color() },
    uEarth: { value: new THREE.Color() },
    uFields: { value: 0 },
    uFieldSeed: { value: 0 },
    uDetail: { value: 1 },
  };
  detailUniforms.set(mat, u);
  (mat as THREE.MeshLambertMaterial).vertexColors = true;
  const before = mat.onBeforeCompile;
  const beforeKey = mat.customProgramCacheKey();
  mat.onBeforeCompile = (shader, renderer) => {
    before.call(mat, shader, renderer);
    Object.assign(shader.uniforms, u);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>
        attribute vec2 aTerr;
        varying vec2 vTerr;
        varying vec2 vTerrXZ;`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        vTerr = aTerr;
        vTerrXZ = (modelMatrix * vec4(transformed, 1.0)).xz;`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
        varying vec2 vTerr;
        varying vec2 vTerrXZ;
        uniform vec3 uToneA;
        uniform vec3 uToneB;
        uniform vec3 uToneC;
        uniform vec3 uEarth;
        uniform float uFields;
        uniform float uFieldSeed;
        uniform float uDetail;
        float tHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
        float tNoise(vec2 p) {
          vec2 i = floor(p); vec2 f = fract(p); f = f * f * (3.0 - 2.0 * f);
          return mix(mix(tHash(i), tHash(i + vec2(1, 0)), f.x),
                     mix(tHash(i + vec2(0, 1)), tHash(i + vec2(1, 1)), f.x), f.y);
        }
        // Repaint the ground in another colour, keeping its brightness (and so
        // its texture and time-of-day tint)
        vec3 tRecolour(vec3 base, vec3 target) {
          float lb = dot(base, vec3(0.2126, 0.7152, 0.0722));
          float lt = max(0.001, dot(target, vec3(0.2126, 0.7152, 0.0722)));
          return target * (lb / lt);
        }`)
      .replace('#include <color_fragment>', `#include <color_fragment>
        {
          vec2 p = vTerrXZ;
          vec3 base = diffuseColor.rgb;
          // Two or three ground tones, blended with soft noise
          float n = tNoise(p * 0.014) * 0.65 + tNoise(p * 0.05 + 17.3) * 0.35;
          vec3 tone = mix(uToneA, uToneB, smoothstep(0.38, 0.72, n));
          tone = mix(tone, uToneC, smoothstep(0.58, 0.85, tNoise(p * 0.027 + 41.0)) * 0.75);
          vec3 col = base * tone;
          // Faded patches of bare earth (soft-edged, never hard shapes)
          float e = tNoise(p * 0.08 + 7.0) * 0.6 + tNoise(p * 0.31) * 0.4;
          col = mix(col, tRecolour(base, uEarth), smoothstep(0.7, 0.9, e) * 0.3);
          // Crop fields with rows (prairie): fields start a little way from the line
          if (uFields > 0.0) {
            float away = smoothstep(24.0, 38.0, vTerr.x);
            vec2 q = mat2(0.996, -0.087, 0.087, 0.996) * p;          // fields sit a little off-square
            vec2 size = vec2(64.0, 96.0);
            vec2 cell = floor(q / size);
            vec2 f = fract(q / size) * size;
            float edge = min(min(f.x, size.x - f.x), min(f.y, size.y - f.y));
            float h = tHash(cell + uFieldSeed);
            if (h < uFields * 0.85 && away > 0.0) {
              float kind = fract(h * 7.31);
              vec3 crop = kind < 0.45 ? vec3(0.62, 0.48, 0.16)       // ripe wheat
                        : kind < 0.72 ? vec3(0.22, 0.4, 0.1)         // green crop
                        : vec3(0.36, 0.24, 0.14);                    // ploughed soil
              // Rows: stripes every 2.4 m, faded out where they'd shimmer
              float rc = (fract(h * 3.7) < 0.5 ? q.x : q.y) / 2.4;
              float aa = clamp(1.0 - fwidth(rc) * 1.4, 0.0, 1.0);
              float row = abs(fract(rc) - 0.5) * 2.0;
              float shade = mix(1.0, 0.8 + 0.35 * smoothstep(0.25, 0.75, row), aa);
              float inside = smoothstep(1.0, 3.5, edge);              // grassy margins between fields
              col = mix(col, tRecolour(base, crop) * 1.15 * shade, inside * away * 0.85);
            }
          }
          // The dirt access road
          col = mix(col, tRecolour(base, uEarth) * (1.0 + 0.1 * tNoise(p * 1.3)), vTerr.y * 0.9);
          diffuseColor.rgb = mix(base, col, uDetail);
        }`);
  };
  mat.customProgramCacheKey = () => `${beforeKey}+terrain`;
  mat.needsUpdate = true;
  return u;
}
