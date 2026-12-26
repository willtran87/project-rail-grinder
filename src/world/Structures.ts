/**
 * Structures - Bridges and tunnels on the line.
 *
 *   TRUSS BRIDGE  a steel through-truss over a river (city, coast)
 *   GIRDER BRIDGE a plate-girder deck bridge over a creek (prairie)
 *   TUNNEL        a double-track bore through a hillside (mountain, coast,
 *                 forest, appalachia)
 *
 * They sit on ordinary sections, so you grind on bridges and in tunnels like
 * anywhere else. Inside a tunnel the daylight drops away (the headlight and
 * the sparks are the light), the sound echoes and rain stops: see
 * `tunnelAmount`, which Game feeds to the lighting, audio and weather.
 *
 * A tunnel is made of four kinds of thing:
 *   - the HILL: one smooth, lumpy mound (a height-field mesh, see
 *     `hillHeight`) drawn with the GROUND's own material, so its grass,
 *     colours, snow and day/night tint match the land around it exactly.
 *     Steep faces show bare earth; a cutting leads up to each portal.
 *   - the PORTALS: a dressed-stone face at each end, with an arch ring of
 *     wedge stones (voussoirs) and a keystone, quoins, pilasters, a coping
 *     on top and wing walls holding back the sides of the cutting.
 *   - the BORE: dark lining walls and roof, with lamps.
 *   - DRESSING: rock outcrops on the steep faces and trees on top.
 *
 * Bridges and portals are built from plain parts and merged into one mesh
 * (bakeStatic), so each costs a single draw call; each tunnel hill is one more.
 */

import * as THREE from 'three';
import type { RailTrack } from '../rail/RailTrack';
import type { Region } from '../types/rail';
import { bakeStatic, createVertexPbrMaterial } from '../core/bakeStatic';
import { valueNoise, worldGround } from './Terrain';
import { AcrossLine } from './acrossLine';

/** The adjacent (freight) track runs this far to the right (PassingTrain) */
const ADJACENT = 5;

export type StructureKind = 'truss' | 'girder' | 'tunnel';

export interface Structure {
  kind: StructureKind;
  /** Track distances it spans */
  from: number;
  to: number;
}

/** Which structures each region gets (in order of preference) */
const REGION_STRUCTURES: Record<Region, StructureKind[]> = {
  prairie: ['girder'],
  mountain: ['tunnel', 'girder'],
  city: ['truss'],
  coast: ['tunnel', 'truss'],
  desert: ['girder'],
  forest: ['truss', 'tunnel'],
  appalachia: ['tunnel', 'girder'],
};

/** A river: its course, half its width, and how far it runs either side of the track (m) */
export interface River { line: AcrossLine; half: number; from: number; to: number }
/** Rivers run this far each way (m): past the last of the ground */
const RIVER_REACH = 1600;

const LENGTHS: Record<StructureKind, number> = { truss: 36, girder: 22, tunnel: 64 };

/**
 * Where the structures go: seeded, inside the scored sections, clear of
 * level crossings and landmarks, and apart from each other. Pure (testable).
 * @param blocked - is this track distance unsuitable (crossing, landmark)?
 */
export function planStructures(region: Region, sectionStart: number, sectionEnd: number, seed: number,
                               blocked: (d: number) => boolean,
                               riverBlocked: (from: number, to: number) => boolean = () => false): Structure[] {
  let s = seed >>> 0 || 1;
  const rand = () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; };
  const out: Structure[] = [];
  for (const kind of REGION_STRUCTURES[region]) {
    const len = LENGTHS[kind];
    // (plenty of tries: a bridge brings a river, which needs a way through the landmarks)
    for (let tries = 0; tries < 60; tries++) {
      // keep the first 40 m and last 30 m free (start of the job, run-out)
      const from = sectionStart + 40 + rand() * Math.max(0, sectionEnd - sectionStart - 70 - len);
      const to = from + len;
      if (to > sectionEnd - 20) continue;
      if (out.some((o) => from < o.to + 40 && to > o.from - 40)) continue;
      let clear = true;
      for (let d = from - 15; d <= to + 15; d += 4) if (blocked(d)) { clear = false; break; }
      if (!clear || (kind !== 'tunnel' && riverBlocked(from, to))) continue;
      out.push({ kind, from, to });
      break;
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Tunnel measurements. "Across" distances are measured from the BORE CENTRE
// (halfway between the two tracks, BORE_C metres right of the grinder's rail
// centre line), so the portal is symmetrical. All heights are above the rails.
// ---------------------------------------------------------------------------

/** Inner faces of the bore walls (m across the track, + = right) */
const BORE_L = -3.6;
const BORE_R = ADJACENT + 3.6;
/** Middle of the bore, and half its clear width */
const BORE_C = (BORE_L + BORE_R) / 2;
const BORE_HALF = (BORE_R - BORE_L) / 2;
/** Lining thickness, and the height of the lining walls (the roof sits on top) */
const WALL = 1.2;
const BORE_H = 7.6;
/** The arch: straight sides up to SPRING (the "springing line"), then a curve to CROWN */
const SPRING = 3.8;
const CROWN = BORE_H - 0.6;
/** Half-width of the open cutting floor in front of each portal */
const CUT_FLOOR = BORE_HALF + WALL + 1.6;
/** Wing walls: how thick, and how far out from the portal they run */
const WING_T = 0.9;
const WING_LEN = 13;
/** Half-width of the stone headwall (it runs out to the backs of the wing walls) */
const HEAD_HALF = CUT_FLOOR + WING_T;
/** Height of the headwall, and the top of its coping stones */
const HEAD_TOP = 10.4;
const COPING_TOP = HEAD_TOP + 0.5;
/** How far the headwall's face stands out in front of the portal line (m) */
const HEAD_DEPTH = 1.0;
/** How far beyond each portal the hill's tail and cutting run (m, a whole number) */
const APRON = 18;
/** How far the hill's rounded ends reach out past each portal (m, before the noise) */
const FRONT_REACH = 15;
/** Steepness of the earth banks behind the wing walls (m up per m across) */
const BANK_SLOPE = 1.3;
/**
 * Within this far of a portal (and anywhere between them) the chase camera
 * treats the hill as a tall wall, so it moves in beside the cars instead of
 * riding over the slope with the hill between it and the grinder.
 */
const CAMERA_WALL_REACH = 6;
const CAMERA_WALL_HEIGHT = 7;

/**
 * How much of its own colour the portal stone gives off as glow (0..1). Enough
 * that a portal in full shade still reads as stone; in sunlight it hardly shows.
 */
const PORTAL_GLOW = 0.1;

/** The shape of one tunnel's hill (seeded per tunnel) */
interface HillShape {
  from: number;
  to: number;
  seed: number;
  /** Height of the ridge above the rails (m, before the noise) */
  top: number;
  /** How far the hill's foot reaches to the left / right of the bore centre (m) */
  halfL: number;
  halfR: number;
}

const smooth = (a: number, b: number, x: number) => {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/**
 * The most the earth beside the cutting can stand at, `o` metres out from
 * the portal (held back by the wing walls): full height at the headwall,
 * down to just under the ground (-0.8) where the walls end.
 */
function wingTop(o: number): number {
  if (o <= HEAD_DEPTH) return HEAD_TOP;
  return Math.max(-0.8, HEAD_TOP - (HEAD_TOP + 0.8) * (o - HEAD_DEPTH) / (WING_LEN - HEAD_DEPTH));
}

/**
 * Height of a tunnel's hill surface above the rails (m), or NaN where there
 * is no hill (the open cutting floor in front of a portal, or past the apron).
 * Pure function of the shape: the mesh, the trees and the camera all use it.
 * @param d - track distance
 * @param a - metres across the track (+ = right)
 */
function hillHeight(s: HillShape, d: number, a: number): number {
  const u = a - BORE_C;
  const e = Math.abs(u);
  const o = Math.max(0, s.from - d, d - s.to);          // metres out in front of a portal
  const into = Math.max(0, Math.min(d - s.from, s.to - d)); // metres in from the nearer portal
  if (o > APRON) return NaN;
  if (o > 0 && e < CUT_FLOOR) return NaN;               // the cutting floor: open ground

  // The mound: a rounded ridge along the line, its foot wandering in and out
  const half = (u < 0 ? s.halfL : s.halfR) + (valueNoise(d / 23, u < 0 ? 0.5 : 5.5, s.seed) - 0.5) * 7;
  // Past a portal the hill rounds off like the end of an egg: measure the
  // distance to the foot "elliptically" (across and outward together)
  const reach = FRONT_REACH + (valueNoise(e / 9, d > s.to ? 7.5 : 2.5, s.seed + 5) - 0.5) * 6;
  const k = Math.min(1, Math.hypot(e / half, o / reach)); // 0 on the ridge, 1 at the foot
  const ridge = s.top + (valueNoise(d / 17, 3.1, s.seed + 1) - 0.5) * 4;
  // a broad, rounded top, then slopes down to the foot (which sinks below the ground)
  let h = ridge * (1 - smooth(0.2, 1, k)) - 1.2;
  // Lumps and hollows, strongest on the slopes (not the very top or the foot)
  h += (valueNoise(d / 7, a / 7, s.seed + 2) - 0.5) * 2.4 * Math.sin(Math.PI * Math.min(1, k * 1.4 + 0.15));
  h += (valueNoise(d / 3, a / 3, s.seed + 3) - 0.5) * 0.7 * (1 - k);

  // The banks (beside the cutting, over the portal) get their own lumps, so
  // they aren't flat planes; none right at the walls, so the walls fit
  const beyond = Math.max(0, e - HEAD_HALF);
  const bumps = (valueNoise(d / 4, a / 4, s.seed + 6) - 0.5) * 2.2 * smooth(0, 3, beyond + into);
  if (o > 0) {
    // Beside the cutting: the earth is held back by the wing walls, then
    // banks up to meet the hill
    h = Math.min(h, wingTop(o) + beyond * BANK_SLOPE + bumps);
  } else {
    // Over the portal: the hill starts at the top of the headwall and climbs away behind it
    h = Math.min(h, COPING_TOP + into * 1.3 + beyond * BANK_SLOPE + bumps);
  }
  return h;
}

/** A tunnel's centre line, sampled every metre (for solidHeightAt / blocks) */
interface TunnelLine {
  shape: HillShape;
  /** Track distance of the first sample */
  d0: number;
  x: Float32Array; y: Float32Array; z: Float32Array; rx: Float32Array; rz: Float32Array;
  /** A circle that holds the whole hill (a quick "nowhere near") */
  cx: number; cz: number; r2: number;
}

export class Structures {
  readonly group = new THREE.Group();
  readonly list: Structure[];
  /** 0..1: how far inside a tunnel the camera is (fades in over the portal) */
  tunnelAmount = 0;

  private mat = createVertexPbrMaterial();
  /** River surfaces (left out of the bake: their own glossy material) */
  private water: THREE.Mesh[] = [];
  /** The rivers under the bridges, from horizon to horizon */
  private rivers: River[] = [];
  /** Tunnel hills: they borrow the ground's material, which we must not dispose */
  private hills: THREE.Mesh[] = [];
  private tunnelLines: TunnelLine[] = [];

  constructor(private track: RailTrack, private region: Region, seed: number, blocked: (d: number) => boolean,
              inTheWay: (river: River) => boolean = () => false,
              /** 0..1: snow lying on the route (the hill over a tunnel, river banks) */
              private readonly snow = 0) {
    const start = track.sectionOffset;
    const end = start + track.sectionCount * 20;
    this.list = planStructures(region, start, end, seed, blocked, (from, to) => !this.findCourse(from, to, inTheWay));
    let n = 0;
    for (const st of this.list) {
      const g = new THREE.Group();
      let shape: HillShape | null = null;
      if (st.kind === 'tunnel') {
        shape = this.hillShape(st, (seed ^ (n++ * 0x9e37)) >>> 0);
        this.buildTunnel(g, st, shape);
      } else {
        this.buildBridge(g, st);
      }
      bakeStatic(g, { vertexMaterial: this.mat });
      this.group.add(g);
      if (shape) {
        // (added after the bake: the hill keeps its own ground-style attributes)
        this.buildHill(shape);
        this.sampleTunnel(shape);
      }
    }
  }

  /**
   * Free the GPU memory. Use this instead of disposeObject3D(group): the hills
   * share the ground's material (and its texture), which must stay alive.
   */
  dispose(): void {
    for (const h of this.hills) {
      h.geometry.dispose();
      h.removeFromParent();
    }
    this.hills = [];
    this.group.traverse((obj) => {
      const mesh = obj as THREE.Mesh;
      if (!mesh.isMesh) return;
      mesh.geometry.dispose();
      const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      for (const m of mats) m.dispose();
    });
  }

  /** A seeded shape for one tunnel's hill */
  private hillShape(st: Structure, seed: number): HillShape {
    let s = seed || 1;
    const rand = () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; };
    // The coast's sea comes in close on the left: the headland drops to the beach sooner
    const narrowLeft = this.region === 'coast';
    return {
      from: st.from, to: st.to, seed: Math.floor(rand() * 9000) + 1,
      top: 15 + rand() * 2.5,
      halfL: narrowLeft ? 17 + rand() * 2 : 21 + rand() * 4,
      halfR: 25 + rand() * 5,
    };
  }

  /** Remember a tunnel's centre line (hill and aprons) for solidHeightAt and blocks */
  private sampleTunnel(s: HillShape): void {
    const d0 = s.from - APRON - 1;
    const n = Math.ceil(s.to + APRON + 1 - d0) + 1;
    const line: TunnelLine = { shape: s, d0, x: new Float32Array(n), y: new Float32Array(n), z: new Float32Array(n),
      rx: new Float32Array(n), rz: new Float32Array(n), cx: 0, cz: 0, r2: 0 };
    for (let i = 0; i < n; i++) {
      const tp = this.track.getTrackPoint(d0 + i);
      line.x[i] = tp.position.x; line.y[i] = tp.position.y; line.z[i] = tp.position.z;
      line.rx[i] = tp.right.x; line.rz[i] = tp.right.z;
    }
    const mid = n >> 1;
    line.cx = line.x[mid]; line.cz = line.z[mid];
    const r = n / 2 + Math.max(s.halfL, s.halfR) + 10;
    line.r2 = r * r;
    this.tunnelLines.push(line);
  }

  /**
   * Where a world spot is relative to a tunnel: track distance `d`, metres
   * across `a` (+ = right) and the rail height `y` there. Null if it's
   * nowhere near this tunnel (or out past either end of its aprons).
   */
  private locate(t: TunnelLine, x: number, z: number): { d: number; a: number; y: number } | null {
    if ((x - t.cx) ** 2 + (z - t.cz) ** 2 > t.r2) return null;
    // The closest sample of the centre line
    let best = Infinity, bi = 0;
    for (let i = 0; i < t.x.length; i++) {
      const d2 = (x - t.x[i]) ** 2 + (z - t.z[i]) ** 2;
      if (d2 < best) { best = d2; bi = i; }
    }
    // Past either end of the line: not ours.
    // (dot product with the line's direction at that end: < 0 = before the start)
    const last = t.x.length - 1;
    if (bi === 0 && (x - t.x[0]) * (t.x[1] - t.x[0]) + (z - t.z[0]) * (t.z[1] - t.z[0]) < 0) return null;
    if (bi === last && (x - t.x[last]) * (t.x[last] - t.x[last - 1]) + (z - t.z[last]) * (t.z[last] - t.z[last - 1]) > 0) return null;
    const a = (x - t.x[bi]) * t.rx[bi] + (z - t.z[bi]) * t.rz[bi];
    return { d: t.d0 + bi, a, y: t.y[bi] };
  }

  /**
   * How high anything solid of a tunnel reaches at a world spot (m), or
   * -Infinity where there's no tunnel (or it's open: the bore, the cutting
   * floor). The chase camera uses it to stay out of the hill: between the
   * portals (and just outside them) the hill counts as a tall wall, so the
   * camera steps in toward the track, into the cutting and the bore, rather
   * than riding over the slope with the hill blocking its view.
   */
  solidHeightAt(x: number, z: number): number {
    let top = -Infinity;
    for (const t of this.tunnelLines) {
      const at = this.locate(t, x, z);
      if (!at) continue;
      const s = t.shape;
      const e = Math.abs(at.a - BORE_C);
      const o = Math.max(0, s.from - at.d, at.d - s.to);
      // The bore and the arch (less a little, so the camera keeps off the walls)
      if (e < BORE_HALF - 0.4 && o < HEAD_DEPTH + 0.5) continue;
      let h: number;
      if (o < HEAD_DEPTH + 0.5 && e <= HEAD_HALF) h = COPING_TOP;              // the headwall
      else if (o > 0 && o < WING_LEN && e >= CUT_FLOOR - 0.3 && e <= HEAD_HALF) h = wingTop(o) + 0.4; // a wing wall
      else h = hillHeight(s, at.d, at.a);
      if (Number.isNaN(h)) continue;                                           // the cutting floor
      const half = at.a < BORE_C ? s.halfL : s.halfR;
      if (o < CAMERA_WALL_REACH && e < half) h = Math.max(h, CAMERA_WALL_HEIGHT);
      top = Math.max(top, at.y + h);
    }
    return top;
  }

  /** Scenery (trees, rocks) must keep off structures and rivers (and the ground stays level there) */
  blocks(x: number, z: number): boolean {
    for (const t of this.tunnelLines) {
      const at = this.locate(t, x, z);
      if (!at) continue;
      const s = t.shape;
      const half = at.a < BORE_C ? s.halfL : s.halfR;
      const o = Math.max(0, s.from - at.d, at.d - s.to);
      // the hill's footprint, a little wider than its foot, tapering off past the portals
      if (Math.abs(at.a - BORE_C) < half + 3 - o * 0.6) return true;
      if (o > 0 && Math.abs(at.a - BORE_C) < HEAD_HALF + 2) return true; // the cutting
    }
    for (const st of this.list) {
      if (st.kind === 'tunnel') continue;
      const mid = this.track.getTrackPoint((st.from + st.to) / 2);
      const dx = x - mid.position.x, dz = z - mid.position.z;
      const r = (st.to - st.from) / 2 + 30;
      if (dx * dx + dz * dz < r * r) return true;
    }
    return this.riverEdge(x, z, 3) < 3;
  }

  /** Is this track distance inside a tunnel (0..1, 1 = well inside)? */
  insideTunnel(d: number): number {
    let best = 0;
    for (const st of this.list) {
      if (st.kind !== 'tunnel') continue;
      const into = Math.min(d - st.from, st.to - d);
      if (into > 0) best = Math.max(best, Math.min(1, into / 10));
    }
    return best;
  }

  /** Is this track distance on a bridge? */
  onBridge(d: number): boolean {
    return this.list.some((st) => st.kind !== 'tunnel' && d > st.from && d < st.to);
  }

  /**
   * @param cameraDist - the camera's distance along the track (nearest point)
   * @param cameraInside - true if the camera is within the tunnel bore laterally
   */
  update(dt: number, cameraDist: number, cameraInside: boolean): void {
    const target = cameraInside ? this.insideTunnel(cameraDist) : 0;
    this.tunnelAmount += (target - this.tunnelAmount) * Math.min(1, dt * 3);
  }

  // ---- building ----

  /** A box placed in track space: `d` along, `x` across (+ = right), `y` up */
  /**
   * @param glow - 0..1: a little of its own colour as glow, so a face that's
   *   in shade (the sun behind it) still reads as rock instead of a black slab
   */
  private box(g: THREE.Group, d: number, x: number, y: number, w: number, h: number, len: number,
              color: number, rough = 0.8, metal = 0, yaw = 0, glow = 0): void {
    const tp = this.track.getTrackPoint(d);
    const m = new THREE.MeshStandardMaterial({ color, roughness: rough, metalness: metal });
    if (glow > 0) m.emissive.set(color).multiplyScalar(glow);
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, len), m);
    mesh.position.copy(tp.position).addScaledVector(tp.right, x);
    mesh.position.y += y;
    mesh.rotation.y = Math.atan2(tp.forward.x, tp.forward.z) + yaw;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    g.add(mesh);
  }

  /** A beam between two points in track space (d, x, y) */
  private beam(g: THREE.Group, a: [number, number, number], b: [number, number, number], thick: number, color: number): void {
    const pa = this.trackSpace(a), pb = this.trackSpace(b);
    const len = pa.distanceTo(pb);
    const m = new THREE.MeshStandardMaterial({ color, roughness: 0.6, metalness: 0.5 });
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(thick, thick, len), m);
    mesh.position.copy(pa).add(pb).multiplyScalar(0.5);
    mesh.lookAt(pb);
    mesh.castShadow = true;
    g.add(mesh);
  }

  private trackSpace([d, x, y]: [number, number, number]): THREE.Vector3 {
    const tp = this.track.getTrackPoint(d);
    return new THREE.Vector3().copy(tp.position).addScaledVector(tp.right, x).setY(tp.position.y + y);
  }

  /** Which way each bridge's river bends (its `phase`), by where the bridge starts */
  private courses = new Map<number, number>();

  /** Find a course for the river under a bridge that misses every landmark (false = there isn't one) */
  private findCourse(from: number, to: number, inTheWay: (river: River) => boolean): boolean {
    const first = (from * 0.137) % 1; // (so that no two rivers look the same)
    for (let k = 0; k < 8; k++) {
      const phase = (first + k / 8) % 1;
      if (inTheWay(this.riverUnder(from, to, phase))) continue;
      this.courses.set(from, phase);
      return true;
    }
    return false;
  }

  /** The river that a bridge between these distances crosses */
  private riverUnder(from: number, to: number, phase: number): River {
    const mid = (from + to) / 2;
    const tp = this.track.getTrackPoint(mid);
    return {
      line: new AcrossLine({
        x: tp.position.x, z: tp.position.z, rightX: tp.right.x, rightZ: tp.right.z,
        straight: 30, wander: 16, phase,
      }),
      half: (to - from - 8) / 2,
      from: this.region === 'coast' ? -80 : -RIVER_REACH, to: RIVER_REACH,
    };
  }

  /**
   * A flat ribbon that follows a river, from `a` to `b` metres along the track
   * from its middle.
   */
  private riverStrip(river: River, a: number, b: number): THREE.BufferGeometry {
    const pos: number[] = [], nor: number[] = [], uv: number[] = [], idx: number[] = [];
    let n = 0;
    for (let out = river.from; ; out += Math.abs(out) < 200 ? 10 : 25) {
      out = Math.min(out, river.to);
      const p = river.line.pointAt(out);
      const p2 = river.line.pointAt(out + 1), p1 = river.line.pointAt(out - 1);
      // At right angles to the way the river runs here, pointing up the line (+z)
      const l = Math.hypot(p2.x - p1.x, p2.z - p1.z) || 1;
      let nx = -(p2.z - p1.z) / l, nz = (p2.x - p1.x) / l;
      if (nz < 0) { nx = -nx; nz = -nz; }
      for (const w of [a, b]) { pos.push(p.x + nx * w, 0, p.z + nz * w); nor.push(0, 1, 0); uv.push(w, out); }
      if (n > 0) {
        const k = n * 2;
        // (wound to face up, whichever way world x runs)
        if (p2.x > p1.x) idx.push(k - 2, k - 1, k, k - 1, k + 1, k); else idx.push(k - 2, k, k - 1, k - 1, k, k + 1);
      }
      n++;
      if (out >= river.to) break;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    geo.setIndex(idx);
    return geo;
  }

  /**
   * Metres from (x, z) to the nearest river's edge (negative = in the water, Infinity = no river)
   * @param within - only looking for rivers this close? Then the ones further off are skipped (faster)
   */
  riverEdge(x: number, z: number, within = Infinity): number {
    let best = Infinity;
    for (const r of this.rivers) {
      if (r.line.farFrom(z, within + r.half)) continue;
      const out = r.line.outAt(x);
      if (out < r.from || out > r.to) continue;
      best = Math.min(best, r.line.distanceTo(x, z) - r.half);
    }
    return best;
  }

  /** A colour with snow on it: `amount` = how white it gets where the route is snowy */
  private frost(hex: number, amount: number): number {
    if (this.snow <= 0.3) return hex;
    return new THREE.Color(hex).lerp(new THREE.Color(0xe4eaf2), amount).getHex();
  }

  private buildBridge(g: THREE.Group, st: Structure): void {
    const truss = st.kind === 'truss';
    const steel = truss ? 0x5a2a22 : 0x3c4148;
    const len = st.to - st.from;
    const mid = (st.from + st.to) / 2;
    // The river: water across the line, with muddy banks
    const tp = this.track.getTrackPoint(mid);
    // It runs on across the country both ways (the ground dips to hold it: see
    // Terrain's `river`). On the coast it reaches the sea just to the left.
    const river = this.riverUnder(st.from, st.to, this.courses.get(st.from) ?? 0);
    const half = river.half;
    this.rivers.push(river);
    const water = new THREE.Mesh(this.riverStrip(river, -half - 1, half + 1),
      new THREE.MeshStandardMaterial({ color: 0x2c4a5a, roughness: 0.15, metalness: 0.2, emissive: 0x0a1a22 }));
    water.position.y = -0.62;
    water.receiveShadow = true;
    this.group.add(water); // (kept apart from the bake: its own glossy material)
    this.water.push(water);
    for (const side of [-1, 1]) {
      const edge = side * (half + 1.2);
      const bank = new THREE.Mesh(this.riverStrip(river, edge - 1.5, edge + 1.5), new THREE.MeshLambertMaterial({ color: this.frost(0x5a4a34, 0.62) }));
      bank.position.y = -0.57;
      this.group.add(bank);
    }
    // Abutments (concrete) at each end, piers in the river
    for (const d of [st.from + 1.5, st.to - 1.5]) this.box(g, d, ADJACENT / 2, -1.2, 13, 1.6, 3, 0x8a8478);
    for (let d = st.from + 9; d < st.to - 6; d += 9) this.box(g, d, ADJACENT / 2, -1.6, 12, 2.2, 1.6, 0x7c776c);
    // Deck girders along both tracks, and walkway railings
    for (const x of [-1.2, 1.2, ADJACENT - 1.2, ADJACENT + 1.2]) this.box(g, mid, x, -0.75, 0.25, 0.9, len, steel, 0.6, 0.5);
    for (const x of [-2.6, ADJACENT + 2.6]) {
      for (let d = st.from + 1; d <= st.to - 1; d += 2) this.box(g, d, x, 0.45, 0.06, 1.1, 0.06, 0xd8c020, 0.7, 0.2);
      this.box(g, mid, x, 1.0, 0.06, 0.06, len - 2, 0xd8c020, 0.7, 0.2);
    }
    if (!truss) return;
    // Through-truss over each track: chords, verticals, diagonals, top bracing
    const H = 7.2;
    for (const x of [-2.9, ADJACENT + 2.9]) {
      this.beam(g, [st.from, x, 0], [st.to, x, 0], 0.35, steel);
      this.beam(g, [st.from + 5, x, H], [st.to - 5, x, H], 0.4, steel);
      this.beam(g, [st.from, x, 0], [st.from + 5, x, H], 0.4, steel);
      this.beam(g, [st.to, x, 0], [st.to - 5, x, H], 0.4, steel);
      for (let d = st.from + 5; d <= st.to - 5 + 0.01; d += 5) {
        this.beam(g, [d, x, 0], [d, x, H], 0.25, steel);
        if (d + 5 <= st.to - 5 + 0.01) this.beam(g, [d, x, 0], [d + 5, x, H], 0.18, steel);
      }
    }
    for (let d = st.from + 5; d <= st.to - 5 + 0.01; d += 5) this.beam(g, [d, -2.9, H], [d, ADJACENT + 2.9, H], 0.2, steel);
    // Name board across each portal, on two posts so it's clear of the bracing
    for (const d of [st.from + 5, st.to - 5]) {
      for (const x of [ADJACENT / 2 - 1.5, ADJACENT / 2 + 1.5]) this.box(g, d, x, H + 0.35, 0.12, 0.7, 0.12, steel);
      this.box(g, d, ADJACENT / 2, H + 0.75, 3.7, 0.8, 0.08, shade(steel, 0.7));
      this.box(g, d, ADJACENT / 2, H + 0.75, 3.4, 0.55, 0.12, 0xf2ecd8); // cream, both faces
      this.box(g, d, ADJACENT / 2, H + 0.75, 2.7, 0.14, 0.14, 0x3a3230); // a line of lettering, too small to read
    }
  }

  // ---- tunnels ----

  private buildTunnel(g: THREE.Group, st: Structure, shape: HillShape): void {
    const P = TUNNEL_LOOKS[this.region] ?? TUNNEL_LOOKS.appalachia;
    const L = BORE_L, R = BORE_R, mid = BORE_C;
    // The bore: walls and roof in 4 m pieces that follow the curve
    for (let d = st.from + 2; d < st.to; d += 4) {
      this.box(g, d, L - WALL / 2, BORE_H / 2 - 0.6, WALL, BORE_H, 4.05, P.lining, 0.95);
      this.box(g, d, R + WALL / 2, BORE_H / 2 - 0.6, WALL, BORE_H, 4.05, P.lining, 0.95);
      this.box(g, d, mid, BORE_H - 0.6 + WALL / 2, R - L + WALL * 2, WALL, 4.05, shade(P.lining, 0.8), 0.95);
    }
    // Lamps every 12 m along the wall (they glow; no real lights)
    for (let d = st.from + 6; d < st.to - 3; d += 12) {
      const tp = this.track.getTrackPoint(d);
      const lamp = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.3, 0.5),
        new THREE.MeshStandardMaterial({ color: 0x222222, emissive: 0xffc070, emissiveIntensity: 2.2 }));
      lamp.position.copy(tp.position).addScaledVector(tp.right, L + 0.1).setY(tp.position.y + 4.2);
      g.add(lamp);
    }
    this.buildPortal(g, st.from, -1, P, shape, shape.seed);
    this.buildPortal(g, st.to, 1, P, shape, shape.seed + 7);
    this.dressHill(g, shape, P);
  }

  /**
   * One portal: a stone face across the end of the bore.
   * Built in "portal space" (a group placed at the portal): x across from the
   * bore centre, y up from the rails, z outward (toward a train arriving).
   * @param outward - -1 at the `from` end (outward = backward), +1 at the `to` end
   */
  private buildPortal(g: THREE.Group, d: number, outward: number, P: TunnelLook, shape: HillShape, seed: number): void {
    const tp = this.track.getTrackPoint(d);
    const out = new THREE.Vector3(tp.forward.x, 0, tp.forward.z).normalize().multiplyScalar(outward);
    const up = new THREE.Vector3(0, 1, 0);
    const across = new THREE.Vector3().crossVectors(up, out); // x = y × z keeps it a proper rotation
    const pg = new THREE.Group();
    pg.matrixAutoUpdate = false;
    pg.matrix.makeBasis(across, up, out)
      .setPosition(tp.position.x + tp.right.x * BORE_C, tp.position.y, tp.position.z + tp.right.z * BORE_C);
    g.add(pg);

    let s = seed >>> 0 || 1;
    const rand = () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; };
    /** Add a part to the portal (plain material: merged by the bake) */
    const part = (geo: THREE.BufferGeometry, color: number, rough = 0.92) => {
      const m = new THREE.MeshStandardMaterial({ color, roughness: rough });
      m.emissive.set(color).multiplyScalar(PORTAL_GLOW);
      const mesh = new THREE.Mesh(geo, m);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      pg.add(mesh);
      return mesh;
    };
    /** A box by its min/max corners in portal space */
    const block = (x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, color: number) => {
      const geo = new THREE.BoxGeometry(x1 - x0, y1 - y0, z1 - z0).translate((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2);
      return part(geo, color);
    };
    /** A stone's colour: the dressed stone, a little lighter or darker */
    const stone = (k = 0.1) => shade(P.dressed, 1 - k + rand() * k * 2);

    // The arch: a circle through both springing points and the crown
    const rise = CROWN - SPRING;
    const r = (BORE_HALF * BORE_HALF + rise * rise) / (2 * rise);
    const cy = CROWN - r;
    const angL = Math.atan2(SPRING - cy, -BORE_HALF); // left springing point
    const angR = Math.atan2(SPRING - cy, BORE_HALF);  // right springing point
    const BASE = -1.0;                                // the face goes a little below the rails

    // 1. The headwall itself (in mortar colour: the stones sit on its face),
    //    an outline with the arch-shaped opening cut out of its bottom edge
    const wallShape = new THREE.Shape();
    wallShape.moveTo(-HEAD_HALF, BASE);
    wallShape.lineTo(-BORE_HALF, BASE);
    wallShape.lineTo(-BORE_HALF, SPRING);
    for (let i = 1; i < 24; i++) {
      const t = angL + (angR - angL) * (i / 24);
      wallShape.lineTo(Math.cos(t) * r, cy + Math.sin(t) * r);
    }
    wallShape.lineTo(BORE_HALF, SPRING);
    wallShape.lineTo(BORE_HALF, BASE);
    wallShape.lineTo(HEAD_HALF, BASE);
    wallShape.lineTo(HEAD_HALF, HEAD_TOP);
    wallShape.lineTo(-HEAD_HALF, HEAD_TOP);
    wallShape.closePath();
    part(new THREE.ExtrudeGeometry(wallShape, { depth: HEAD_DEPTH + 0.6, bevelEnabled: false })
      .translate(0, 0, -0.6), P.mortar);

    // 2. Inside the arch, the curved top of the bore for the first few metres
    //    (fills the corners between the arch and the square bore behind it)
    const barrel = new THREE.Shape();
    barrel.moveTo(-BORE_HALF, SPRING);
    for (let i = 1; i < 24; i++) {
      const t = angL + (angR - angL) * (i / 24);
      barrel.lineTo(Math.cos(t) * r, cy + Math.sin(t) * r);
    }
    barrel.lineTo(BORE_HALF, SPRING);
    barrel.lineTo(BORE_HALF, CROWN + 0.1);
    barrel.lineTo(-BORE_HALF, CROWN + 0.1);
    barrel.closePath();
    part(new THREE.ExtrudeGeometry(barrel, { depth: 4, bevelEnabled: false }).translate(0, 0, -4), shade(P.lining, 0.85));

    // 3. The arch ring: wedge-shaped stones (voussoirs), long and short in
    //    turn, with a bigger keystone at the top that stands out a little
    const N = 17;
    const gap = 0.012; // radians between stones (the mortar joint)
    for (let i = 0; i < N; i++) {
      const a0 = angL + (angR - angL) * (i / N) + (i === 0 ? 0 : gap);
      const a1 = angL + (angR - angL) * ((i + 1) / N) - (i === N - 1 ? 0 : gap);
      const key = i === (N - 1) >> 1;
      const depth = key ? 1.7 : i % 2 === 0 ? 1.25 : 1.0;
      const wedge = new THREE.Shape();
      wedge.moveTo(Math.cos(a0) * r, cy + Math.sin(a0) * r);
      wedge.lineTo(Math.cos(a1) * r, cy + Math.sin(a1) * r);
      wedge.lineTo(Math.cos(a1) * (r + depth), cy + Math.sin(a1) * (r + depth));
      wedge.lineTo(Math.cos(a0) * (r + depth), cy + Math.sin(a0) * (r + depth));
      wedge.closePath();
      const proud = key ? 0.35 : 0.2; // how far it stands out from the face
      part(new THREE.ExtrudeGeometry(wedge, { depth: HEAD_DEPTH + proud + 0.4, bevelEnabled: false })
        .translate(0, 0, -0.4), key ? shade(P.dressed, 1.12) : stone(0.08));
    }

    // 4. Jambs: the straight sides of the opening, big corner stones (quoins)
    //    long and short in turn, capped by a projecting impost at the springing
    for (const side of [-1, 1]) {
      let y = BASE;
      let n = 0;
      while (y < SPRING - 0.5) {
        const h = Math.min(0.75, SPRING - 0.45 - y);
        const wide = n++ % 2 === 0 ? 1.2 : 0.75;
        const x0 = side * BORE_HALF, x1 = side * (BORE_HALF + wide);
        block(Math.min(x0, x1), y + 0.03, -0.4, Math.max(x0, x1), y + h - 0.03, HEAD_DEPTH + 0.15, stone(0.08));
        y += h;
      }
      const x0 = side * (BORE_HALF - 0.15), x1 = side * (BORE_HALF + 1.45);
      block(Math.min(x0, x1), SPRING - 0.45, -0.4, Math.max(x0, x1), SPRING, HEAD_DEPTH + 0.3, shade(P.dressed, 1.06));
    }

    // 5. Pilasters: a flat pier up each side of the face, next to the wing walls
    const PIL0 = CUT_FLOOR - 1.3;
    for (const side of [-1, 1]) {
      const x0 = side * PIL0, x1 = side * CUT_FLOOR;
      block(Math.min(x0, x1), BASE, 0, Math.max(x0, x1), HEAD_TOP - 0.5, HEAD_DEPTH + 0.35, stone(0.05));
      // its plinth at the bottom
      const p0 = side * (PIL0 - 0.15);
      block(Math.min(p0, x1), BASE, 0, Math.max(p0, x1), 0.6, HEAD_DEPTH + 0.5, shade(P.dressed, 0.9));
    }

    // 6. Courses of squared stones (ashlar) on the face, kept clear of the arch ring
    const ringOut = r + 1.3;
    for (let row = 0, y = 0.6; y < HEAD_TOP - 0.9; row++, y += 0.55) {
      let x = -PIL0 + (row % 2) * 0.5;
      while (x < PIL0 - 0.2) {
        const w = Math.min(PIL0 - x, 0.9 + rand() * 0.9);
        const x0 = x + 0.03, x1 = x + w - 0.03, y0 = y + 0.03, y1 = y + 0.52;
        x += w;
        // all four corners must be clear of the opening, the jambs and the ring
        const clear = [[x0, y0], [x1, y0], [x0, y1], [x1, y1]].every(([px, py]) =>
          (py > SPRING ? Math.hypot(px, py - cy) > ringOut : Math.abs(px) > BORE_HALF + 1.25));
        if (!clear || x1 - x0 < 0.3) continue;
        block(x0, y0, HEAD_DEPTH - 0.05, x1, y1, HEAD_DEPTH + 0.06, stone(0.09));
      }
    }

    // 7. A date stone over the keystone, and the cornice and coping along the top
    const ds = cy + r + 2.0;
    block(-1.3, ds, HEAD_DEPTH - 0.05, 1.3, ds + 0.85, HEAD_DEPTH + 0.18, shade(P.dressed, 1.15));
    block(-0.9, ds + 0.3, HEAD_DEPTH + 0.18, 0.9, ds + 0.55, HEAD_DEPTH + 0.2, shade(P.dressed, 0.6)); // the carved year
    block(-HEAD_HALF, HEAD_TOP - 0.5, -0.3, HEAD_HALF, HEAD_TOP - 0.2, HEAD_DEPTH + 0.45, shade(P.dressed, 0.95));
    block(-HEAD_HALF - 0.2, HEAD_TOP - 0.2, -0.6, HEAD_HALF + 0.2, COPING_TOP, HEAD_DEPTH + 0.3, shade(P.dressed, 1.1));

    // 8. Wing walls: sloping-topped stone walls along each side of the
    //    cutting, holding back the earth. The wall's top stays just under
    //    the hill's surface (see hillHeight), so from outside the cutting you
    //    see grass right up to the edge, and from the track a stone face.
    //    They follow the track's curve (curvedWall), like the hill does; a
    //    straight wall drifts out from under the grass on a curve.
    for (const side of [-1, 1]) {
      const a0 = BORE_C + side * CUT_FLOOR, a1 = BORE_C + side * HEAD_HALF; // (in track space now)
      const oAt = (dd: number) => (dd - d) * outward;                       // metres out from the portal
      const behind = (dd: number) => {
        if (oAt(dd) <= HEAD_DEPTH) return HEAD_TOP + 0.35;                // tucked in beside the headwall
        const h = Math.min(hillHeight(shape, dd, a0), hillHeight(shape, dd, a1));
        return Number.isNaN(h) ? BASE : Math.max(BASE + 0.1, h - 0.12);
      };
      // where the wall can stop: once the earth beside the cutting is down at the ground
      let end = WING_LEN;
      for (let o = HEAD_DEPTH + 1; o < WING_LEN; o += 0.5) if (behind(d + outward * o) < -0.45) { end = o; break; }
      const dFar = d + outward * end;
      this.curvedWall(g, Math.min(d, dFar), Math.max(d, dFar), a0, a1, () => BASE, behind, shade(P.dressed, 0.86));
      // A few mortar lines (stone courses) along the face toward the track
      const face = a0 - side * 0.05; // standing 5 cm proud of the face
      for (let y = 0.5; y < HEAD_TOP - 0.5; y += 1.1) {
        let oEnd = HEAD_DEPTH;      // where the sloping top comes down to y
        while (oEnd < end && behind(d + outward * (oEnd + 0.25)) > y + 0.1) oEnd += 0.25;
        if (oEnd - HEAD_DEPTH < 0.8) continue;
        const dA = d + outward * (HEAD_DEPTH + 0.35), dB = d + outward * (oEnd - 0.2);
        this.curvedWall(g, Math.min(dA, dB), Math.max(dA, dB), face, a0, () => y, () => y + 0.07, shade(P.mortar, 0.85));
      }
    }
  }

  /**
   * A solid strip that follows the track's curve: from track distance d0 to
   * d1, between a0 and a1 metres across, from bottom(d) up to top(d) (heights
   * above the rails). Built as one little mesh of quads (merged by the bake).
   */
  private curvedWall(g: THREE.Group, d0: number, d1: number, a0: number, a1: number,
                     bottom: (d: number) => number, top: (d: number) => number, color: number): void {
    const steps = Math.max(1, Math.ceil((d1 - d0) / 0.5));
    // Four corners at each step: [a0 bottom, a0 top, a1 top, a1 bottom]
    const ring: THREE.Vector3[][] = [];
    const fwd: THREE.Vector3[] = [];
    const rgt: THREE.Vector3[] = [];
    for (let i = 0; i <= steps; i++) {
      const dd = d0 + ((d1 - d0) * i) / steps;
      const tp = this.track.getTrackPoint(dd);
      const P = (a: number, h: number) =>
        new THREE.Vector3(tp.position.x + tp.right.x * a, tp.position.y + h, tp.position.z + tp.right.z * a);
      const b = bottom(dd), t = Math.max(b + 0.02, top(dd));
      ring.push([P(a0, b), P(a0, t), P(a1, t), P(a1, b)]);
      fwd.push(new THREE.Vector3(tp.forward.x, 0, tp.forward.z));
      rgt.push(new THREE.Vector3(tp.right.x, 0, tp.right.z));
    }
    const pos: number[] = [];
    const e1 = new THREE.Vector3(), e2 = new THREE.Vector3(), n = new THREE.Vector3();
    /** One four-sided face, wound so that it faces `want` (back faces aren't drawn) */
    const quad = (p0: THREE.Vector3, p1: THREE.Vector3, p2: THREE.Vector3, p3: THREE.Vector3, want: THREE.Vector3) => {
      n.crossVectors(e1.subVectors(p1, p0), e2.subVectors(p2, p0));
      const pts = n.dot(want) >= 0 ? [p0, p1, p2, p0, p2, p3] : [p0, p2, p1, p0, p3, p2];
      for (const p of pts) pos.push(p.x, p.y, p.z);
    };
    const up = new THREE.Vector3(0, 1, 0);
    const s01 = Math.sign(a1 - a0) || 1;
    for (let i = 0; i < steps; i++) {
      const A = ring[i], B = ring[i + 1];
      const toA0 = rgt[i].clone().multiplyScalar(-s01), toA1 = rgt[i].clone().multiplyScalar(s01);
      quad(A[0], B[0], B[1], A[1], toA0); // the a0 face
      quad(A[1], B[1], B[2], A[2], up);   // the top
      quad(A[3], A[2], B[2], B[3], toA1); // the a1 face
    }
    // end caps
    const first = ring[0], last = ring[steps];
    quad(first[0], first[1], first[2], first[3], fwd[0].clone().negate());
    quad(last[0], last[1], last[2], last[3], fwd[steps]);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.computeVertexNormals();
    const m = new THREE.MeshStandardMaterial({ color, roughness: 0.92 });
    m.emissive.set(color).multiplyScalar(PORTAL_GLOW);
    const mesh = new THREE.Mesh(geo, m);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    g.add(mesh);
  }

  /** Rock outcrops on the steep faces, and trees on top */
  private dressHill(g: THREE.Group, s: HillShape, P: TunnelLook): void {
    let seed = s.seed * 7919 + 13;
    const rand = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; };
    const add = (geo: THREE.BufferGeometry, color: number, glow = 0) => {
      const m = new THREE.MeshStandardMaterial({ color, roughness: 0.95 });
      if (glow > 0) m.emissive.set(color).multiplyScalar(glow);
      const mesh = new THREE.Mesh(geo, m);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      g.add(mesh);
    };
    /** World position of a hill spot (track distance, across, height above rails) */
    const at = (d: number, a: number, h: number) => {
      const tp = this.track.getTrackPoint(d);
      return new THREE.Vector3(tp.position.x + tp.right.x * a, tp.position.y + h, tp.position.z + tp.right.z * a);
    };
    const slope = (d: number, a: number) => {
      const hx = hillHeight(s, d, a + 0.7) - hillHeight(s, d, a - 0.7);
      const hz = hillHeight(s, d + 0.7, a) - hillHeight(s, d - 0.7, a);
      return Number.isNaN(hx + hz) ? 9 : Math.hypot(hx, hz) / 1.4;
    };

    // Rocks: mostly on the steep faces (the banks beside the cutting, the
    // slope over each portal), a few scattered over the top
    let rocks = 0;
    for (let tries = 0; tries < 900 && rocks < 34; tries++) {
      const d = s.from - APRON * 0.8 + rand() * (s.to - s.from + APRON * 1.6);
      const a = BORE_C - s.halfL + rand() * (s.halfL + s.halfR);
      const h = hillHeight(s, d, a);
      if (Number.isNaN(h) || h < -0.2) continue;
      const sl = slope(d, a);
      if (sl > 8) continue;                                       // right at the edge of the cutting
      if (rand() > (sl > 0.9 ? 0.9 : 0.06)) continue;
      const o = Math.max(0, s.from - d, d - s.to);
      const e = Math.abs(a - BORE_C);
      const size = 0.6 + rand() * (sl > 0.9 ? 1.4 : 0.8);
      if (o > 0 && e - HEAD_HALF < size + 0.3) continue;          // keep off the wing walls / track
      if (o <= 0 && e < HEAD_HALF + 1 && Math.min(d - s.from, s.to - d) < 2) continue; // not on the coping
      const p = at(d, a, h - size * 0.5); // half buried
      add(rockGeometry(size, rand).rotateY(rand() * Math.PI * 2).translate(p.x, p.y, p.z),
        this.frost(shade(P.rock, 0.7 + rand() * 0.25), 0.35), 0.05);
      rocks++;
    }

    // Trees: firs, and round broadleaf trees where the country has them.
    // None on the left flank out in front of the portals: the chase camera
    // rides along there (16 m to the left of the line).
    const placed: [number, number][] = [];
    for (let tries = 0; tries < 1400 && placed.length < 56; tries++) {
      const d = s.from - APRON * 0.6 + rand() * (s.to - s.from + APRON * 1.2);
      const a = BORE_C - s.halfL + rand() * (s.halfL + s.halfR);
      const h = hillHeight(s, d, a);
      if (Number.isNaN(h) || h < 0.6) continue;
      if (slope(d, a) > 0.85) continue;
      const o = Math.max(0, s.from - d, d - s.to);
      const into = Math.max(0, Math.min(d - s.from, s.to - d));
      if (o > 0 && a < BORE_L - 3 && a > -24) continue;           // the camera's path
      if (o > 0 && Math.abs(a - BORE_C) < HEAD_HALF + 3) continue; // the cutting
      if (into < 1.5 && Math.abs(a - BORE_C) < HEAD_HALF + 1) continue; // the coping
      if (placed.some(([pd, pa]) => (pd - d) ** 2 + (pa - a) ** 2 < 3.2 * 3.2)) continue;
      placed.push([d, a]);
      const p = at(d, a, h - 0.3);
      const tall = 4 + rand() * 4.5;
      const trunk = new THREE.CylinderGeometry(0.14, 0.24, tall * 0.35, 5).translate(p.x, p.y + tall * 0.17, p.z);
      add(trunk, 0x6a4a34);
      if (rand() < P.broadleaf) {
        // a broadleaf tree: two or three lumpy round clumps of leaves
        const clumps = 2 + Math.floor(rand() * 2);
        for (let c = 0; c < clumps; c++) {
          const rr = tall * (0.22 + rand() * 0.1);
          const geo = rockGeometry(rr, rand).translate(
            p.x + (rand() - 0.5) * tall * 0.3, p.y + tall * (0.55 + c * 0.17), p.z + (rand() - 0.5) * tall * 0.3);
          add(geo, this.frost(shade(P.leaf, 0.85 + rand() * 0.3), 0.7));
        }
      } else {
        // a fir: three stacked cones, each narrower than the one below
        const col = shade(P.tree, 0.85 + rand() * 0.3);
        for (let c = 0; c < 3; c++) {
          const rr = tall * (0.3 - c * 0.07);
          const hh = tall * 0.42;
          add(new THREE.ConeGeometry(rr, hh, 7).rotateY(rand()).translate(p.x, p.y + tall * (0.32 + c * 0.22) + hh / 2, p.z),
            this.frost(shade(col, 1 + c * 0.06), 0.5 + c * 0.14));
        }
      }
    }
  }

  /**
   * The hill: one height-field mesh over the bore, the portals and the
   * cutting sides, in the ground's own material (so it blends with the land:
   * same grass texture, route colours, snow and day/night tint).
   * Vertex attributes follow the ground's (see Terrain.buildGeometry):
   *   color  a slight tint, varying with noise
   *   aTerr  x = 0 (no crop fields here), y = bare earth on the steep faces
   */
  private buildHill(s: HillShape): void {
    // Rows along the track: every metre on the aprons, ~1.5 m in between,
    // with rows exactly at each portal
    const ds: number[] = [];
    for (let i = 0; i <= APRON; i++) ds.push(s.from - APRON + i);
    const len = s.to - s.from;
    const steps = Math.max(1, Math.round(len / 1.5));
    for (let i = 1; i <= steps; i++) ds.push(s.from + (len * i) / steps);
    for (let i = 1; i <= APRON; i++) ds.push(s.to + i);
    // Columns across: every 1.25 m, plus exact columns at the wing walls
    const special = [-HEAD_HALF, -CUT_FLOOR, CUT_FLOOR, HEAD_HALF];
    const us: number[] = [];
    for (let u = -(s.halfL + 6); u <= s.halfR + 6; u += 1.25) {
      if (special.every((k) => Math.abs(k - u) > 0.3)) us.push(u);
    }
    us.push(...special);
    us.sort((p, q) => p - q);

    const rows = ds.length, cols = us.length;
    const pos = new Float32Array(rows * cols * 3);
    const uv = new Float32Array(rows * cols * 2);
    const col = new Float32Array(rows * cols * 3);
    const terr = new Float32Array(rows * cols * 2);
    const valid = new Uint8Array(rows * cols);
    let windUp = 1;
    for (let j = 0; j < rows; j++) {
      const d = ds[j];
      const tp = this.track.getTrackPoint(d);
      // (getTrackPoint hands out a shared object: copy what we need)
      const px = tp.position.x, py = tp.position.y, pz = tp.position.z, rx = tp.right.x, rz = tp.right.z;
      if (j === 0) windUp = rz * tp.forward.x - rx * tp.forward.z; // which way round makes faces point up
      for (let i = 0; i < cols; i++) {
        const k = j * cols + i;
        const a = BORE_C + us[i];
        const h = hillHeight(s, d, a);
        valid[k] = Number.isNaN(h) ? 0 : 1;
        const x = px + rx * a, z = pz + rz * a;
        pos[k * 3] = x; pos[k * 3 + 1] = py + (valid[k] ? Math.max(h, -1.6) : -1.6); pos[k * 3 + 2] = z;
        uv[k * 2] = x / 800; uv[k * 2 + 1] = z / 800;
        // Steepness (m up per m across): steep faces are bare earth and rock
        let steep = 0;
        if (valid[k]) {
          const hx = hillHeight(s, d, a + 0.8) - hillHeight(s, d, a - 0.8);
          const hz = hillHeight(s, d + 0.8, a) - hillHeight(s, d - 0.8, a);
          steep = Number.isNaN(hx + hz) ? 2 : Math.hypot(hx, hz) / 1.6;
        }
        const earth = smooth(0.95, 1.6, steep) * (0.75 + 0.25 * valueNoise(x / 5, z / 5, s.seed + 9));
        // Grass a little lighter or darker in soft patches; the steep parts a little greyer
        const n = 0.9 + 0.2 * valueNoise(x / 6, z / 6, s.seed + 4);
        col[k * 3] = n * (1 - 0.12 * earth);
        col[k * 3 + 1] = n * (1 - 0.18 * earth);
        col[k * 3 + 2] = n * (1 - 0.12 * earth);
        terr[k * 2] = 0;
        terr[k * 2 + 1] = earth * 0.95;
      }
    }
    // Two triangles per grid square, skipping squares that touch open ground
    const idx: number[] = [];
    for (let j = 0; j < rows - 1; j++) {
      for (let i = 0; i < cols - 1; i++) {
        const a = j * cols + i, b = a + 1, c = a + cols, d = c + 1;
        if (!valid[a] || !valid[b] || !valid[c] || !valid[d]) continue;
        if (windUp > 0) idx.push(a, b, c, b, d, c);
        else idx.push(a, c, b, b, c, d);
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
    geo.setAttribute('aTerr', new THREE.BufferAttribute(terr, 2));
    geo.setIndex(idx);
    geo.computeVertexNormals();
    // Soften the shading: tip every normal halfway toward straight up, so a
    // slope facing away from the sun stays close to the colour of the flat
    // ground around it (instead of a dark slab), but the hill still has shape
    const nrm = geo.getAttribute('normal') as THREE.BufferAttribute;
    const nv = new THREE.Vector3();
    for (let k = 0; k < rows * cols; k++) {
      nv.set(nrm.getX(k), nrm.getY(k) + 1.2, nrm.getZ(k)).normalize();
      nrm.setXYZ(k, nv.x, nv.y, nv.z);
    }
    geo.computeBoundingSphere();
    // The ground's material (shared, never disposed here); a plain stand-in if there's no ground
    const groundMat = worldGround.mesh?.material as THREE.Material | undefined;
    const mat = groundMat ?? new THREE.MeshLambertMaterial({ color: 0x6f8f4f, vertexColors: true });
    const mesh = new THREE.Mesh(geo, mat);
    // It takes shadows (trees, the train) but casts none: the hill's own
    // shadow turned its shady side into a dark slab that didn't match the land
    mesh.castShadow = false;
    mesh.receiveShadow = true;
    this.group.add(mesh);
    if (groundMat) this.hills.push(mesh);
  }
}

/**
 * A rough rock: a 20-sided ball with its corners pushed in and out at random,
 * squashed a little. Flat-faced (each face has its own normal), so it reads
 * as broken stone. (Also used for the leafy clumps of broadleaf trees.)
 */
function rockGeometry(size: number, rand: () => number): THREE.BufferGeometry {
  const geo = new THREE.IcosahedronGeometry(1, 0); // one vertex per face corner, so faces stay flat
  const p = geo.getAttribute('position') as THREE.BufferAttribute;
  // Corners are shared by several faces (as separate vertices): move each
  // corner the same way every time, by remembering it
  const moved = new Map<string, number>();
  const sx = size * (0.9 + rand() * 0.4), sy = size * (0.55 + rand() * 0.3), sz = size * (0.8 + rand() * 0.4);
  for (let i = 0; i < p.count; i++) {
    const key = `${p.getX(i).toFixed(3)},${p.getY(i).toFixed(3)},${p.getZ(i).toFixed(3)}`;
    let k = moved.get(key);
    if (k === undefined) { k = 0.75 + rand() * 0.5; moved.set(key, k); }
    p.setXYZ(i, p.getX(i) * k * sx, p.getY(i) * k * sy, p.getZ(i) * k * sz);
  }
  geo.computeVertexNormals();
  return geo;
}

/** shade(): a colour made lighter or darker (k > 1 lighter) */
function shade(c: number, k: number): number {
  return new THREE.Color(c).multiplyScalar(k).getHex();
}

/**
 * Tunnel colours per country (the hill itself takes the ground's colours).
 *   rock      outcrops on the hill          lining    inside the bore
 *   dressed   the portal's cut stone        mortar    between the stones
 *   tree      firs                          leaf      broadleaf trees
 *   broadleaf 0..1: how many of the trees are broadleaf
 */
interface TunnelLook { rock: number; lining: number; dressed: number; mortar: number; tree: number; leaf: number; broadleaf: number }

const TUNNEL_LOOKS: Partial<Record<Region, TunnelLook>> & { appalachia: TunnelLook } = {
  // sandstone headland with pines and coastal scrub
  coast:      { rock: 0xb09a78, lining: 0x4a443e, dressed: 0xbcae8e, mortar: 0x8a7e68, tree: 0x5a8a50, leaf: 0x8ca456, broadleaf: 0.55 },
  // grey granite, alpine firs
  mountain:   { rock: 0x8e8a84, lining: 0x403d3a, dressed: 0xb4aea2, mortar: 0x6e6a62, tree: 0x3c7a50, leaf: 0x7aa04c, broadleaf: 0.1 },
  // mossy rock, dark woods
  forest:     { rock: 0x7e7a6e, lining: 0x3a3733, dressed: 0xa8a294, mortar: 0x6a665c, tree: 0x367048, leaf: 0x6c9c48, broadleaf: 0.2 },
  // weathered sandstone (lighter than it looks: these hills sit in blue haze and
  // the portal is often in shade), mixed hardwood and pine
  appalachia: { rock: 0x9c8e7a, lining: 0x403b36, dressed: 0xaa9e88, mortar: 0x7a705e, tree: 0x447a4c, leaf: 0x74a04a, broadleaf: 0.65 },
};
