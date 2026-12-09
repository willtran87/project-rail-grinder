/**
 * Environment - Rich outdoor scenery using InstancedMesh for performance.
 *
 * Instead of thousands of individual meshes, uses instanced rendering
 * where one draw call renders hundreds of copies with different transforms.
 * Reduces draw calls from ~3000 to ~30.
 */

import { applyWindSway } from './Atmos';
import * as THREE from 'three';
import { SEASON_LOOK, type Season } from './Seasons';
import { bakeStatic, createVertexPbrMaterial } from '../core/bakeStatic';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { RailTrack } from '../rail/RailTrack';
import { createBallastGeometry, createBallastMaterial } from './trackBed';
import { Terrain, worldGround, FORMATION_LEFT, FORMATION_RIGHT, FORMATION_SLOPE, FORMATION_TOP } from './Terrain';
import { Lineside } from './Lineside';
import { buildRidgelines } from './Ridgelines';
import { QUALITY_PRESETS, loadQuality } from '../core/quality';

/**
 * The strip on the track's left (m from the centre line) that trees keep out
 * of, so they don't stand between the chase camera (16-18 m out) and the cars
 */
const CHASE_VIEW_NEAR = 4.5;
const CHASE_VIEW_FAR = 21;

export interface EnvironmentOptions {
  /**
   * Keep one side of the track free of scenery (e.g. for an ocean).
   * side: -1 = the track's left (−x on a northbound track), 1 = right.
   * beyond: metres from the track centre where the clear zone starts.
   */
  clearSide?: { side: -1 | 1; beyond: number };
  /** Extra no-scenery areas (roads, landmarks): return true to keep (x, z) clear */
  blocked?: (x: number, z: number) => boolean;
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
    this.buildCenterLookup();
    this.buildOccupancyGrid();
    this.addTerrain();
    this.addTracksideGroundCover();
    this.addShoulderGrass();
    this.addInstancedTrees();
    this.addInstancedBushes();
    this.addInstancedRocks();
    this.addInstancedGrass();
    this.addTelegraphPoles();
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
      const sway = (inst.material as THREE.Material).userData.sway;
      inst.material = toMatte(inst.material as THREE.Material);
      // Trees, bushes and grass move in the wind (see world/Atmos.ts)
      if (sway && !(inst.material as THREE.Material).userData.swayApplied) {
        applyWindSway(inst.material as THREE.Material);
        (inst.material as THREE.Material).userData.swayApplied = true;
      }
    });
    // Hundreds of one-off poles, signs, hills and mountains never move:
    // merge them into one mesh per material (instanced trees etc. are skipped)
    bakeStatic(this.group, { vertexMaterial: createVertexPbrMaterial() });
    // Added after the merge: they already are one draw call each
    this.addLineside();
    this.addDistantMountains();
  }

  /** Deciduous canopies (recoloured per tree for the season) */
  private decCanopy: THREE.InstancedMesh | null = null;

  /**
   * Season look: recolour each deciduous tree, tint the grass, bushes and
   * hills. Pines are evergreen and keep their colour.
   */
  private applySeason(season: Season): void {
    const look = SEASON_LOOK[season];
    if (this.decCanopy) {
      (this.decCanopy.material as THREE.MeshStandardMaterial).color.set(0xffffff);
      const c = new THREE.Color();
      for (let i = 0; i < this.decCanopy.count; i++) {
        c.set(look.canopy[Math.floor(Math.random() * look.canopy.length)]);
        this.decCanopy.setColorAt(i, c);
      }
      if (this.decCanopy.instanceColor) this.decCanopy.instanceColor.needsUpdate = true;
    }
    if (look.grassAmount <= 0) return;
    const tint = new THREE.Color(look.grass);
    const seen = new Set<THREE.Material>();
    this.group.traverse((obj) => {
      const mat = (obj as THREE.Mesh).material as THREE.MeshStandardMaterial | undefined;
      if (!mat || seen.has(mat) || !mat.isMeshStandardMaterial || mat.userData.evergreen) return;
      if (this.decCanopy && mat === this.decCanopy.material) return;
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
    for (let d = 0; d < this.track.totalLength; d += 2) {
      const p = this.track.getTrackPoint(d).position;
      this.centerLookup.push({ z: p.z, x: p.x });
    }
  }

  /** Furthest z the scenery needs to cover (the end of the route, plus a margin) */
  private get zEnd(): number {
    const t = this.centerLookup;
    return t.length ? t[t.length - 1].z + 20 : 370;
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
    const tp = this.track.getTrackPoint(Math.max(0, Math.min(this.track.totalLength - 1, dist)));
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

  private addTerrain(): void {
    const t = this.centerLookup;
    const zStart = t.length ? t[0].z : -10;
    const right = this.track ? this.track.getTrackPoint(1).right.x : 1;
    this.terrain = new Terrain((z) => this.trackCenterX(z), zStart, this.zEnd - 20, right, worldGround.region, {
      clearSide: this.options.clearSide,
      blocked: this.options.blocked,
      snow: this.options.snow,
      mountains: this.options.mountains,
      detail: this.detail,
    });
    // Swap it into the game's ground mesh (keeps its texture, tint and cloud shadows)
    this.terrain.install();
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
    const width = FORMATION_LEFT + FORMATION_RIGHT;
    // 0.65 m deep: its sloping sides reach right down into the ditches
    const geo = createBallastGeometry(width, width + FORMATION_SLOPE * 2, 0.65, piece + 0.3);
    // Dirtier, browner stone than the clean ballast under the ties
    const mat = createBallastMaterial(0x8e8678);
    const count = Math.ceil(trackLen / piece);
    const inst = new THREE.InstancedMesh(geo, mat, count);
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const up = new THREE.Vector3(0, 1, 0);
    const one = new THREE.Vector3(1, 1, 1);
    const p = new THREE.Vector3();
    let idx = 0;
    for (let d = piece / 2; d < trackLen; d += piece) {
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

  /**
   * Long, pale grass where the formation meets the ground: real lineside grass
   * grows tall here because nobody mows it. One instanced draw.
   */
  private addShoulderGrass(): void {
    if (!this.track) return;
    const len = this.track.totalLength;
    // A tuft: three thin blades leaning out from one root (merged into one shape)
    const blades: THREE.BufferGeometry[] = [];
    for (let b = 0; b < 3; b++) {
      const blade = new THREE.ConeGeometry(0.05, 0.7, 3).translate(0, 0.33, 0);
      blade.rotateZ(0.28).rotateY((b / 3) * Math.PI * 2 + 0.4);
      blades.push(blade);
    }
    const geo = mergeGeometries(blades, false)!;
    for (const b of blades) b.dispose();
    const mat = new THREE.MeshStandardMaterial({ color: 0x7c8a42, roughness: 1 });
    mat.userData.sway = true;
    const spacing = 0.75 / Math.max(0.4, this.detail);
    const list: THREE.Matrix4[] = [];
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const e = new THREE.Euler();
    const s = new THREE.Vector3();
    const p = new THREE.Vector3();
    for (let d = 0; d < len; d += spacing) {
      const tp = this.track.getTrackPoint(d);
      for (const side of [-1, 1]) {
        const edge = side < 0 ? FORMATION_LEFT : FORMATION_RIGHT;
        const lateral = side * (edge + 0.9 + Math.random() * 1.1);
        p.copy(tp.position).addScaledVector(tp.right, lateral);
        if (this.isInClearZone(p.x, p.z) || this.options.blocked?.(p.x, p.z)) continue;
        p.y = this.gy(p.x, p.z) - 0.05;
        e.set((Math.random() - 0.5) * 0.5, Math.random() * Math.PI, (Math.random() - 0.5) * 0.5);
        q.setFromEuler(e);
        const h = 0.6 + Math.random() * 0.8;
        s.set(0.7 + Math.random() * 0.6, h, 0.7 + Math.random() * 0.6);
        list.push(m.compose(p, q, s).clone());
      }
    }
    if (!list.length) return;
    const inst = new THREE.InstancedMesh(geo, mat, list.length);
    list.forEach((mx, i) => inst.setMatrixAt(i, mx));
    inst.instanceMatrix.needsUpdate = true;
    inst.computeBoundingSphere();
    this.group.add(inst);
  }

  // ---- INSTANCED TREES ----
  private addInstancedTrees(): void {
    // Pine tree canopy instances
    const coneGeo = new THREE.ConeGeometry(1, 2, 7);
    const pineMat = new THREE.MeshStandardMaterial({ color: 0x1e5520, flatShading: true });
    pineMat.userData.evergreen = true;
    pineMat.userData.sway = true;
    const trunkGeo = new THREE.CylinderGeometry(0.08, 0.14, 1.5, 6);
    const trunkMat = new THREE.MeshStandardMaterial({ color: 0x4a3020, roughness: 0.9 });

    // Generate positions first
    const positions: { x: number; z: number; scale: number; rot: number }[] = [];
    for (let i = 0; i < 400 * this.lengthScale * (this.options.trees ?? 1); i++) {
      const z = this.rand(-20, this.zEnd + 10);
      const tx = this.trackCenterX(z);
      const s = Math.random() > 0.5 ? 1 : -1;
      const x = tx + s * this.rand(5, 50);
      if (this.isOnTrack(x, z)) continue;
      const scale = 0.5 + Math.random() * 0.8, rot = Math.random() * Math.PI * 2;
      // (decided after the random numbers above, so every other tree stays where it was)
      if (this.inChaseView(x, z)) continue;
      positions.push({ x, z, scale, rot });
    }

    // Canopy instances (3 layers per tree, but we'll do 1 instance per tree for perf)
    const canopyInst = new THREE.InstancedMesh(coneGeo, pineMat, positions.length);
    const trunkInst = new THREE.InstancedMesh(trunkGeo, trunkMat, positions.length);
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const s = new THREE.Vector3();
    const p = new THREE.Vector3();

    for (let i = 0; i < positions.length; i++) {
      const t = positions[i];
      // Trunk
      const gy = this.gy(t.x, t.z);
      p.set(t.x, gy + t.scale * 0.75, t.z);
      q.setFromEuler(new THREE.Euler(0, t.rot, 0));
      s.set(t.scale, t.scale, t.scale);
      m.compose(p, q, s);
      trunkInst.setMatrixAt(i, m);

      // Canopy
      p.set(t.x, gy + t.scale * 2.2, t.z);
      s.set(t.scale * 0.9, t.scale * 1.3, t.scale * 0.9);
      m.compose(p, q, s);
      canopyInst.setMatrixAt(i, m);
    }
    canopyInst.instanceMatrix.needsUpdate = true;
    trunkInst.instanceMatrix.needsUpdate = true;
    canopyInst.castShadow = true;
    this.group.add(canopyInst);
    this.group.add(trunkInst);

    // Deciduous trees (round canopy)
    const decGeo = new THREE.DodecahedronGeometry(1, 1);
    const decMat = new THREE.MeshStandardMaterial({ color: 0x3a7a2a, flatShading: true });
    decMat.userData.sway = true;
    const decPositions: typeof positions = [];
    for (let i = 0; i < 100 * this.lengthScale * Math.min(1, (this.options.trees ?? 1) * 1.5); i++) {
      const z = this.rand(-10, this.zEnd);
      const tx = this.trackCenterX(z);
      const si = Math.random() > 0.5 ? 1 : -1;
      const x = tx + si * this.rand(6, 45);
      if (this.isOnTrack(x, z)) continue;
      const scale = 0.8 + Math.random() * 0.7, rot = Math.random() * Math.PI * 2;
      if (this.inChaseView(x, z)) continue;
      decPositions.push({ x, z, scale, rot });
    }

    const decInst = new THREE.InstancedMesh(decGeo, decMat, decPositions.length);
    const decTrunkInst = new THREE.InstancedMesh(trunkGeo, trunkMat, decPositions.length);
    for (let i = 0; i < decPositions.length; i++) {
      const t = decPositions[i];
      const gy = this.gy(t.x, t.z);
      p.set(t.x, gy + t.scale * 0.75, t.z);
      q.setFromEuler(new THREE.Euler(0, t.rot, 0));
      s.set(t.scale, t.scale * 1.2, t.scale);
      m.compose(p, q, s);
      decTrunkInst.setMatrixAt(i, m);

      p.set(t.x, gy + t.scale * 2.5, t.z);
      const cs = SEASON_LOOK[this.options.season ?? 'summer'].canopyScale;
      s.set(t.scale * 1.2 * cs, t.scale * 0.9 * cs, t.scale * 1.2 * cs);
      m.compose(p, q, s);
      decInst.setMatrixAt(i, m);
    }
    decInst.instanceMatrix.needsUpdate = true;
    decTrunkInst.instanceMatrix.needsUpdate = true;
    decInst.castShadow = true;
    this.decCanopy = decInst;
    this.group.add(decInst);
    this.group.add(decTrunkInst);
  }

  // ---- INSTANCED BUSHES ----
  private addInstancedBushes(): void {
    const geo = new THREE.DodecahedronGeometry(0.5, 0);
    const mat = new THREE.MeshStandardMaterial({ color: 0x3a6a28, flatShading: true });
    mat.userData.sway = true;
    const positions: THREE.Matrix4[] = [];
    const m = new THREE.Matrix4();

    for (let i = 0; i < 300 * this.lengthScale; i++) {
      const z = this.rand(-10, this.zEnd);
      const tx = this.trackCenterX(z);
      const si = Math.random() > 0.5 ? 1 : -1;
      const x = tx + si * this.rand(4, 25);
      if (this.isOnTrack(x, z)) continue;
      const sc = 0.5 + Math.random() * 0.8;
      m.makeScale(sc, sc * 0.6, sc);
      m.setPosition(x, this.gy(x, z) + sc * 0.15, z);
      positions.push(m.clone());
    }

    const inst = new THREE.InstancedMesh(geo, mat, positions.length);
    positions.forEach((mx, i) => inst.setMatrixAt(i, mx));
    inst.instanceMatrix.needsUpdate = true;
    inst.castShadow = true;
    this.group.add(inst);
  }

  // ---- INSTANCED ROCKS ----
  private addInstancedRocks(): void {
    const geo = new THREE.DodecahedronGeometry(0.5, 0);
    const mat = new THREE.MeshStandardMaterial({ color: 0x5a5a55, roughness: 0.95, flatShading: true });
    const positions: THREE.Matrix4[] = [];
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();

    for (let i = 0; i < 150 * this.lengthScale; i++) {
      const z = this.rand(-10, this.zEnd);
      const tx = this.trackCenterX(z);
      const si = Math.random() > 0.5 ? 1 : -1;
      const x = tx + si * this.rand(4, 30);
      if (this.isOnTrack(x, z)) continue;
      const sc = 0.3 + Math.random() * 0.8;
      q.setFromEuler(new THREE.Euler(Math.random(), Math.random(), Math.random()));
      m.compose(new THREE.Vector3(x, this.gy(x, z) + sc * 0.15, z), q, new THREE.Vector3(sc, sc * 0.5, sc));
      positions.push(m.clone());
    }

    const inst = new THREE.InstancedMesh(geo, mat, positions.length);
    positions.forEach((mx, i) => inst.setMatrixAt(i, mx));
    inst.instanceMatrix.needsUpdate = true;
    this.group.add(inst);
  }

  // ---- INSTANCED GRASS ----
  private addInstancedGrass(): void {
    const geo = new THREE.ConeGeometry(0.06, 0.3, 3);
    const mat = new THREE.MeshStandardMaterial({ color: 0x4a7a35 });
    mat.userData.sway = true;
    const positions: THREE.Matrix4[] = [];
    const m = new THREE.Matrix4();

    for (let i = 0; i < 1000 * this.lengthScale; i++) {
      const z = this.rand(-10, this.zEnd);
      const tx = this.trackCenterX(z);
      const x = tx + (Math.random() - 0.5) * 50;
      if (this.isOnTrack(x, z)) continue;
      const sy = 0.5 + Math.random() * 2;
      m.makeScale(0.5 + Math.random(), sy, 0.5 + Math.random());
      m.setPosition(x, this.gy(x, z) + 0.15, z);
      positions.push(m.clone());
    }

    const inst = new THREE.InstancedMesh(geo, mat, positions.length);
    positions.forEach((mx, i) => inst.setMatrixAt(i, mx));
    inst.instanceMatrix.needsUpdate = true;
    this.group.add(inst);

    // Wildflower clusters
    const flowerColors = [0xdddd44, 0xdd8844, 0xaa44aa, 0x4488dd, 0xdd4444];
    for (const color of flowerColors) {
      const fgeo = new THREE.SphereGeometry(0.05, 4, 3);
      const fmat = new THREE.MeshStandardMaterial({ color, emissive: color, emissiveIntensity: 0.15 });
      const fpos: THREE.Matrix4[] = [];
      for (let i = 0; i < 30; i++) {
        const z = this.rand(0, this.zEnd);
        const tx = this.trackCenterX(z);
        const x = tx + (Math.random() - 0.5) * 40;
        if (this.isOnTrack(x, z)) continue;
        m.makeTranslation(x, this.gy(x, z) + 0.1 + Math.random() * 0.1, z);
        fpos.push(m.clone());
      }
      if (fpos.length > 0) {
        const fi = new THREE.InstancedMesh(fgeo, fmat, fpos.length);
        fpos.forEach((mx, i) => fi.setMatrixAt(i, mx));
        fi.instanceMatrix.needsUpdate = true;
        this.group.add(fi);
      }
    }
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

  // ---- TELEGRAPH POLES ----
  // (Built by addLineside() after the static merge: they are instanced.)
  private addTelegraphPoles(): void {}

  /** Telegraph poles with sagging wires, and fences: see world/Lineside.ts (3 draw calls) */
  private addLineside(): void {
    if (!this.track) return;
    const lineside = new Lineside(this.track, {
      ground: (x, z) => this.gy(x, z),
      skip: (x, z) => this.isInClearZone(x, z) || !!this.options.blocked?.(x, z),
      clearSide: this.options.clearSide?.side,
      random: Math.random,
    });
    this.group.add(lineside.group);
  }

  // ---- TRACKSIDE DETAILS ----
  private addTrackSideDetails(): void {
    const metalMat = new THREE.MeshStandardMaterial({ color: 0x555555, metalness: 0.5 });
    const signMat = new THREE.MeshStandardMaterial({ color: 0xcccc00 });
    const len = this.track ? this.track.totalLength : 350;

    // Mileposts (beyond the adjacent track, so passing trains miss them)
    for (let d = 50; d < len; d += 50) {
      const g = new THREE.Group();
      g.add(new THREE.Mesh(new THREE.BoxGeometry(0.05, 1, 0.05), metalMat)).position.y = 0.5;
      g.add(new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.18, 0.25), signMat)).position.y = 0.9;
      this.placeLineside(g, d, 7.4);
    }

    // Signals (also beyond the adjacent track)
    const redMat = new THREE.MeshStandardMaterial({ color: 0xff0000, emissive: 0xff0000, emissiveIntensity: 0.5 });
    const greenMat = new THREE.MeshStandardMaterial({ color: 0x00ff00, emissive: 0x00ff00, emissiveIntensity: 0.5 });
    for (const d of [8, Math.round(len * 0.45) + 12]) {
      const g = new THREE.Group();
      g.add(new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, 5, 6), metalMat)).position.y = 2.5;
      g.add(new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.7, 0.35), metalMat)).position.y = 5.2;
      // Lamps face back down the track, toward oncoming trains
      g.add(new THREE.Mesh(new THREE.SphereGeometry(0.07, 6, 4), redMat)).position.set(0, 5.4, -0.18);
      g.add(new THREE.Mesh(new THREE.SphereGeometry(0.07, 6, 4), greenMat)).position.set(0, 5.0, -0.18);
      this.placeLineside(g, d, 7.6);
    }
  }


  // ---- MOUNTAINS ----
  /**
   * Layered ridgelines with atmospheric fade, snowcaps and tree lines
   * (see world/Ridgelines.ts). All ranges are one mesh: one draw call.
   */
  private addDistantMountains(): void {
    const scale = this.options.mountains ?? 1;
    if (scale <= 0) return; // flat country: an open horizon
    const t = this.centerLookup;
    const ridges = buildRidgelines({
      centre: (z) => this.trackCenterX(z),
      zStart: t.length ? t[0].z : -10,
      zEnd: this.zEnd,
      rightSign: this.track ? Math.sign(this.track.getTrackPoint(1).right.x) || 1 : 1,
      region: worldGround.region,
      scale,
      clearSide: this.options.clearSide?.side,
      snow: this.options.snow ?? 0,
      seed: this.terrain.seed,
    });
    if (ridges) this.group.add(ridges);
  }

  // ---- STARS ----
  private addStars(): void {
    const count = 400;
    const pos = new Float32Array(count * 3);
    const col = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) {
      const t = Math.random() * Math.PI * 2, p = Math.random() * Math.PI * 0.45, r = 180 + Math.random() * 60;
      pos[i * 3] = r * Math.sin(p) * Math.cos(t);
      pos[i * 3 + 1] = r * Math.cos(p) + 15;
      pos[i * 3 + 2] = r * Math.sin(p) * Math.sin(t);
      const b = 0.4 + Math.random() * 0.6;
      col[i * 3] = b; col[i * 3 + 1] = b; col[i * 3 + 2] = b + Math.random() * 0.1;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
    this.group.add(new THREE.Points(geo, new THREE.PointsMaterial({ size: 1.5, sizeAttenuation: false, vertexColors: true })));
  }
}
