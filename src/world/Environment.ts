/**
 * Environment - Rich outdoor scenery using InstancedMesh for performance.
 *
 * Instead of thousands of individual meshes, uses instanced rendering
 * where one draw call renders hundreds of copies with different transforms.
 * Reduces draw calls from ~3000 to ~30.
 */

import { applyMakeRoom, applyWindSway } from './Atmos';
import * as THREE from 'three';
import { SEASON_LOOK, type Season } from './Seasons';
import {
  plantLook, plantField, plantMaterial, grassGeometry, flowerGeometry, bushGeometry, crownGeometry,
  bareCrownGeometry, pineGeometry, rockGeometry, type PlantLook,
} from './plants';
import { bakeStatic, createVertexPbrMaterial } from '../core/bakeStatic';
import { fitCopies } from '../core/inView';
import { part, type Steps } from '../core/slices';
import { RUN_ON, type RailTrack } from '../rail/RailTrack';
import { createBallastGeometry, createBallastMaterial } from './trackBed';
import { Terrain, valueNoise, worldGround, FORMATION_LEFT, FORMATION_RIGHT, FORMATION_SLOPE, FORMATION_TOP, type RoadNear } from './Terrain';
import { Lineside } from './Lineside';
import { buildRidgelines } from './Ridgelines';
import { QUALITY_PRESETS, loadQuality } from '../core/quality';
import { seededRandom } from '../game/defects';
import type { SignalHead } from './Signals';

/**
 * The strip on the track's left (m from the centre line) that trees keep out
 * of, so they don't stand between the chase camera (16-18 m out) and the cars
 */
const CHASE_VIEW_NEAR = 4.5;
const CHASE_VIEW_FAR = 21;

/**
 * The land past the ends of the job (m): everything grows on for PLANTS_ON
 * metres, and trees (all you can make out further away) as far as TREES_ON.
 */
const PLANTS_ON = 110;
const TREES_ON = 600;

export interface EnvironmentOptions {
  /**
   * Keep one side of the track free of scenery (e.g. for an ocean).
   * side: -1 = the track's left (−x on a northbound track), 1 = right.
   * beyond: metres from the track centre where the clear zone starts.
   */
  clearSide?: { side: -1 | 1; beyond: number };
  /** Extra no-scenery areas (roads, landmarks): return true to keep (x, z) clear */
  blocked?: (x: number, z: number) => boolean;
  /** Rivers and roads the ground makes way for (see TerrainOptions) */
  river?: (x: number, z: number) => number;
  road?: (x: number, z: number) => RoadNear | null;
  /** Which side is built up and dead level (the city): -1 left, 1 right */
  flatSide?: -1 | 1;
  /** Metres from a spot to the nearest road or river, however far off: the distant hills leave valleys for them */
  passes?: (x: number, z: number) => number;
  /** 0..1 snow on the trees, grass and hills (snowy routes) */
  snow?: number;
  /** How much woodland: 1 = forest (default), lower = open country */
  trees?: number;
  /** Distant mountain ranges: 0 = none (flat horizon), 1 = default, >1 = taller */
  mountains?: number;
  /** Time of year (see world/Seasons.ts); default summer */
  season?: Season;
}

const SNOW_WHITE = new THREE.Color(0xe6ecf2);

/**
 * A cheaper look-alike for a fully rough, non-metal standard material.
 * MeshLambertMaterial does the same diffuse lighting (and fog, shadows,
 * textures, flat shading) without the specular maths of MeshStandardMaterial,
 * which only matters for shiny or metal surfaces. Anything else is returned
 * unchanged. The same original always maps to the same copy.
 */
const matteCache = new WeakMap<THREE.Material, THREE.Material>();
export function toMatte(m: THREE.Material): THREE.Material {
  const s = m as THREE.MeshStandardMaterial;
  if (!s.isMeshStandardMaterial || s.roughness < 0.85 || s.metalness > 0.05
      || s.normalMap || s.roughnessMap || s.metalnessMap) return m;
  const hit = matteCache.get(m);
  if (hit) return hit;
  const lambert = new THREE.MeshLambertMaterial({
    color: s.color, map: s.map, emissive: s.emissive, emissiveIntensity: s.emissiveIntensity,
    emissiveMap: s.emissiveMap, flatShading: s.flatShading, fog: s.fog, side: s.side,
    transparent: s.transparent, opacity: s.opacity, vertexColors: s.vertexColors,
    alphaTest: s.alphaTest, depthWrite: s.depthWrite,
  });
  lambert.name = s.name;
  matteCache.set(m, lambert);
  m.dispose();
  return lambert;
}

export class Environment {
  readonly group: THREE.Group;
  private track: RailTrack | null = null;
  private options: EnvironmentOptions;

  /** Pre-computed occupancy grid — avoids 101 spline samples per isOnTrack() call */
  private occupancyGrid: Set<string> | null = null;
  private static readonly GRID_CELL = 2; // meters per cell

  /** Track centre x sampled every 2m of z, so scenery can follow any route */
  private centerLookup: { z: number; x: number }[] = [];

  constructor(track?: RailTrack, options: EnvironmentOptions = {}) {
    this.group = new THREE.Group();
    this.track = track ?? null;
    this.options = options;
  }

  /** Grow everything. A long job, so in steps: see core/slices.ts */
  *build(): Steps {
    const options = this.options;
    this.buildCenterLookup();
    this.buildOccupancyGrid();
    yield 0.05;
    yield* part(this.addTerrain(), 0.05, 0.45);
    this.plants = plantLook(worldGround.region, options.season ?? 'summer');
    this.addTracksideGroundCover();
    this.addInstancedTrees();
    yield 0.55;
    this.addInstancedBushes();
    this.addInstancedRocks();
    yield 0.6;
    yield* part(this.addInstancedGrass(), 0.6, 0.8);
    this.addTrackSideDetails();
    // (stars now come from the SkyDome shader, which fades them in only at night)
    if (options.season && options.season !== 'summer' && !(options.snow && options.snow > 0.3)) {
      this.applySeason(options.season);
    }
    if (options.snow) this.applySnow(options.snow);
    // Thousands of trees, bushes, rocks and grass tufts: shade them with the
    // cheaper matte material (they're fully rough, so it looks the same)
    this.group.traverse((o) => {
      const inst = o as THREE.InstancedMesh;
      if (!inst.isInstancedMesh) return;
      const { sway, room } = (inst.material as THREE.Material).userData;
      inst.material = toMatte(inst.material as THREE.Material);
      // Trees, bushes and grass move in the wind (see world/Atmos.ts)
      if (sway && !(inst.material as THREE.Material).userData.swayApplied) {
        applyWindSway(inst.material as THREE.Material);
        (inst.material as THREE.Material).userData.swayApplied = true;
      }
      if (room && !(inst.material as THREE.Material).userData.roomApplied) {
        applyMakeRoom(inst.material as THREE.Material, room);
        (inst.material as THREE.Material).userData.roomApplied = true;
      }
    });
    // Hundreds of one-off poles, signs, hills and mountains never move:
    // merge them into one mesh per material (instanced trees etc. are skipped)
    bakeStatic(this.group, { vertexMaterial: createVertexPbrMaterial() });
    yield 0.85;
    // Added after the merge: they already are one draw call each
    this.addLineside();
    yield 0.9;
    this.addDistantMountains();
    yield 0.95;
    // From here on only the plants, rocks and posts in view are drawn
    // (1 m: the wind moves their tops about)
    this.group.traverse((o) => { if ((o as THREE.InstancedMesh).isInstancedMesh) fitCopies(o as THREE.InstancedMesh, 20, 1); });
  }

  /**
   * Season look for the merged scenery (hills and so on): tint anything
   * green. Trees, bushes and grass get their season colours in plants.ts.
   */
  private applySeason(season: Season): void {
    const look = SEASON_LOOK[season];
    if (look.grassAmount <= 0) return;
    const tint = new THREE.Color(look.grass);
    const seen = new Set<THREE.Material>();
    this.group.traverse((obj) => {
      const mat = (obj as THREE.Mesh).material as THREE.MeshStandardMaterial | undefined;
      if (!mat || seen.has(mat) || !mat.isMeshStandardMaterial) return;
      seen.add(mat);
      const col = mat.color;
      if (col.g > col.r && col.g > col.b && mat.emissiveIntensity <= 0.1) col.lerp(tint, look.grassAmount);
    });
  }

  /**
   * Snow-covered look: whiten anything green (trees, bushes, grass, hills)
   * and lightly dust the rocks and mountains. Done once, after building.
   */
  private applySnow(amount: number): void {
    const seen = new Set<THREE.Material>();
    this.group.traverse((obj) => {
      const mat = (obj as THREE.Mesh).material as THREE.MeshStandardMaterial | undefined;
      if (!mat || seen.has(mat) || !(mat as THREE.MeshStandardMaterial).isMeshStandardMaterial) return;
      seen.add(mat);
      const c = mat.color;
      const greenish = c.g > c.r && c.g > c.b;
      if (mat.emissiveIntensity > 0.1 && !greenish) return; // signal lamps etc.
      c.lerp(SNOW_WHITE, (greenish ? 0.6 : 0.3) * amount);
    });
  }

  /**
   * Sample the real track so trackCenterX() follows whichever route this job
   * uses. (All routes head generally +z, so z → x is a simple lookup.)
   */
  private buildCenterLookup(): void {
    if (!this.track) return;
    const len = this.track.totalLength;
    for (let d = -RUN_ON; d < len + RUN_ON; d += 2) {
      const p = this.track.getTrackPoint(d).position;
      this.centerLookup.push({ z: p.z, x: p.x });
      if (d >= 0 && d < len) this.jobZEnd = p.z;
    }
    this.jobZStart = this.track.getTrackPoint(0).position.z;
  }

  /** Where the job starts and stops on the map (z). The line and the land go on: see the "run-on" parts below */
  private jobZStart = -10;
  private jobZEnd = 350;

  /** The end of the route, plus a margin (z) */
  private get zEnd(): number {
    return this.jobZEnd + 20;
  }

  /** Scenery counts were tuned for a ~390 m stretch; longer routes get more */
  private get lengthScale(): number {
    return Math.max(1, (this.zEnd + 20) / 390);
  }

  /** x of the track centre line at a given z (interpolated) */
  private trackCenterX(z: number): number {
    const t = this.centerLookup;
    if (t.length === 0) return 0;
    if (z <= t[0].z) return t[0].x;
    if (z >= t[t.length - 1].z) return t[t.length - 1].x;
    // Binary search for the samples either side of z
    let lo = 0, hi = t.length - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (t[mid].z <= z) lo = mid; else hi = mid;
    }
    const k = (z - t[lo].z) / Math.max(1e-6, t[hi].z - t[lo].z);
    return t[lo].x + (t[hi].x - t[lo].x) * k;
  }

  /**
   * Is (x, z) in the chase camera's line of sight? The chase view (camera 1)
   * stands ~16 m out on the track's LEFT and looks across at the cars, so a
   * tree in that strip stands right in front of the lens (a big dark blob in
   * the forest). Trees skip it; low things (grass, rocks) don't need to.
   */
  private inChaseView(x: number, z: number): boolean {
    // Which way is the track's right in world x? (+1: right is +x)
    const right = this.track ? Math.sign(this.track.getTrackPoint(1).right.x) || 1 : 1;
    const lat = (x - this.trackCenterX(z)) * right; // + = right of the track
    return lat < -CHASE_VIEW_NEAR && lat > -CHASE_VIEW_FAR;
  }

  /** Is (x, z) inside the side that must stay clear (e.g. the ocean)? */
  private isInClearZone(x: number, z: number): boolean {
    const clear = this.options.clearSide;
    if (!clear) return false;
    // On a northbound (+z) track, the track's right is +x, so side -1 is −x
    return (x - this.trackCenterX(z)) * clear.side > clear.beyond;
  }

  /** Build a grid of cells occupied by the track for O(1) collision checks */
  private buildOccupancyGrid(): void {
    if (!this.track) return;
    const grid = new Set<string>();
    const cell = Environment.GRID_CELL;
    const len = this.track.totalLength;
    // Sample every 2m along the track (denser than the old 101 samples)
    for (let d = 0; d < len; d += 2) {
      const tp = this.track.getTrackPoint(d);
      // Mark cells for main track (5m clearance → 3 cells radius)
      const cx = Math.floor(tp.position.x / cell);
      const cz = Math.floor(tp.position.z / cell);
      for (let dx = -3; dx <= 3; dx++) {
        for (let dz = -3; dz <= 3; dz++) {
          grid.add(`${cx + dx},${cz + dz}`);
        }
      }
      // Mark cells for adjacent track (5m offset, 4m clearance → 2 cells radius)
      const ax = Math.floor((tp.position.x + tp.right.x * 5) / cell);
      const az = Math.floor((tp.position.z + tp.right.z * 5) / cell);
      for (let dx = -2; dx <= 2; dx++) {
        for (let dz = -2; dz <= 2; dz++) {
          grid.add(`${ax + dx},${az + dz}`);
        }
      }
    }
    this.occupancyGrid = grid;
  }

  /** True if scenery can't go here: on/near a track, or in the clear zone (ocean) */
  private isOnTrack(x: number, z: number): boolean {
    if (this.isInClearZone(x, z)) return true;
    if (this.options.blocked?.(x, z)) return true;
    if (!this.track) return Math.abs(x - this.trackCenterX(z)) < 8;
    // Past the ends of the job the line runs nearly straight up the map: just measure across
    if (z < this.jobZStart || z > this.jobZEnd) {
      const lat = (x - this.trackCenterX(z)) * this.rightSign;
      return lat > -7 && lat < 12;
    }
    if (this.occupancyGrid) {
      const cell = Environment.GRID_CELL;
      return this.occupancyGrid.has(`${Math.floor(x / cell)},${Math.floor(z / cell)}`);
    }
    return false;
  }

  private getTrackSidePoint(dist: number, lateralOffset: number) {
    if (!this.track) {
      return { x: this.trackCenterX(dist) + lateralOffset, y: -0.6, z: dist, angle: 0 };
    }
    const tp = this.track.getTrackPoint(dist);
    return {
      x: tp.position.x + tp.right.x * lateralOffset,
      y: tp.position.y - 0.15,
      z: tp.position.z + tp.right.z * lateralOffset,
      angle: Math.atan2(tp.forward.x, tp.forward.z),
    };
  }

  private rand(min: number, max: number) { return min + Math.random() * (max - min); }

  // ---- TERRAIN ----
  /** The shaped ground (hills, ditches, cuttings, access road): see world/Terrain.ts */
  private terrain!: Terrain;

  /** Ground height under a point (use instead of the old flat -0.6) */
  private gy(x: number, z: number): number {
    return this.terrain.heightAt(x, z);
  }

  /** 1 = full scenery detail, lower on the Low graphics preset */
  private get detail(): number {
    return QUALITY_PRESETS[loadQuality()].sceneryDetail;
  }

  private *addTerrain(): Steps {
    const zStart = this.jobZStart;
    const right = this.track ? this.track.getTrackPoint(1).right.x : 1;
    this.terrain = new Terrain((z) => this.trackCenterX(z), zStart, this.zEnd - 20, right, worldGround.region, {
      clearSide: this.options.clearSide,
      flatSide: this.options.flatSide,
      blocked: this.options.blocked,
      snow: this.options.snow,
      mountains: this.options.mountains,
      river: this.options.river,
      road: this.options.road,
      detail: this.detail,
    });
    yield* part(this.terrain.shapeLand(), 0, 0.8);
    // Swap it into the game's ground mesh (keeps its texture, tint and cloud shadows)
    yield* part(this.terrain.install(), 0.8, 1);
  }

  // ---- TRACKSIDE (uses actual spline) ----
  /**
   * The formation: one raised, gravelled shoulder under both tracks, with
   * sloping sides that run down into the ditches. Instanced (1 draw call).
   * Left out where something else is built (crossings, bridges, tunnels, the platform).
   */
  private addTracksideGroundCover(): void {
    if (!this.track) return;
    const trackLen = this.track.totalLength;
    const piece = 5;
    // (all the way out into the haze, like the track on it)
    const from = -RUN_ON + piece / 2, to = trackLen + RUN_ON;
    const width = FORMATION_LEFT + FORMATION_RIGHT;
    // 0.65 m deep: its sloping sides reach right down into the ditches
    const geo = createBallastGeometry(width, width + FORMATION_SLOPE * 2, 0.65, piece + 0.3);
    // Dirtier, browner stone than the clean ballast under the ties
    const mat = createBallastMaterial(0xc2b6a2);
    const count = Math.ceil((to - from) / piece);
    const inst = new THREE.InstancedMesh(geo, mat, count);
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const up = new THREE.Vector3(0, 1, 0);
    const one = new THREE.Vector3(1, 1, 1);
    const p = new THREE.Vector3();
    let idx = 0;
    for (let d = from; d < to; d += piece) {
      const tp = this.track.getTrackPoint(d);
      if (this.options.blocked?.(tp.position.x, tp.position.z)) continue;
      // centred between the left edge and the right edge (past the freight track)
      p.copy(tp.position).addScaledVector(tp.right, (FORMATION_RIGHT - FORMATION_LEFT) / 2);
      p.y = FORMATION_TOP;
      q.setFromAxisAngle(up, Math.atan2(tp.forward.x, tp.forward.z));
      inst.setMatrixAt(idx++, m.compose(p, q, one));
    }
    inst.count = idx;
    inst.instanceMatrix.needsUpdate = true;
    inst.computeBoundingSphere();
    inst.receiveShadow = true;
    this.group.add(inst);
  }

  // ---- PLANTS AND ROCKS (what they look like: see world/plants.ts) ----
  /** This route's plant colours at this time of year */
  private plants!: PlantLook;
  /** 0..1: snow lying on the plants */
  private get snowy(): number { return (this.options.snow ?? 0) > 0.3 ? 1 : 0; }

  /**
   * Scatter up to `n` places along the route, between `near` and `far` metres
   * either side of the track, skipping anything that must stay clear.
   */
  private scatter(n: number, near: number, far: number, keepViewClear: boolean): { x: number; z: number }[] {
    const out: { x: number; z: number }[] = [];
    for (let i = 0; i < n; i++) {
      const z = this.rand(-20, this.zEnd + 10);
      const side = Math.random() > 0.5 ? 1 : -1;
      const x = this.trackCenterX(z) + side * this.rand(near, far);
      if (this.isOnTrack(x, z) || (keepViewClear && this.inChaseView(x, z))) continue;
      out.push({ x, z });
    }
    return out;
  }

  /**
   * The same past both ends of the job, where the line runs on: as thick as
   * on the job at first, thinner further out where the haze hides it.
   * @param perMetre - how many to try per metre of line at full thickness
   * @param reach - how far past the ends (m)
   */
  private scatterOn(perMetre: number, near: number, far: number, reach: number, keepViewClear: boolean): { x: number; z: number; u: number }[] {
    const out: { x: number; z: number; u: number }[] = [];
    const n = Math.round(perMetre * reach * 2);
    const r = this.farRandom;
    for (let i = 0; i < n; i++) {
      const u = r() * reach;          // metres past the end of the job
      const start = r() < 0.5;
      const side = r() > 0.5 ? 1 : -1;
      const across = near + r() * (far - near);
      if (r() > 1 - Math.max(0, u - 120) / reach * 0.7) continue;
      const z = start ? this.jobZStart - 10 - u : this.zEnd + 10 + u;
      const x = this.trackCenterX(z) + side * across;
      if (this.isOnTrack(x, z) || (keepViewClear && u < 90 && this.inChaseView(x, z))) continue;
      out.push({ x, z, u });
    }
    return out;
  }

  /**
   * Random numbers for everything past the ends of the job. Kept apart from
   * Math.random, so the job's own scenery is the same with or without it.
   */
  private farRandom = seededRandom(90210);
  /** Random numbers for colouring a field: the job's plants first, then `far` ones past its ends */
  private fieldRandom(jobPlants: number): () => number {
    let left = jobPlants * 2; // (plantField draws two per plant)
    return () => (left-- > 0 ? Math.random() : this.farRandom());
  }
  /** +1 if the track's right-hand side is +x */
  private get rightSign(): number {
    return this.track ? Math.sign(this.track.getTrackPoint(1).right.x) || 1 : 1;
  }

  /**
   * Trees far past the ends of the job: one mesh per end, without shadows
   * (nobody could see them), so an end behind the camera costs nothing.
   */
  private addFarTrees(places: { x: number; z: number; u: number }[], geo: () => THREE.BufferGeometry,
                      place: (x: number, z: number) => THREE.Matrix4, palette: number[], snow: number, solid: boolean): void {
    for (const start of [true, false]) {
      const here = places.filter((p) => (p.z < this.jobZStart) === start).map((p) => place(p.x, p.z));
      const inst = here.length ? plantField(geo(), plantMaterial(solid, true, 5), here, palette, snow, this.farRandom) : null;
      if (inst) this.group.add(inst);
    }
  }

  /** Position + turn + size as a matrix (sy: height, s: width) */
  private place(x: number, y: number, z: number, turn: number, s: number, sy: number, tilt = 0): THREE.Matrix4 {
    return new THREE.Matrix4().compose(
      new THREE.Vector3(x, y, z),
      new THREE.Quaternion().setFromEuler(new THREE.Euler(tilt, turn, tilt * 0.6)),
      new THREE.Vector3(s, sy, s));
  }

  private addInstancedTrees(): void {
    const density = this.options.trees ?? 1;
    const season = this.options.season ?? 'summer';
    const snow = this.snowy;
    const look = this.plants;
    const trunks: THREE.Matrix4[] = [];
    const farTrunks: THREE.Matrix4[] = []; // (past the ends of the job)

    // Firs, in all sizes from sapling to full grown
    const pines: THREE.Matrix4[] = [];
    for (const { x, z } of this.scatter(400 * this.lengthScale * density, 5, 50, true)) {
      const size = 0.65 + Math.pow(Math.random(), 1.5) * 1.35;
      const slim = 0.8 + Math.random() * 0.25;
      const turn = Math.random() * Math.PI * 2;
      const y = this.gy(x, z);
      trunks.push(this.place(x, y + 0.6 * size, z, turn, size, size));
      pines.push(this.place(x, y + 2.05 * size, z, turn, size * 1.15 * slim, size * 1.45));
    }
    const own = new THREE.Color(look.pine[0]);
    // The same woods carry on past the ends of the job
    const r = this.farRandom;
    const jobPines = pines.length;
    const farPines = this.scatterOn(1.03 * density, 5, 50, TREES_ON, true);
    for (const { x, z, u } of farPines) {
      if (u > PLANTS_ON) continue; // (those are drawn separately, below)
      const size = 0.65 + Math.pow(r(), 1.5) * 1.35, slim = 0.8 + r() * 0.25, turn = r() * Math.PI * 2;
      const y = this.gy(x, z);
      farTrunks.push(this.place(x, y + 0.6 * size, z, turn, size, size));
      pines.push(this.place(x, y + 2.05 * size, z, turn, size * 1.15 * slim, size * 1.45));
    }
    this.addFarTrees(farPines.filter((p) => p.u > PLANTS_ON), () => pineGeometry(snow, own), (x, z) => {
      const size = 0.65 + Math.pow(r(), 1.5) * 1.35;
      return this.place(x, this.gy(x, z) + 1.6 * size, z, r() * 6.28, size * 1.05, size * 1.45); // (low enough to hide that it has no trunk)
    }, look.pine, snow, true);
    const pine = plantField(pineGeometry(snow, own), plantMaterial(true, true, 5), pines, look.pine, snow, this.fieldRandom(jobPines));

    // Broadleaf trees. In winter they are bare branches, not brown balls
    const bare = season === 'winter' && worldGround.region !== 'coast' && worldGround.region !== 'desert';
    const crowns: THREE.Matrix4[] = [];
    for (const { x, z } of this.scatter(100 * this.lengthScale * Math.min(1, density * 1.5), 6, 45, true)) {
      const size = 0.9 + Math.random() * 0.8;
      const turn = Math.random() * Math.PI * 2;
      const y = this.gy(x, z);
      trunks.push(this.place(x, y + 0.75 * size, z, turn, size, size * 1.2));
      crowns.push(this.place(x, y + 2.55 * size, z, turn, size * (1.15 + Math.random() * 0.25), size * (1 + Math.random() * 0.2)));
    }
    const leaves = bare ? SEASON_LOOK.winter.canopy : season === 'summer' ? look.leaf : SEASON_LOOK[season].canopy;
    const crownShape = () => (bare ? bareCrownGeometry() : crownGeometry(snow, new THREE.Color(leaves[0])));
    const jobCrowns = crowns.length;
    const farCrowns = this.scatterOn(0.26 * Math.min(1, density * 1.5), 6, 45, TREES_ON, true);
    for (const { x, z, u } of farCrowns) {
      if (u > PLANTS_ON) continue;
      const size = 0.9 + r() * 0.8, turn = r() * Math.PI * 2;
      const y = this.gy(x, z);
      farTrunks.push(this.place(x, y + 0.75 * size, z, turn, size, size * 1.2));
      crowns.push(this.place(x, y + 2.55 * size, z, turn, size * (1.15 + r() * 0.25), size * (1 + r() * 0.2)));
    }
    this.addFarTrees(farCrowns.filter((p) => p.u > PLANTS_ON), crownShape, (x, z) => {
      const size = 0.9 + r() * 0.8;
      return this.place(x, this.gy(x, z) + 1.7 * size, z, r() * 6.28, size * 1.25, size * 1.15);
    }, leaves, bare ? 0 : snow, !bare);
    trunks.push(...farTrunks);
    const crown = plantField(crownShape(), plantMaterial(!bare, true, 5), crowns, leaves, bare ? 0 : snow, this.fieldRandom(jobCrowns));

    const trunkGeo = new THREE.CylinderGeometry(0.08, 0.15, 1.5, 6);
    const trunkMat = new THREE.MeshStandardMaterial({ color: 0x6a4a34, roughness: 0.95 });
    trunkMat.userData.room = 5; // like the tree it carries
    const trunk = new THREE.InstancedMesh(trunkGeo, trunkMat, trunks.length);
    trunks.forEach((m, i) => trunk.setMatrixAt(i, m));
    trunk.instanceMatrix.needsUpdate = true;
    trunk.computeBoundingSphere();
    for (const inst of [pine, crown, trunk]) {
      if (!inst || !inst.count) continue;
      inst.castShadow = true;
      this.group.add(inst);
    }
  }

  private addInstancedBushes(): void {
    const look = this.plants;
    const places = this.scatter(260 * this.lengthScale * look.bushAmount, 6, 34, false)
      // Bushes grow in thickets with open ground between them, not evenly spread
      .filter(({ x, z }) => valueNoise(x / 16, z / 16, 5) > 0.42)
      .map(({ x, z }) => {
        const size = 0.5 + Math.random() * 0.8;
        return this.place(x, this.gy(x, z) - 0.05, z, Math.random() * Math.PI * 2, size, size * (0.8 + Math.random() * 0.4));
      });
    const own = new THREE.Color(look.bush[0]);
    const jobBushes = places.length, r = this.farRandom;
    for (const { x, z } of this.scatterOn(0.67 * look.bushAmount, 6, 34, PLANTS_ON, false)) {
      if (valueNoise(x / 16, z / 16, 5) <= 0.42) continue;
      const size = 0.5 + r() * 0.8;
      places.push(this.place(x, this.gy(x, z) - 0.05, z, r() * 6.28, size, size * (0.8 + r() * 0.4)));
    }
    const inst = plantField(bushGeometry(this.snowy, own), plantMaterial(true, true, 3.5), places, look.bush, this.snowy, this.fieldRandom(jobBushes));
    if (!inst) return;
    inst.castShadow = true;
    this.group.add(inst);
  }

  private addInstancedRocks(): void {
    const look = this.plants;
    const places = this.scatter(120 * this.lengthScale, 6, 34, false).map(({ x, z }) => {
      // Mostly small stones, now and then a real boulder
      const size = 0.3 + Math.pow(Math.random(), 3) * 1.3;
      return this.place(x, this.gy(x, z), z, Math.random() * Math.PI * 2, size, size * (0.7 + Math.random() * 0.5), (Math.random() - 0.5) * 0.5);
    });
    const own = new THREE.Color(look.rock[0]);
    const jobRocks = places.length, r = this.farRandom;
    for (const { x, z } of this.scatterOn(0.31, 6, 34, PLANTS_ON, false)) {
      const size = 0.3 + Math.pow(r(), 3) * 1.3;
      places.push(this.place(x, this.gy(x, z), z, r() * 6.28, size, size * (0.7 + r() * 0.5), (r() - 0.5) * 0.5));
    }
    const inst = plantField(rockGeometry(this.snowy, own), plantMaterial(true, false, 3.5), places, look.rock, this.snowy, this.fieldRandom(jobRocks));
    if (!inst) return;
    inst.castShadow = true;
    this.group.add(inst);
  }

  /**
   * Grass: thousands of tufts in one draw call. Tall and thick at the foot of
   * the gravel shoulder (nobody mows there), then in drifts across the land.
   * Tufts further out are drawn wider: thinner than a game pixel, they would
   * flicker as you drive past.
   */
  private *addInstancedGrass(): Steps {
    if (!this.track) return;
    const look = this.plants;
    const snow = this.snowy;
    const len = this.track.totalLength;
    const right = Math.sign(this.track.getTrackPoint(1).right.x) || 1;
    const perMetre = 34 * look.grassAmount * this.detail * (snow ? 0.45 : 1);
    const n = Math.min(24000, Math.round(len * perMetre));
    const tufts: THREE.Matrix4[] = [];
    const flowers: THREE.Matrix4[] = [];
    /** Try to grow one tuft (and maybe a flower) at z */
    const tuft = (z: number, random: () => number) => {
      const side = random() < 0.5 ? -1 : 1;
      // Squared: most of it grows near the line, where you can see it
      const r = random();
      const out = 0.7 + r * r * 30;
      const edge = side < 0 ? FORMATION_LEFT : FORMATION_RIGHT;
      const x = this.trackCenterX(z) + side * right * (edge + out);
      if (this.isInClearZone(x, z) || this.options.blocked?.(x, z)) return;
      const shoulder = out < 2.4;
      const drift = valueNoise(x / 7, z / 7, 21) * 0.7 + valueNoise(x / 2.3, z / 2.3, 22) * 0.3;
      if (!shoulder && drift < 0.36) return;
      const y = this.gy(x, z) - 0.04;
      const h = look.grassHeight * (0.5 + random() * 0.6) * (shoulder ? 1.15 : 0.25 + drift * 0.95);
      const w = (0.55 + random() * 0.45) * (0.8 + out * 0.05) * Math.max(0.7, look.grassHeight * 1.5);
      tufts.push(this.place(x, y, z, random() * Math.PI * 2, w, h, (random() - 0.5) * 0.3));
      // Flowers grow in patches among the grass
      if (look.flowers.length && !snow && valueNoise(x / 9, z / 9, 33) > 0.66 && random() < 0.35) {
        const s = 0.8 + random() * 0.7 + out * 0.03;
        flowers.push(this.place(x + 0.1, y, z + 0.1, random() * Math.PI * 2, s, 0.7 + h));
      }
    };
    for (let i = 0; i < n; i++) {
      tuft(this.rand(-15, this.zEnd + 5), Math.random);
      if (i % 4000 === 3999) yield 0.7 * (i / n);
    }
    const jobTufts = tufts.length, jobFlowers = flowers.length;
    // The first stretch past each end too, thinning out as it goes
    const r = this.farRandom;
    for (let i = Math.round((n / len) * PLANTS_ON); i > 0; i--) {
      const u = r() * r() * PLANTS_ON * 1.3;
      tuft(r() < 0.5 ? this.jobZStart - 5 - u : this.zEnd + 5 + u, r);
    }
    const grass = plantField(grassGeometry(), plantMaterial(false, true, 1.5), tufts,
      snow ? [0xd8d4c4, 0xc4bca4, 0xe6e8ea] : look.grass, 0, this.fieldRandom(jobTufts));
    if (grass) { grass.receiveShadow = true; this.group.add(grass); }
    const bloom = plantField(flowerGeometry(), plantMaterial(true, true, 1.5), flowers, look.flowers, 0, this.fieldRandom(jobFlowers));
    if (bloom) this.group.add(bloom);
  }

  /**
   * Lineside objects stand at fixed distances from the track centre, measured
   * along the track's "right" direction so they stay put on curves too.
   * The adjacent track (+5 m) carries freight trains about 2.8 m wide, so
   * nothing may stand between ~3.4 and ~6.6 m on the right.
   */
  private placeLineside(g: THREE.Object3D, dist: number, lateral: number): boolean {
    const p = this.getTrackSidePoint(dist, lateral);
    if (this.options.blocked?.(p.x, p.z) || this.isInClearZone(p.x, p.z)) return false;
    // On the gravel shoulder (formation) or on the ground beyond it
    const onFormation = lateral > -FORMATION_LEFT && lateral < FORMATION_RIGHT;
    g.position.set(p.x, onFormation ? FORMATION_TOP : this.gy(p.x, p.z), p.z);
    g.rotation.y = p.angle;
    this.group.add(g);
    return true;
  }

  /** Telegraph poles with sagging wires, and fences: see world/Lineside.ts (3 draw calls) */
  private addLineside(): void {
    if (!this.track) return;
    const lineside = new Lineside(this.track, {
      ground: (x, z) => this.gy(x, z),
      skip: (x, z) => this.isInClearZone(x, z) || !!this.options.blocked?.(x, z),
      clearSide: this.options.clearSide?.side,
      random: Math.random,
      farRandom: this.farRandom,
    });
    this.group.add(lineside.group);
  }

  // ---- TRACKSIDE DETAILS ----
  private addTrackSideDetails(): void {
    const metalMat = new THREE.MeshStandardMaterial({ color: 0x555555, metalness: 0.5 });
    const signMat = new THREE.MeshStandardMaterial({ color: 0xcccc00 });
    const len = this.track ? this.track.totalLength : 350;

    /** Add a part to a group with its middle `y` metres up. (`add` returns the group, not the part: position the part itself) */
    const piece = (g: THREE.Group, geo: THREE.BufferGeometry, mat: THREE.Material, y: number) => {
      const mesh = new THREE.Mesh(geo, mat);
      mesh.position.y = y;
      g.add(mesh);
    };

    // Mileposts (beyond the adjacent track, so passing trains miss them)
    for (let d = -300; d < len + 300; d += 50) {
      if (d === 0) continue; // (the first signal stands there)
      const g = new THREE.Group();
      piece(g, new THREE.BoxGeometry(0.05, 1, 0.05), metalMat, 0.5);
      piece(g, new THREE.BoxGeometry(0.25, 0.18, 0.03), signMat, 0.9); // (its face along the track, to be read from a train)
      this.placeLineside(g, d, 7.4);
    }

    // Signals for the freight track (beyond it, on the right). Only the posts:
    // the lamps change as trains pass, so world/Signals.ts draws them
    for (const want of [8, Math.round(len * 0.45) + 12]) {
      const g = new THREE.Group();
      piece(g, new THREE.CylinderGeometry(0.06, 0.08, 5.6, 6), metalMat, 2.8);
      piece(g, new THREE.BoxGeometry(0.45, 1.1, 0.18), metalMat, 5.2);
      // Something in the way (a crossing, a bridge)? Stand it a bit further along
      let d = want;
      while (d < want + 120 && !this.placeLineside(g, d, 7.6)) d += 10;
      if (!g.parent) continue;
      g.updateMatrixWorld(true);
      // Lamps face back down the track, toward trains coming up it
      this.signalHeads.push({
        dist: d, track: 'next',
        green: new THREE.Vector3(0, 5.45, -0.14).applyMatrix4(g.matrixWorld),
        red: new THREE.Vector3(0, 4.95, -0.14).applyMatrix4(g.matrixWorld),
      });
    }
  }
  /** Signals built by addTrackSideDetails (their lamps are drawn by world/Signals.ts) */
  readonly signalHeads: SignalHead[] = [];

  // ---- MOUNTAINS ----
  /**
   * Layered ridgelines with atmospheric fade, snowcaps and tree lines
   * (see world/Ridgelines.ts). All ranges are one mesh: one draw call.
   */
  private addDistantMountains(): void {
    const scale = this.options.mountains ?? 1;
    if (scale <= 0) return; // flat country: an open horizon
    const ridges = buildRidgelines({
      centre: (z) => this.trackCenterX(z),
      zStart: this.jobZStart,
      zEnd: this.zEnd,
      rightSign: this.track ? Math.sign(this.track.getTrackPoint(1).right.x) || 1 : 1,
      region: worldGround.region,
      scale,
      clearSide: this.options.clearSide?.side,
      snow: this.options.snow ?? 0,
      seed: this.terrain.seed,
      passes: this.options.passes,
    });
    if (ridges) this.group.add(ridges);
  }
}
