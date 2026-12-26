/**
 * Landmarks - Things that make each route feel like a real place, plus
 * working level crossings.
 *
 *   prairie  (Kansas)      grain elevator, farm windmill, grazing cattle
 *   mountain (Marias Pass) summit obelisk, fire lookout, log cabin
 *   city     (Chicago)     downtown on its street grid (see cityPlan.ts), lit at
 *                          night; warehouses along a service road, signal
 *                          gantry over the tracks, water tower
 *   coast    (California)  lighthouse with a sweeping beam, palm trees,
 *                          lifeguard tower, a car park on a sea wall
 *
 * Level crossings: a road across the track with flashing lights and gates
 * that drop when the grinder comes near, and a car that waits for them.
 *
 * Performance: everything that never moves is merged into one mesh per
 * material ("baked"), so a whole route of landmarks costs only a few draw
 * calls. Only moving parts (gates, lamps, blades, cows' heads, cars, beams)
 * stay as separate meshes.
 */

import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { isPlain, addMaterialAttributes, createVertexPbrMaterial } from '../core/bakeStatic';
import { MovingParts } from '../core/movingParts';
import { part, type Steps } from '../core/slices';
import { GAME_SECTION_LENGTH, type RailTrack } from '../rail/RailTrack';
import type { Region } from '../types/rail';
import { AcrossLine } from './acrossLine';
import type { RoadNear } from './Terrain';
import { planCity, STREET_HALF, type CityPlan } from './cityPlan';
import { cityBuildings, paveCity, Paint, type Building } from './CityStreets';
import { seededRandom } from '../game/defects';
import type { SignalHead } from './Signals';
import { BAYS, BAY_X, LEAVE_FROM, PARK_FAR, PARK_HALF, PARK_TOP, RAMP_FROM, RAMP_TO, TAKEN, parkHeight, parkPose, parkSpeed } from './carPark';

const GROUND_Y = -0.6;

/**
 * A crossing's road: it runs from `-near` (left side) to `+far` (right side).
 * ROAD_REACH means it carries on over the horizon.
 */
interface CrossingSpec { t: number; near: number; far: number; /** the road ends in a car park on the left (see carPark.ts) */ park?: boolean }
const ROAD_REACH = 620;
/** The road is flat and dead straight this far either side of the track (m) */
const ROAD_STRAIGHT = 60;
const ROAD_HALF = 3.25;

interface Crossing {
  dist: number;               // distance along the track
  active: boolean;
  timer: number;              // seconds since the lights started (or stopped)
  gateAngle: number;          // 0 = down (closed) .. 1 = up (open)
  gates: { pivot: THREE.Object3D; upSign: number }[];
  lamps: THREE.Mesh[][];      // per mast: [left lamp, right lamp]
  car: THREE.Group;
  carX: number;               // car position along the road (crossing-local x)
  carDir: -1 | 1;             // −1 = driving toward −x, +1 = toward +x
  carSpeed: number;
  carWait: number;            // seconds until the next car comes, once this one has gone
  lane: number;               // metres from the road's centre line (it keeps right)
  near: number;
  far: number;
  park: boolean;
  origin: THREE.Vector3;
  right: THREE.Vector3;
  forward: THREE.Vector3;
  /** Where the road goes, out to both horizons */
  line: AcrossLine;
  /** Height of the road above the crossing, every ROAD_STEP metres from -near (see finishRoads) */
  heights: number[];
}
/** Spacing of the road's cross-sections away from the crossing (m) */
const ROAD_STEP = 5;

/**
 * A stretch of track that is (or is about to be) occupied by a train,
 * as distances along the track. Includes the warning time ahead of it.
 */
export interface Occupancy { from: number; to: number }

// Crossing-local x: the main track is at 0, the adjacent track at +5.
// A car must not be anywhere between these while a train is near.
export const STOP_LINE_RIGHT = 12;   // car coming from +x waits here
export const STOP_LINE_LEFT = -8;    // car coming from −x waits here
const CAR_SPEED = 9;          // m/s (~20 mph) over the crossing
const CAR_SPEED_OPEN = 9;     // m/s more than that out on the open road (~40 mph)
const BRAKE = 5;              // m/s² — firm but ordinary braking

/** City: the service road past the warehouses runs beside the line, this far to the left (m) */
const SERVICE_ROAD = 46;
const SERVICE_HALF = 3.4;

/** Circle of ground kept clear of trees */
interface Blocker { x: number; z: number; r: number; /** just a plant: a river may take its place */ plant?: boolean }

/** The parts of a crossing that the car logic needs (a Crossing has all of them) */
export interface CrossingCar {
  carX: number;
  carDir: -1 | 1;
  carSpeed: number;
  carWait: number;
  near: number;
  far: number;
  /** The road ends in the beach car park on the left */
  park?: boolean;
}

/**
 * Move a level-crossing car on by one frame. It drives off along the road
 * until it's out of sight; a while later one comes back the other way (the
 * same car, but nobody can tell). Where the road ends in a car park, it parks
 * there for a while instead (see carPark.ts). It slows for the crossing, and stops at the
 * stop line whenever the crossing is closed. A car already between the stop lines
 * when the lights start keeps going: the lights give several seconds of
 * warning, and it clears the tracks in about two.
 *
 * Pure logic (no Three.js) so it can be unit-tested.
 * @param closed - lights flashing / gates not fully up
 * @param random - source of [0, 1) numbers for the pause length
 */
export function stepCrossingCar(c: CrossingCar, dt: number, closed: boolean, random: () => number = Math.random): void {
  // Gone, over the horizon: the next one comes the other way
  if (c.carWait > 0) {
    c.carWait -= dt;
    if (c.carWait <= 0) {
      c.carDir = c.carDir < 0 ? 1 : -1;
      if (c.park && c.carDir > 0) c.carX = LEAVE_FROM; // back out of the bay
    }
  } else {
    const stopX = c.carDir < 0 ? STOP_LINE_RIGHT : STOP_LINE_LEFT;
    const toStop = (c.carX - stopX) * -c.carDir; // metres until the stop line (negative = past it)
    // Between the two stop lines = on or right next to the tracks. A car
    // already in there keeps going to clear them; any other car must wait.
    const inZone = c.carX > STOP_LINE_LEFT && c.carX < STOP_LINE_RIGHT;
    const mustStop = closed && !inZone;
    // Slow over the rails, faster out on the open road
    let cruise = CAR_SPEED + Math.min(CAR_SPEED_OPEN, Math.max(0, Math.abs(c.carX - 2) - 30) * 0.12);
    if (c.park && c.carX < STOP_LINE_RIGHT) cruise = Math.min(cruise, parkSpeed(c.carX, c.carDir));
    // Speed that still lets it stop exactly at the line (braking at BRAKE m/s²)
    const wanted = mustStop ? Math.min(cruise, Math.sqrt(2 * BRAKE * Math.max(0, toStop))) : cruise;
    c.carSpeed = wanted < c.carSpeed ? wanted : Math.min(wanted, c.carSpeed + 3 * dt);
    const step = c.carSpeed * dt;
    // Never roll over the line while the crossing is closed
    c.carX += c.carDir * (mustStop ? Math.min(step, Math.max(0, toStop)) : step);

    // Reached the end of the road (or the horizon, or its parking bay)
    const parking = c.park && c.carDir < 0;
    const end = parking ? -BAY_X : c.carDir < 0 ? -c.near + 2.5 : c.far - 2.5;
    if ((c.carDir < 0 && c.carX <= end) || (c.carDir > 0 && c.carX >= end)) {
      c.carX = end;
      c.carSpeed = 0;
      c.carWait = parking ? 12 + random() * 15 : 4 + random() * 4;
    }
  }
}

/**
 * The chase camera flies along 13-20 m left of the track and the side view
 * 13 m right of it. Move a spot (metres right of the track, negative = left)
 * that falls in one of those lanes further out, so nothing tall stands in them.
 */
function outOfCameraLane(lateral: number): number {
  if (lateral > -22 && lateral < -11) return lateral - 11;
  if (lateral > 10 && lateral < 16) return lateral + 6;
  return lateral;
}

export class Landmarks {
  readonly group = new THREE.Group();
  private track: RailTrack;
  private crossings: Crossing[] = [];
  /** Signals on the gantry (city) */
  readonly signalHeads: SignalHead[] = [];
  private blockers: Blocker[] = [];
  private spinners: { obj: THREE.Object3D; speed: number; axis: 'y' | 'z' }[] = [];
  private bobbers: { obj: THREE.Object3D; phase: number }[] = [];
  private beams: THREE.Object3D[] = [];
  private beamMat: THREE.MeshBasicMaterial | null = null;
  /** Materials whose brightness changes while playing (never merged into the per-vertex material) */
  private animatedMats = new Set<THREE.Material>();
  private time = 0;

  // Static meshes waiting to be merged, grouped by material
  private batches = new Map<THREE.Material, THREE.BufferGeometry[]>();

  // Shared materials (sharing them is what lets the baked meshes merge)
  private mat = {
    white: new THREE.MeshStandardMaterial({ color: 0xe8e4dc, roughness: 0.8 }),
    concrete: new THREE.MeshStandardMaterial({ color: 0xb8b2a6, roughness: 0.95 }),
    // Grain-elevator concrete: a warmer, weathered tone and dark rain streaks
    weathered: new THREE.MeshStandardMaterial({ color: 0xa89c88, roughness: 1 }),
    stain: new THREE.MeshStandardMaterial({ color: 0x847a6a, roughness: 1 }),
    darkMetal: new THREE.MeshStandardMaterial({ color: 0x3a3c40, metalness: 0.5, roughness: 0.6 }),
    galvanized: new THREE.MeshStandardMaterial({ color: 0x9aa0a6, metalness: 0.6, roughness: 0.45 }),
    wood: new THREE.MeshStandardMaterial({ color: 0x6b4a2e, roughness: 0.9 }),
    darkWood: new THREE.MeshStandardMaterial({ color: 0x4a3220, roughness: 0.95 }),
    roof: new THREE.MeshStandardMaterial({ color: 0x5a3a2a, roughness: 0.85 }),
    red: new THREE.MeshStandardMaterial({ color: 0xb02020, roughness: 0.6 }),
    brick: new THREE.MeshStandardMaterial({ color: 0x8a4a34, roughness: 0.95 }),
    asphalt: new THREE.MeshStandardMaterial({ color: 0x3a3a3c, roughness: 1 }),
    paint: new THREE.MeshStandardMaterial({ color: 0xe8e0a0, roughness: 0.8 }),
    stone: new THREE.MeshStandardMaterial({ color: 0x7a7670, roughness: 1, flatShading: true }),
    cow: new THREE.MeshStandardMaterial({ color: 0x5a3a28, roughness: 0.9 }),
    cowWhite: new THREE.MeshStandardMaterial({ color: 0xe8e0d4, roughness: 0.9 }),
    palmTrunk: new THREE.MeshStandardMaterial({ color: 0xa88a64, roughness: 0.95 }),
    palmLeaf: new THREE.MeshStandardMaterial({ color: 0x6fae4c, roughness: 0.9, side: THREE.DoubleSide, flatShading: true }),
    redRock: new THREE.MeshStandardMaterial({ color: 0xa8583a, roughness: 1, flatShading: true }),
    cactus: new THREE.MeshStandardMaterial({ color: 0x6a9a52, roughness: 0.9 }),
    coal: new THREE.MeshStandardMaterial({ color: 0x1c1c1e, roughness: 0.95, flatShading: true }),
    fir: new THREE.MeshStandardMaterial({ color: 0x3a7650, roughness: 0.9, flatShading: true }),
    log: new THREE.MeshStandardMaterial({ color: 0x8a6440, roughness: 0.95 }),
    // Glowing parts — their brightness follows the time of day (see update)
    lampRed: new THREE.MeshStandardMaterial({ color: 0x400808, emissive: 0xff1a0a, emissiveIntensity: 0 }),
    lampWarm: new THREE.MeshStandardMaterial({ color: 0xfff0c0, emissive: 0xffd080, emissiveIntensity: 0 }),
    windows: null as THREE.MeshStandardMaterial | null, // city only
  };

  constructor(track: RailTrack, region: Region) {
    this.track = track;
    // Roads first, so the landmarks (and random cows / palms) can avoid them
    const roads: Record<Region, CrossingSpec[]> = {
      prairie: [{ t: 0.22, near: ROAD_REACH, far: ROAD_REACH }, { t: 0.9, near: ROAD_REACH, far: ROAD_REACH }],
      mountain: [{ t: 0.18, near: ROAD_REACH, far: ROAD_REACH }],
      city: [{ t: 0.25, near: ROAD_REACH, far: ROAD_REACH }, { t: 0.72, near: ROAD_REACH, far: ROAD_REACH }],
      // The sea is on the left, so this road only runs inland (a beach access road
      // ending at a car park on a sea wall)
      coast: [{ t: 0.4, near: RAMP_FROM, far: ROAD_REACH, park: true }],
      desert: [{ t: 0.3, near: ROAD_REACH, far: ROAD_REACH }],
      forest: [{ t: 0.55, near: ROAD_REACH, far: ROAD_REACH }],
      appalachia: [{ t: 0.28, near: ROAD_REACH, far: ROAD_REACH }, { t: 0.82, near: ROAD_REACH, far: ROAD_REACH }],
    };
    this.layOutRoads(roads[region]);
    switch (region) {
      case 'prairie': this.buildPrairie(); break;
      case 'mountain': this.buildMountain(); break;
      case 'city': this.buildCity(); break;
      case 'coast': this.buildCoast(); break;
      case 'desert': this.buildDesert(); break;
      case 'forest': this.buildForest(); break;
      case 'appalachia': this.buildAppalachia(); break;
    }
    this.buildCrossings();
    if (region === 'city') this.buildStreetLamps();
  }

  /**
   * City: lay out the streets, once the rivers are known and before the ground
   * and the trees are made (they keep clear of it: see blocks()).
   * The same route always gets the same city.
   * @param riverEdge - metres to the nearest river's edge (negative = in the water)
   */
  planCity(riverEdge: (x: number, z: number) => number): void {
    if (!this.mat.windows) return; // not a city
    const len = this.track.totalLength;
    // The line's centre at any z
    const zs: number[] = [], xs: number[] = [], service: number[] = [];
    for (let d = -680; d <= len + 680; d += 5) {
      const tp = this.track.getTrackPoint(d);
      zs.push(tp.position.z); xs.push(tp.position.x);
      service.push(tp.position.x - (tp.right.x >= 0 ? 1 : -1) * SERVICE_ROAD * Math.hypot(1, tp.right.z / tp.right.x));
    }
    const lookUp = (list: number[]) => (z: number): number => {
      let lo = 0, hi = zs.length - 1;
      while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (zs[mid] <= z) lo = mid; else hi = mid; }
      const k = Math.max(0, Math.min(1, (z - zs[lo]) / Math.max(1e-6, zs[hi] - zs[lo])));
      return list[lo] + (list[hi] - list[lo]) * k;
    };
    this.serviceX = lookUp(service);
    this.cityRandom = seededRandom(Math.round(len * 31 + xs[xs.length - 1] * 7));
    this.city = planCity({
      centre: lookUp(xs),
      side: this.track.getTrackPoint(1).right.x >= 0 ? 1 : -1,
      zFrom: this.track.getTrackPoint(-170).position.z,
      zTo: this.track.getTrackPoint(len + 230).position.z,
      roads: this.crossings.map((c) => (x: number) => c.line.pointAt(c.line.outAt(x)).z),
      river: riverEdge,
      random: this.cityRandom,
    });
  }
  private city: CityPlan | null = null;
  private cityRandom: () => number = Math.random;
  /** The service road's x at a given z */
  private serviceX: ((z: number) => number) | null = null;

  /** In the city (a block, or a street around one), or on its service road? */
  private inCity(x: number, z: number): boolean {
    if (this.serviceX && Math.abs(x - this.serviceX(z)) < SERVICE_HALF + 2.5) return true;
    return !!this.city && this.city.blocks.some((b) => x > b.x0 - 10 && x < b.x1 + 10 && z > b.z0 - 10 && z < b.z1 + 10);
  }

  /**
   * Finish off, once the rivers and the ground exist: the city's buildings,
   * the roads away from the crossings, and the merging.
   * @param ground - height of the ground
   * @param riverEdge - metres to the nearest river's edge (negative = in the water)
   */
  *finish(ground: (x: number, z: number) => number, riverEdge: (x: number, z: number) => number): Steps {
    const paint = new Paint();
    if (this.city) yield* this.buildDowntown(this.city, paint, riverEdge, ground);
    for (const g of this.plants) {
      if (riverEdge(g.position.x, g.position.z) > 4) this.bakeGroup(g);
      else g.traverse((o) => (o as THREE.Mesh).geometry?.dispose());
    }
    this.plants = [];
    yield 0.6;
    this.finishRoads(ground, paint);
    yield 0.75;
    this.bake();
    yield 0.9;
    this.bakeMovingParts();
    this.buildLightPools();
    // The moving parts (gates, lamps, blades) share materials with the baked
    // parts, which receive shadows. Make them match: three.js compiles a
    // material once per receive-shadow setting, and objects that disagree
    // make it switch shader variants back and forth on every draw.
    this.group.traverse((o) => { if ((o as THREE.Mesh).isMesh) o.receiveShadow = true; });
  }

  // ------------------------------------------------------------------
  // Placement helpers
  // ------------------------------------------------------------------

  /**
   * A group placed beside the track, turned to line up with it.
   * Inside the group: +x = away from the track on the right, +z = along the track.
   * @param t - 0..1 along the track
   * @param lateral - metres from the track centre (negative = left side)
   */
  private placeAt(t: number, lateral: number): THREE.Group {
    return this.placeAtDist(t * this.track.totalLength, lateral);
  }

  /** Same as placeAt, but by distance along the track (metres) */
  private placeAtDist(d: number, lateral: number): THREE.Group {
    const tp = this.track.getTrackPoint(d);
    const g = new THREE.Group();
    g.position.copy(tp.position).addScaledVector(tp.right, lateral);
    g.position.y = GROUND_Y;
    g.rotation.y = Math.atan2(tp.forward.x, tp.forward.z);
    g.updateMatrixWorld(true);
    return g;
  }

  /** Keep trees away from a landmark */
  private block(g: THREE.Object3D, r: number): void {
    this.blockers.push({ x: g.position.x, z: g.position.z, r });
  }

  /** Keep trees off a rectangle in a group's own directions: `along` and `across` = half its size, `x` = its middle */
  private pad(g: THREE.Object3D, x: number, across: number, along: number): void {
    this.pads.push({ inverse: g.matrixWorld.clone().invert(), x, across, along });
  }
  private pads: { inverse: THREE.Matrix4; x: number; across: number; along: number }[] = [];
  private padSpot = new THREE.Vector3();

  /**
   * A single tall plant (palm, giant fir, cactus). It gives way to a river:
   * the ones that would stand in the water are left out (see finish).
   */
  private plant(g: THREE.Group, r: number): void {
    this.plants.push(g);
    this.blockers.push({ x: g.position.x, z: g.position.z, r, plant: true });
  }
  private plants: THREE.Group[] = [];

  /** Add a box mesh to a group (sizes in metres, position = centre) */
  private box(g: THREE.Object3D, w: number, h: number, d: number, m: THREE.Material,
              x: number, y: number, z: number): THREE.Mesh {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), m);
    mesh.position.set(x, y, z);
    g.add(mesh);
    return mesh;
  }

  /** Add a cylinder (or cone, if rTop = 0) standing upright */
  private cyl(g: THREE.Object3D, rTop: number, rBot: number, h: number, m: THREE.Material,
              x: number, y: number, z: number, seg = 12): THREE.Mesh {
    const mesh = new THREE.Mesh(new THREE.CylinderGeometry(rTop, rBot, h, seg), m);
    mesh.position.set(x, y, z);
    g.add(mesh);
    return mesh;
  }

  /** Queue every mesh in a (positioned) group for merging, then throw the group away */
  private bakeGroup(g: THREE.Object3D): void {
    g.updateMatrixWorld(true);
    g.traverse((obj) => {
      const mesh = obj as THREE.Mesh;
      if (!mesh.isMesh) return;
      const geo = mesh.geometry.clone().applyMatrix4(mesh.matrixWorld);
      mesh.geometry.dispose();
      const m = mesh.material as THREE.Material;
      if (!this.batches.has(m)) this.batches.set(m, []);
      this.batches.get(m)!.push(geo);
    });
  }

  /**
   * Merge all queued static geometry. Plain materials (a colour, no texture,
   * brightness never changes) all go into ONE mesh that stores each part's
   * colour per vertex; the rest get one mesh per material.
   */
  private bake(): void {
    const animated = new Set<THREE.Material>([this.mat.lampWarm, this.mat.lampRed]);
    if (this.mat.windows) animated.add(this.mat.windows);
    const plain: THREE.BufferGeometry[] = [];
    const add = (geo: THREE.BufferGeometry, m: THREE.Material) => {
      const mesh = new THREE.Mesh(geo, m);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      this.group.add(mesh);
    };
    for (const [m, geos] of this.batches) {
      if (isPlain(m, animated)) {
        for (const geo of geos) {
          // same attribute set for every part, so they can all merge
          for (const name of Object.keys(geo.attributes)) {
            if (!['position', 'normal', 'uv'].includes(name)) geo.deleteAttribute(name);
          }
          if (!geo.getAttribute('uv')) {
            geo.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(geo.getAttribute('position').count * 2), 2));
          }
          addMaterialAttributes(geo, m);
          // (some shapes come without a list of which corners make up a triangle: simply all, in order)
          if (!geo.index) geo.setIndex(Array.from({ length: geo.getAttribute('position').count }, (_, i) => i));
          plain.push(geo);
        }
        continue;
      }
      const merged = mergeGeometries(geos, false);
      for (const geo of geos) geo.dispose();
      if (merged) add(merged, m);
    }
    if (plain.length) {
      const merged = mergeGeometries(plain, false);
      for (const geo of plain) geo.dispose();
      if (merged) add(merged, createVertexPbrMaterial());
    }
    this.batches.clear();
  }

  // ------------------------------------------------------------------
  // Kansas prairie
  // ------------------------------------------------------------------

  private buildPrairie(): void {
    const m = this.mat;

    // Grain elevator: two rows of fat, round concrete bins (wider than they are
    // tall, so it reads as a farm co-op, not a skyscraper), a taller boxy
    // headhouse with a gabled roof, a leg/spout down to the track side, and a
    // low tin loading shed. Weathered: the bins alternate two concrete tones
    // and have darker rain-stained bands near the top.
    const elev = this.placeAt(0.38, 26);
    const binR = 2.6, binH = 13.5;
    for (let row = 0; row < 2; row++) {
      for (let i = 0; i < 4; i++) {
        const x = 1.2 + row * (binR * 2 - 0.2), z = -8 + i * (binR * 2 - 0.2);
        const tone = (i + row) % 2 === 0 ? m.weathered : m.concrete;
        this.cyl(elev, binR, binR, binH, tone, x, binH / 2, z, 16);
        this.cyl(elev, binR + 0.02, binR + 0.02, 1.6, m.stain, x, binH - 1.6, z, 16); // streaky band
        this.cyl(elev, 0.6, binR, 1.0, tone, x, binH + 0.5, z, 16);                  // shallow cone roof
      }
    }
    // Gallery along the top of the bins (the conveyor that fills them)
    this.box(elev, 1.6, 1.4, 20, m.galvanized, 3.7, binH + 1.4, -0.3);
    // Headhouse: tall box on the near end, with a pitched roof
    this.box(elev, 6, 9, 6, m.weathered, 3.7, binH + 1 + 2.5, -12);
    this.box(elev, 6.3, 0.35, 6.3, m.darkMetal, 3.7, binH + 7.2, -12);
    const roofA = this.box(elev, 3.4, 0.25, 6.4, m.roof, 2.3, binH + 8.1, -12);
    roofA.rotation.z = 0.5;
    const roofB = this.box(elev, 3.4, 0.25, 6.4, m.roof, 5.1, binH + 8.1, -12);
    roofB.rotation.z = -0.5;
    // Lettering board on the headhouse (a pale painted panel)
    this.box(elev, 0.1, 1.4, 4.2, m.white, 0.65, binH + 4.5, -12);
    // Leg and spout pipe down to the loading track
    this.box(elev, 0.8, binH + 7, 0.8, m.galvanized, 0.2, (binH + 7) / 2, -15.5);
    const spout = this.box(elev, 0.3, 9, 0.3, m.galvanized, -2.3, binH - 2, -15.5);
    spout.rotation.z = -0.55;
    // Loading shed (tin) and a scale house
    this.box(elev, 6, 3.4, 9, m.galvanized, -4.5, 1.7, 4);
    this.box(elev, 6.4, 0.2, 9.4, m.roof, -4.5, 3.5, 4);
    this.box(elev, 3, 2.6, 3, m.white, -4, 1.3, -15);
    this.bakeGroup(elev);
    this.block(elev, 18);

    // Farm windmill: lattice tower, spinning wheel and tail vane
    const mill = this.placeAt(0.62, -25);
    for (const [x, z] of [[-0.9, -0.9], [0.9, -0.9], [-0.9, 0.9], [0.9, 0.9]]) {
      const leg = this.box(mill, 0.12, 10.2, 0.12, m.galvanized, x * 0.55, 5, z * 0.55);
      leg.rotation.set(z * 0.09, 0, -x * 0.09); // legs lean in toward the top
    }
    this.box(mill, 0.6, 0.5, 0.8, m.galvanized, 0, 10.2, 0);
    this.box(mill, 0.08, 0.5, 2.2, m.galvanized, 0, 10.3, -1.4);  // tail boom
    this.box(mill, 0.05, 1.1, 1.0, m.red, 0, 10.4, -2.6);        // tail vane
    this.bakeGroup(mill);
    const wheel = new THREE.Group();
    const wheelBase = this.placeAt(0.62, -25);
    wheel.position.set(0, 10.3, 0.55);
    for (let i = 0; i < 16; i++) {
      const blade = this.box(wheel, 0.32, 1.5, 0.03, m.galvanized, 0, 1.15, 0);
      blade.rotation.y = 0.35;
      const arm = new THREE.Group();
      arm.rotation.z = (i / 16) * Math.PI * 2;
      arm.add(blade);
      wheel.add(arm);
    }
    wheelBase.add(wheel);
    this.group.add(wheelBase);
    this.spinners.push({ obj: wheel, speed: 1.6, axis: 'z' });
    this.block(mill, 4);

    // Cattle grazing behind a fence on the left
    const field = this.placeAt(0.76, -16);
    for (let z = -16; z <= 16; z += 3.2) {
      this.box(field, 0.12, 1.2, 0.12, m.darkWood, 0, 0.6, z); // fence posts
    }
    this.box(field, 0.05, 0.08, 32, m.darkWood, 0, 0.95, 0);   // fence rails
    this.box(field, 0.05, 0.08, 32, m.darkWood, 0, 0.55, 0);
    this.bakeGroup(field);
    for (let i = 0; i < 7; i++) {
      const cow = this.placeClear(() => [0.76 + (Math.random() - 0.5) * 0.06, -19 - Math.random() * 14], 3);
      if (!cow) continue;
      cow.rotation.y += Math.random() * Math.PI * 2;
      this.buildCow(cow, Math.random() < 0.5 ? m.cow : m.cowWhite);
      this.group.add(cow);
    }
    this.block(field, 20);
  }

  /** Desert: a red mesa, saguaro cacti and a railroad water tank */
  private buildDesert(): void {
    const m = this.mat;
    // Mesa: stacked, narrowing slabs of red rock
    const mesa = this.placeAt(0.5, 70);
    this.box(mesa, 60, 14, 34, m.redRock, 0, 7, 0);
    this.box(mesa, 46, 8, 26, m.redRock, 2, 18, -2);
    this.box(mesa, 30, 4, 16, m.redRock, -3, 24, 1);
    this.bakeGroup(mesa);
    this.block(mesa, 40);
    // Butte further along on the other side
    const butte = this.placeAt(0.78, -60);
    this.box(butte, 16, 22, 14, m.redRock, 0, 11, 0);
    this.box(butte, 10, 6, 9, m.redRock, 1, 25, 0);
    this.bakeGroup(butte);
    this.block(butte, 14);
    // Water tank on stilts beside the line
    const tank = this.placeAt(0.22, 12);
    for (const [x, z] of [[-1.6, -1.6], [1.6, -1.6], [-1.6, 1.6], [1.6, 1.6]]) this.box(tank, 0.25, 7, 0.25, m.darkWood, x, 3.5, z);
    this.cyl(tank, 2.6, 2.6, 3.5, m.wood, 0, 8.6, 0, 14);
    this.cyl(tank, 0.2, 2.8, 1.2, m.roof, 0, 11, 0, 14);
    this.box(tank, 0.3, 0.3, 3, m.darkMetal, -2.4, 8, 0); // spout
    this.bakeGroup(tank);
    this.block(tank, 5);
    // Saguaros scattered on both sides
    for (let i = 0; i < 26; i++) {
      const c = this.placeClear(() => [Math.random(), (Math.random() < 0.5 ? -1 : 1) * (9 + Math.random() * 45)], 3);
      if (!c) continue;
      const h = 3 + Math.random() * 3;
      this.cyl(c, 0.32, 0.38, h, m.cactus, 0, h / 2, 0, 8);
      for (const side of [-1, 1]) {
        if (Math.random() < 0.3) continue;
        const ay = h * (0.4 + Math.random() * 0.25);
        this.cyl(c, 0.22, 0.22, 0.9, m.cactus, side * 0.6, ay, 0, 6).rotation.z = Math.PI / 2;
        this.cyl(c, 0.22, 0.24, 1.4 + Math.random(), m.cactus, side * 1.0, ay + 0.8, 0, 6);
      }
      this.plant(c, 2);
    }
  }

  /** Pacific Northwest: a sawmill with log decks and a burner, among tall firs */
  private buildForest(): void {
    const m = this.mat;
    const mill = this.placeAt(0.35, 26);
    this.box(mill, 14, 7, 30, m.galvanized, 0, 3.5, 0);
    this.box(mill, 14.4, 0.5, 30.4, m.roof, 0, 7.2, 0);
    // tepee burner
    this.cyl(mill, 1.2, 5, 12, m.darkMetal, 14, 6, 10, 14);
    // log decks
    for (let r = 0; r < 3; r++) for (let i = 0; i < 6 - r; i++) {
      const log = this.cyl(mill, 0.45, 0.45, 9, m.log, -12, 0.45 + r * 0.8, -8 + i * 0.95 + r * 0.45, 8);
      log.rotation.x = Math.PI / 2;
    }
    this.bakeGroup(mill);
    this.block(mill, 26);
    // Very tall firs in clumps
    for (let i = 0; i < 40; i++) {
      const t = this.placeClear(() => [Math.random(), (Math.random() < 0.5 ? -1 : 1) * (10 + Math.random() * 40)], 3);
      if (!t) continue;
      const h = 12 + Math.random() * 10;
      this.cyl(t, 0.3, 0.45, h * 0.3, m.darkWood, 0, h * 0.15, 0, 6);
      // Four skirts of branches, each narrower than the one below
      for (let k = 0; k < 4; k++) {
        const skirt = this.cyl(t, 0, 2.7 - k * 0.55, h * 0.34, m.fir, 0, h * (0.32 + k * 0.18), 0, 8);
        skirt.rotation.y = k * 0.5;
      }
      this.plant(t, 3);
    }
  }

  /** Appalachia: a coal tipple loading hoppers, a white church steeple, coal piles */
  private buildAppalachia(): void {
    const m = this.mat;
    const tipple = this.placeAt(0.45, 18);
    for (const [x, z] of [[-4, -6], [4, -6], [-4, 6], [4, 6]]) this.box(tipple, 0.6, 16, 0.6, m.darkMetal, x, 8, z);
    this.box(tipple, 10, 6, 14, m.galvanized, 0, 18, 0);       // the head house
    this.box(tipple, 10.4, 0.4, 14.4, m.roof, 0, 21.2, 0);
    // The conveyor climbs from the coal piles, on the far side from the track
    this.box(tipple, 21, 1.6, 2.2, m.darkMetal, 13, 10, -4).rotation.z = -0.6;
    this.box(tipple, 4, 3, 4, m.darkMetal, 0, 13.5, 0);          // chute
    // coal piles
    this.cyl(tipple, 0, 9, 7, m.coal, 23, 3.5, -5, 9);
    this.cyl(tipple, 0, 6, 5, m.coal, 21, 2.5, 10, 9);
    this.bakeGroup(tipple);
    this.block(tipple, 26);
    // Loaded hopper cars waiting on the spur that runs under the tipple
    const spur = this.placeAt(0.6, 18);
    for (let i = 0; i < 6; i++) {
      this.box(spur, 3, 2.6, 13, m.galvanized, 0, 1.9, -36 + i * 14);
      this.box(spur, 3.1, 0.3, 13.2, m.darkMetal, 0, 3.2, -36 + i * 14);
      this.box(spur, 2.6, 0.5, 12.4, m.coal, 0, 3.5, -36 + i * 14); // heaped with coal
      this.box(spur, 2.6, 0.5, 12, m.darkMetal, 0, 0.45, -36 + i * 14);
    }
    this.bakeGroup(spur);
    this.block(spur, 46);
    // Little white church with a steeple on a rise
    const church = this.placeAt(0.2, -36);
    this.box(church, 7, 5, 11, m.white, 0, 2.5, 0);
    const roofL = this.box(church, 4.6, 0.4, 11.4, m.roof, -1.9, 6.1, 0); roofL.rotation.z = 0.7;
    const roofR = this.box(church, 4.6, 0.4, 11.4, m.roof, 1.9, 6.1, 0); roofR.rotation.z = -0.7;
    this.box(church, 2.4, 7, 2.4, m.white, 0, 6, 6);
    this.cyl(church, 0, 1.6, 4, m.roof, 0, 11.5, 6, 4);
    this.bakeGroup(church);
    this.block(church, 9);
  }

  /** A simple cow: body, legs, and a head that slowly bobs while grazing */
  private buildCow(g: THREE.Group, coat: THREE.Material): void {
    this.box(g, 0.75, 0.7, 1.6, coat, 0, 1.05, 0);
    for (const [x, z] of [[-0.25, -0.6], [0.25, -0.6], [-0.25, 0.6], [0.25, 0.6]]) {
      this.box(g, 0.16, 0.75, 0.16, coat, x, 0.37, z);
    }
    const neck = new THREE.Group();
    neck.position.set(0, 1.2, 0.8);
    this.box(neck, 0.4, 0.4, 0.55, coat, 0, -0.1, 0.3);
    this.box(neck, 0.48, 0.08, 0.08, this.mat.white, 0, 0.12, 0.15); // horns
    g.add(neck);
    this.bobbers.push({ obj: neck, phase: Math.random() * 10 });
  }

  // ------------------------------------------------------------------
  // Marias Pass (mountains)
  // ------------------------------------------------------------------

  private buildMountain(): void {
    const m = this.mat;

    // Summit marker: a stone obelisk on a stepped base, with a sign
    const summit = this.placeAt(0.5, -9);
    this.box(summit, 3, 0.6, 3, m.stone, 0, 0.3, 0);
    this.box(summit, 2.2, 0.6, 2.2, m.stone, 0, 0.9, 0);
    const shaft = this.cyl(summit, 0.45, 0.85, 11, m.concrete, 0, 6.7, 0, 4);
    shaft.rotation.y = Math.PI / 4;
    this.cyl(summit, 0, 0.45, 1, m.concrete, 0, 12.7, 0, 4).rotation.y = Math.PI / 4;
    this.box(summit, 0.12, 2, 0.12, m.darkWood, 2.6, 1, -2.4);       // sign posts
    this.box(summit, 0.12, 2, 0.12, m.darkWood, 2.6, 1, -0.6);
    this.box(summit, 0.1, 0.8, 2.4, m.darkWood, 2.6, 2.1, -1.5);     // sign board
    this.box(summit, 0.02, 0.5, 2.0, m.paint, 2.66, 2.1, -1.5);      // lettering panel
    this.bakeGroup(summit);
    this.block(summit, 5);

    // Fire lookout: a small cabin up on a timber tower
    const tower = this.placeAt(0.3, 32);
    for (const x of [-1.6, 1.6]) for (const z of [-1.6, 1.6]) {
      const leg = this.box(tower, 0.25, 12.5, 0.25, m.wood, x * 0.8, 6, z * 0.8);
      leg.rotation.set(-z * 0.035, 0, x * 0.035);
    }
    for (const y of [3, 6.5, 10]) this.box(tower, 3, 0.15, 3, m.wood, 0, y, 0);
    this.box(tower, 3.4, 2.2, 3.4, m.wood, 0, 13.2, 0);
    this.box(tower, 3.5, 0.9, 3.5, m.lampWarm, 0, 13.5, 0);           // windows glow at night
    this.cyl(tower, 0, 2.8, 1.4, m.roof, 0, 15, 0, 4).rotation.y = Math.PI / 4;
    this.bakeGroup(tower);
    this.block(tower, 4);

    // Log cabin with a stone chimney
    const cabin = this.placeAt(0.74, -26);
    this.box(cabin, 6, 2.8, 4.5, m.darkWood, 0, 1.4, 0);
    const roofL = this.box(cabin, 6.6, 0.25, 3, m.roof, 0, 3.4, -1.15);
    roofL.rotation.x = 0.6;
    const roofR = this.box(cabin, 6.6, 0.25, 3, m.roof, 0, 3.4, 1.15);
    roofR.rotation.x = -0.6;
    this.box(cabin, 0.9, 5, 0.9, m.stone, 2.6, 2.5, 0);
    this.box(cabin, 0.8, 0.7, 0.05, m.lampWarm, -1, 1.5, 2.26);       // lit window
    this.box(cabin, 0.8, 0.7, 0.05, m.lampWarm, 1, 1.5, 2.26);
    this.box(cabin, 0.9, 1.8, 0.05, m.wood, -2.3, 0.9, 2.26);          // door
    this.bakeGroup(cabin);
    this.block(cabin, 6);
  }

  // ------------------------------------------------------------------
  // Chicago (city)
  // ------------------------------------------------------------------

  /**
   * Office tower walls as two matching pictures: what you see by day (pale
   * walls, blue glass reflecting the sky) and which windows glow at night.
   */
  private makeTowerTextures(): { wall: THREE.CanvasTexture; glow: THREE.CanvasTexture } {
    const make = () => {
      const c = document.createElement('canvas');
      c.width = 64; c.height = 128;
      return { c, g: c.getContext('2d')! };
    };
    const day = make(), night = make();
    day.g.fillStyle = '#e4e0d8';
    day.g.fillRect(0, 0, 64, 128);
    night.g.fillStyle = '#000000';
    night.g.fillRect(0, 0, 64, 128);
    for (let y = 2; y < 122; y += 6) {
      // a shadow line under each floor
      day.g.fillStyle = 'rgba(70,72,90,0.25)';
      day.g.fillRect(0, y + 3, 64, 1);
      for (let x = 2; x < 64; x += 6) {
        // glass: mostly blue sky, some panes darker, a few catching the sun
        const r = Math.random();
        day.g.fillStyle = r < 0.12 ? '#cfe2ee' : r < 0.5 ? '#6f8ea8' : '#58748f';
        day.g.fillRect(x, y, 4, 3);
        if (Math.random() < 0.35) {
          night.g.fillStyle = Math.random() < 0.7 ? '#ffd890' : '#cfe4ff';
          night.g.fillRect(x, y, 4, 3);
        }
      }
    }
    // Street level: a darker base with shop windows
    day.g.fillStyle = '#8c8a92';
    day.g.fillRect(0, 122, 64, 6);
    const finish = (c: HTMLCanvasElement) => {
      const tex = new THREE.CanvasTexture(c);
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.magFilter = THREE.NearestFilter;
      tex.wrapS = tex.wrapT = THREE.RepeatWrapping; // (big walls show more than one picture's worth)
      return tex;
    };
    return { wall: finish(day.c), glow: finish(night.c) };
  }

  /** Brick warehouse wall: courses, pillars, a pale base and cornice */
  private makeBrickTexture(): THREE.CanvasTexture {
    const c = document.createElement('canvas');
    c.width = 128; c.height = 64;
    const g = c.getContext('2d')!;
    g.fillStyle = '#b4664a';
    g.fillRect(0, 0, 128, 64);
    for (let y = 0; y < 64; y += 2) {
      for (let x = (y % 4) - 2; x < 128; x += 5) {
        const k = Math.random();
        g.fillStyle = k < 0.3 ? 'rgba(80,30,24,0.22)' : k < 0.5 ? 'rgba(255,190,150,0.16)' : 'rgba(0,0,0,0)';
        g.fillRect(x, y, 4, 1);
      }
    }
    for (let x = 0; x < 128; x += 16) { // brick pillars between the bays
      g.fillStyle = 'rgba(255,205,170,0.2)'; g.fillRect(x, 6, 3, 52);
      g.fillStyle = 'rgba(50,18,24,0.3)'; g.fillRect(x + 3, 6, 1, 52);
    }
    g.fillStyle = '#d8c8b0'; g.fillRect(0, 3, 128, 3);    // cornice
    g.fillStyle = 'rgba(50,18,24,0.35)'; g.fillRect(0, 6, 128, 1);
    g.fillStyle = '#a89c8c'; g.fillRect(0, 58, 128, 6);   // concrete base
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.magFilter = THREE.NearestFilter;
    return tex;
  }

  /** Give a mesh one paint colour through its vertices (for materials shared by many) */
  private tint(mesh: THREE.Mesh, hex: number): void {
    const n = mesh.geometry.getAttribute('position').count;
    const c = new THREE.Color(hex);
    const col = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) { col[i * 3] = c.r; col[i * 3 + 1] = c.g; col[i * 3 + 2] = c.b; }
    mesh.geometry.setAttribute('color', new THREE.BufferAttribute(col, 3));
  }

  private buildCity(): void {
    const m = this.mat;
    const tower = this.makeTowerTextures();
    m.windows = new THREE.MeshStandardMaterial({
      map: tower.wall, emissive: 0xffffff, emissiveMap: tower.glow, vertexColors: true,
      emissiveIntensity: 0, roughness: 0.75, metalness: 0,
    });
    m.brick.map = this.makeBrickTexture();
    m.brick.color.set(0xffffff);
    // Brick warehouses on the left, far enough out that the chase camera
    // (16-20 m from the track) passes in front of them, not through them
    for (const t of [0.12, 0.45, 0.86]) {
      const g = this.placeAt(t, -30);
      this.box(g, 12, 8, 26, m.brick, 0, 4, 0);
      this.box(g, 12.4, 0.5, 26.4, m.darkMetal, 0, 8.2, 0);
      for (let z = -11; z <= 11; z += 3.6) {
        for (const y of [2.5, 5.5]) this.tint(this.box(g, 0.05, 1.4, 1.8, m.windows, 6.02, y, z), 0xffffff);
      }
      // End walls: windows too, a loading door and a painted sign
      for (const e of [-1, 1]) {
        for (const x of [-4, 0, 4]) this.tint(this.box(g, 1.8, 1.4, 0.05, m.windows, x, 5.4, e * 13.02), 0xffffff);
        this.box(g, 3.4, 3.0, 0.06, m.darkMetal, 0, 1.5, e * 13.02);
        this.box(g, 3.8, 0.25, 0.5, m.galvanized, 0, 3.15, e * 13.1);
      }
      this.box(g, 1.6, 1.4, 1.6, m.galvanized, 2, 9.1, -6); // roof vents
      this.box(g, 1.6, 1.4, 1.6, m.galvanized, 2, 9.1, 5);
      this.box(g, 0.05, 3.2, 4, m.darkMetal, 6.02, 1.6, 0); // loading door
      // A paved yard around it, reaching the service road behind, and trucks loading
      this.box(g, 21.5, 0.4, 32, m.concrete, -3.2, -0.1, 0);
      this.pad(g, -3.2, 12.5, 18);
      this.block(g, 18); // (and no river may run through it)
      for (const z of [-9, 4]) {
        if (Math.random() < 0.3) continue;
        this.box(g, 2.4, 2.5, 7, m.white, -9.5, 2.1, z);
        this.box(g, 2.2, 1.9, 1.9, Math.random() < 0.5 ? m.red : m.galvanized, -9.5, 1.5, z + 4.7);
        this.box(g, 2.0, 0.7, 8.6, m.darkMetal, -9.5, 0.45, z + 0.8);
      }
      this.bakeGroup(g);
    }

    // Water tower on legs
    const wt = this.placeAt(0.32, -34);
    for (const x of [-2, 2]) for (const z of [-2, 2]) this.box(wt, 0.3, 12, 0.3, m.darkMetal, x, 6, z);
    this.cyl(wt, 3.2, 3.2, 4.5, m.galvanized, 0, 14, 0, 16);
    this.cyl(wt, 0.3, 3.4, 1.8, m.galvanized, 0, 17.1, 0, 16);
    this.bakeGroup(wt);
    this.block(wt, 8);

    // Signal gantry spanning both tracks (main + adjacent on the right)
    const gan = this.placeAt(0.56, 0);
    // High enough that the signal heads clear the grinder and freight (≥ 6 m)
    this.box(gan, 0.4, 8.5, 0.4, m.galvanized, -4.2, 4.25, 0);
    this.box(gan, 0.4, 8.5, 0.4, m.galvanized, 9.2, 4.25, 0);
    this.box(gan, 13.8, 0.5, 0.5, m.galvanized, 2.5, 8.5, 0);
    this.box(gan, 13.8, 0.15, 0.8, m.galvanized, 2.5, 8.8, 0); // walkway
    // One signal over each track. (The lamps are drawn by Signals: they change)
    gan.updateMatrixWorld(true);
    for (const [x, track] of [[0, 'main'], [5, 'next']] as const) {
      this.box(gan, 0.6, 1.6, 0.5, m.darkMetal, x, 7.4, -0.1);
      this.signalHeads.push({
        dist: 0.56 * this.track.totalLength, track,
        green: new THREE.Vector3(x, 7.8, -0.42).applyMatrix4(gan.matrixWorld),
        red: new THREE.Vector3(x, 7.2, -0.42).applyMatrix4(gan.matrixWorld),
      });
    }
    this.bakeGroup(gan);
  }

  /** Pave the streets and put up everything that stands on the blocks */
  private *buildDowntown(plan: CityPlan, paint: Paint, riverEdge: (x: number, z: number) => number, ground: (x: number, z: number) => number): Steps {
    yield* part(paveCity(paint, plan, GROUND_Y, riverEdge, this.cityRandom), 0, 0.25);
    this.layServiceRoad(paint, riverEdge, ground);
    for (const b of cityBuildings(plan, this.cityRandom)) {
      this.buildTower(b);
      yield 0.4;
    }
    // A lamp on a corner of each junction in the streets nearest the railway
    for (const c of plan.corners) {
      if (c.arms < 2 || c.col > 2) continue;
      if (riverEdge(c.x + STREET_HALF + 0.7, c.z + STREET_HALF + 0.7) < 3) continue; // (not on a bridge)
      const g = new THREE.Group();
      g.position.set(c.x, GROUND_Y + 0.2, c.z);
      this.lamp(g, STREET_HALF + 0.7, STREET_HALF + 0.7, -1, 0.28);
      this.bakeGroup(g);
    }
  }

  /** One building: walls with rows of windows, a roof edge, and something on the roof */
  private buildTower(o: Building): void {
    const m = this.mat;
    const { w, h, d } = o;
    // Limestone, sandstone, red brick, green glass, steel blue, white
    const facade = [0xf4ecdc, 0xe8d0ac, 0xd89a7c, 0xa8c8c0, 0xb4c4dc, 0xffffff][o.facade % 6];
    const g = new THREE.Group();
    g.position.set(o.x, GROUND_Y, o.z);
    /** Walls, with the window picture kept at one scale (so a shop's windows are as big as a tower's) */
    const walls = (ww: number, hh: number, dd: number, y: number, fromStreet: boolean) => {
      const box = this.box(g, ww, hh, dd, m.windows!, 0, y, 0);
      this.tint(box, facade);
      const uv = box.geometry.getAttribute('uv');
      const shift = (6 / 64) * Math.floor(((o.x * 7.3 + o.z * 3.1) % 9 + 9) % 9);
      for (let i = 0; i < uv.count; i++) {
        const across = i < 8 ? dd : ww; // (the first two sides face along x)
        uv.setXY(i, shift + (uv.getX(i) * across) / 21, (fromStreet ? 0 : 0.06) + (uv.getY(i) * hh) / 66);
      }
    };
    walls(w, h, d, h / 2, true);
    // Taller ones step in toward the top, like the old Chicago towers
    const steps = h > 42;
    if (steps) {
      walls(w * 0.7, h * 0.28, d * 0.7, h * 1.14, false);
      this.box(g, w * 0.74, 0.8, d * 0.74, m.darkMetal, 0, h * 1.28, 0);
    }
    this.box(g, w + 0.4, 0.9, d + 0.4, m.darkMetal, 0, h + 0.2, 0); // roof edge
    if (o.antenna) this.box(g, 0.3, 8, 0.3, m.darkMetal, 0, h * (steps ? 1.28 : 1) + 4, 0);
    else if (!steps) this.box(g, w * 0.3, 1.8, d * 0.25, m.galvanized, w * 0.18, h + 1.4, -d * 0.15); // lift housing
    this.bakeGroup(g);
  }

  /** The road past the warehouses: beside the line all the way, with a bridge over the river */
  private layServiceRoad(paint: Paint, riverEdge: (x: number, z: number) => number, ground: (x: number, z: number) => number): void {
    const grey = new THREE.Color(0x4c4c50), yellow = new THREE.Color(0xe8e0a0), wall = new THREE.Color(0x968f84);
    interface Slice { x: number; z: number; rx: number; rz: number; y: number; wet: boolean }
    let last: Slice | null = null;
    for (let d = -660; d <= this.track.totalLength + 660; d += 4) {
      const tp = this.track.getTrackPoint(d);
      const l = Math.hypot(tp.right.x, tp.right.z), rx = tp.right.x / l, rz = tp.right.z / l;
      const x = tp.position.x - rx * SERVICE_ROAD, z = tp.position.z - rz * SERVICE_ROAD;
      const water = riverEdge(x, z);
      // Never under the ground on either side, and level over the river
      let y = Math.max(...[-SERVICE_HALF, 0, SERVICE_HALF].map((w) => ground(x + rx * w, z + rz * w)));
      if (water < 14) y = Math.max(y, GROUND_Y);
      const now: Slice = { x, z, rx, rz, y: y + 0.05, wet: water < 4 };
      if (last) {
        const a = last;
        const at = (s: Slice, w: number, up: number): number[] => [s.x + s.rx * w, s.y + up, s.z + s.rz * w];
        paint.quad(at(a, -SERVICE_HALF, 0), at(now, -SERVICE_HALF, 0), at(now, SERVICE_HALF, 0), at(a, SERVICE_HALF, 0), grey);
        if (Math.round(d / 4) % 2 && !this.onRoad(x, z, 2)) {
          paint.quad(at(a, -0.08, 0.03), at(now, -0.08, 0.03), at(now, 0.08, 0.03), at(a, 0.08, 0.03), yellow);
        }
        if (now.wet || a.wet) {
          for (const s of [-1, 1]) {
            const near = s * SERVICE_HALF, out = s * (SERVICE_HALF + 0.5);
            paint.quad(at(a, near, 0), at(now, near, 0), at(now, near, 0.9), at(a, near, 0.9), wall);
            paint.quad(at(a, near, 0.9), at(now, near, 0.9), at(now, out, 0.9), at(a, out, 0.9), wall);
            paint.quad(at(a, out, -0.8), at(now, out, -0.8), at(now, out, 0.9), at(a, out, 0.9), wall);
          }
        }
      }
      last = now;
    }
  }

  // ------------------------------------------------------------------
  // California coast
  // ------------------------------------------------------------------

  private buildCoast(): void {
    const m = this.mat;

    // Lighthouse on a rock in the surf (the sea is on the left)
    const lh = this.placeAt(0.62, -32);
    for (let i = 0; i < 6; i++) {
      const rock = new THREE.Mesh(new THREE.DodecahedronGeometry(2.5 + Math.random() * 2, 0), m.stone);
      rock.position.set((Math.random() - 0.5) * 6, 0.2, (Math.random() - 0.5) * 6);
      rock.rotation.set(Math.random() * 3, Math.random() * 3, 0);
      lh.add(rock);
    }
    this.cyl(lh, 1.5, 2.2, 14, m.white, 0, 9, 0, 16);
    this.cyl(lh, 1.55, 1.75, 2.2, m.red, 0, 10, 0, 16);          // red band
    this.cyl(lh, 1.9, 1.9, 0.3, m.darkMetal, 0, 16.1, 0, 16);    // gallery
    this.cyl(lh, 1.1, 1.1, 1.8, m.lampWarm, 0, 17.2, 0, 12);     // lamp room
    this.cyl(lh, 0, 1.3, 1.2, m.red, 0, 18.7, 0, 12);            // cap
    this.bakeGroup(lh);
    // Sweeping beam: two long faint cones, turning
    this.beamMat = new THREE.MeshBasicMaterial({
      color: 0xfff2c0, transparent: true, opacity: 0, depthWrite: false,
      blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
      forceSinglePass: true, // see-through + double-sided: draw once, not back-then-front (same look; avoids a shader re-check each draw)
    });
    const beamGeo = new THREE.ConeGeometry(3, 60, 16, 1, true);
    beamGeo.translate(0, -30, 0);
    beamGeo.rotateZ(Math.PI / 2); // tip at the lamp, pointing along +x
    const spin = new THREE.Group();
    spin.position.set(0, 17.2, 0);
    for (const dir of [0, Math.PI]) {
      const beam = new THREE.Mesh(beamGeo, this.beamMat);
      beam.rotation.y = dir;
      spin.add(beam);
    }
    const lhAnim = this.placeAt(0.62, -32);
    lhAnim.add(spin);
    this.group.add(lhAnim);
    this.spinners.push({ obj: spin, speed: 0.9, axis: 'y' });
    this.beams.push(spin);

    // Lifeguard tower on the beach
    const lg = this.placeAt(0.3, -11);
    for (const x of [-1, 1]) for (const z of [-1, 1]) this.box(lg, 0.15, 2.4, 0.15, m.white, x, 1.2, z);
    this.box(lg, 2.6, 1.8, 2.6, m.white, 0, 3.3, 0);
    this.box(lg, 0.05, 0.8, 2, m.lampWarm, -1.32, 3.5, 0);
    const lgRoof = this.box(lg, 3, 0.2, 3, m.red, 0, 4.4, 0);
    lgRoof.rotation.z = 0.12;
    const ramp = this.box(lg, 3.5, 0.1, 1, m.wood, 2.5, 1.3, 0);
    ramp.rotation.z = -0.65;
    this.bakeGroup(lg);

    // Palm trees on the inland side
    for (let i = 0; i < 14; i++) {
      const g = this.placeClear(() => [0.05 + Math.random() * 0.9, 10 + Math.random() * 18], 4);
      if (!g) continue;
      this.buildPalm(g, 6 + Math.random() * 4);
      this.plant(g, 2.5);
    }
  }

  /** Palm: a slightly bending trunk made of segments, topped with drooping fronds */
  private buildPalm(g: THREE.Group, height: number): void {
    const segs = 6;
    const lean = (Math.random() - 0.5) * 0.25;
    let x = 0, y = 0;
    for (let i = 0; i < segs; i++) {
      const h = height / segs;
      const seg = this.cyl(g, 0.18, 0.24, h, this.mat.palmTrunk, x, y + h / 2, 0, 7);
      seg.rotation.z = -lean * (i / segs) * 2;
      x += Math.sin(lean * (i / segs) * 2) * h;
      y += h * 0.98;
    }
    // Fronds: each one rises from the crown, then arches over and hangs down
    for (let i = 0; i < 11; i++) {
      const a = (i / 11) * Math.PI * 2 + (i % 2) * 0.2;
      const up = i % 2 ? 0.45 : 0.1;
      let r = 0, h = y;
      const joints = [[1.5, up], [1.4, up - 0.75], [1.2, up - 1.35]];
      joints.forEach(([len, tilt], k) => {
        const last = k === joints.length - 1;
        const leaf = new THREE.Mesh(new THREE.CylinderGeometry(last ? 0 : 0.42 - k * 0.06, k === 0 ? 0.12 : 0.42 - (k - 1) * 0.06, len, 4, 1), this.mat.palmLeaf);
        leaf.scale.set(1, 1, 0.14); // flatten into a leaf
        leaf.rotation.set(0, -a, 0);
        const mr = r + Math.cos(tilt) * len / 2, mh = h + Math.sin(tilt) * len / 2;
        leaf.position.set(x + Math.cos(a) * mr, mh, Math.sin(a) * mr);
        leaf.rotateZ(tilt - Math.PI / 2); // point outward
        leaf.castShadow = true;
        g.add(leaf);
        r += Math.cos(tilt) * len * 0.96; h += Math.sin(tilt) * len * 0.96;
      });
    }
  }

  // ------------------------------------------------------------------
  // Level crossings
  // ------------------------------------------------------------------

  /**
   * Decide where the crossing roads go (before any landmarks are built).
   * Each crossing is snapped to the middle of a 20 m section, so it never
   * lands on a slow-order sign (those stand at section starts).
   */
  private layOutRoads(specs: CrossingSpec[]): void {
    const off = this.track.sectionOffset;
    for (const spec of specs) {
      const raw = spec.t * this.track.totalLength;
      const k = Math.max(0, Math.floor((raw - off) / GAME_SECTION_LENGTH));
      const dist = Math.min(off + (k + 0.5) * GAME_SECTION_LENGTH, this.track.totalLength - 20);
      const tp = this.track.getTrackPoint(dist);
      const origin = tp.position.clone();
      origin.y = GROUND_Y;
      this.crossings.push({
        dist, active: false, timer: 99, gateAngle: 1, gates: [], lamps: [],
        car: new THREE.Group(), carX: 105, carDir: -1, carSpeed: CAR_SPEED, carWait: 0, lane: 1.6,
        near: spec.near, far: spec.far, park: !!spec.park,
        // (flat, whatever the banking of the track: see AcrossLine)
        origin, right: tp.right.clone().setY(0).normalize(), forward: tp.forward.clone().setY(0).normalize(),
        line: new AcrossLine({ x: origin.x, z: origin.z, rightX: tp.right.x, rightZ: tp.right.z, straight: ROAD_STRAIGHT }),
        heights: [],
      });
      // (nothing else may be built on the car park, and no river may run through it)
      if (spec.park) this.blockers.push({ x: origin.x - tp.right.x * 21, z: origin.z - tp.right.z * 21, r: 16 });
    }
  }

  /** Is (x, z) on (or within `margin` m of) a crossing road? */
  private onRoad(x: number, z: number, margin = 0): boolean {
    const road = this.roadNear(x, z);
    return !!road && road.away < margin;
  }

  /** The nearest crossing road to a spot (null if none is close). The ground is levelled along it: see Terrain */
  roadNear(x: number, z: number): RoadNear | null {
    let best: RoadNear | null = null;
    for (const c of this.crossings) {
      if (c.line.farFrom(z, 40 + ROAD_HALF)) continue;
      const away = c.line.distanceTo(x, z) - ROAD_HALF;
      if (away > 40 || (best && away >= best.away)) continue;
      const out = c.line.outAt(x);
      if (out < -c.near - 3 || out > c.far + 3) continue;
      const p = c.line.pointAt(out);
      best = { away, out, x: p.x, z: p.z };
    }
    return best;
  }

  /** Metres to the edge of the nearest crossing road, however far off (Infinity = none out there) */
  roadEdge(x: number, z: number): number {
    let best = Infinity;
    for (const c of this.crossings) {
      const out = c.line.outAt(x);
      if (out > -c.near && out < c.far) best = Math.min(best, c.line.distanceTo(x, z) - ROAD_HALF);
    }
    return best;
  }

  /**
   * The roads away from the crossings, laid over the hills.
   * One mesh for all of them (and the city's streets, already in `paint`):
   * asphalt and centre line are vertex colours.
   */
  private finishRoads(ground: (x: number, z: number) => number, paint: Paint): void {
    const { pos, col, idx } = paint; // (the city's streets are in there already)
    // (a shade lighter than the asphalt at the crossing: this material has no shine)
    const grey = new THREE.Color(0x4c4c50), yellow = new THREE.Color(0xe8e0a0);
    for (const c of this.crossings) {
      for (let out = -c.near; out <= c.far; out += ROAD_STEP) {
        const p = c.line.pointAt(out);
        c.heights.push(Math.abs(out) <= ROAD_STRAIGHT ? 0 : ground(p.x, p.z) - GROUND_Y);
      }
      /** One cross-section of a strip `half` metres either side of the centre line (joined to the last one) */
      const section = (out: number, half: number, colour: THREE.Color, lift: number, join: boolean) => {
        const p = c.line.pointAt(out), a = c.line.pointAt(out - 1), b = c.line.pointAt(out + 1);
        const l = Math.hypot(b.x - a.x, b.z - a.z) || 1;
        const nx = (b.z - a.z) / l, nz = -(b.x - a.x) / l; // across the road
        // Level across, and never under the ground on either side
        const y = Math.max(...[-ROAD_HALF, 0, ROAD_HALF].map((w) => ground(p.x + nx * w, p.z + nz * w))) + lift;
        const n = pos.length / 3;
        for (const w of [-half, half]) {
          pos.push(p.x + nx * w, y, p.z + nz * w);
          col.push(colour.r, colour.g, colour.b);
        }
        if (join) idx.push(n - 2, n, n - 1, n - 1, n, n + 1);
      };
      for (const [from, to] of [[-c.near, -ROAD_STRAIGHT], [ROAD_STRAIGHT, c.far]]) {
        for (let out = from; out <= to; out += ROAD_STEP) section(out, ROAD_HALF, grey, 0.05, out > from);
        // The painted centre line, dashed like the part by the crossing
        for (let out = from + 1; out < to - 2; out += 4) {
          section(out, 0.075, yellow, 0.08, false);
          section(out + 2, 0.075, yellow, 0.08, true);
        }
      }
    }
    if (!pos.length) return;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    geo.setIndex(idx);
    geo.computeVertexNormals();
    // (pulled a touch toward the camera, so it never flickers against the ground far away)
    const mesh = new THREE.Mesh(geo, new THREE.MeshLambertMaterial({
      vertexColors: true, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }));
    mesh.receiveShadow = true;
    mesh.name = 'far-roads';
    this.group.add(mesh);
  }

  /**
   * Try random spots (from `pick`, returning [t, lateral]) until one is off
   * the roads. Returns null if none found — the caller just skips that item.
   */
  private placeClear(pick: () => [number, number], margin: number): THREE.Group | null {
    for (let tries = 0; tries < 12; tries++) {
      const [t, lateral] = pick();
      const g = this.placeAt(t, outOfCameraLane(lateral));
      if (!this.onRoad(g.position.x, g.position.z, margin)) return g;
    }
    return null;
  }

  /** Build the road, signals, gates and car for each crossing laid out earlier */
  private buildCrossings(): void {
    const m = this.mat;
    for (const crossing of this.crossings) {
      const s = this.placeAtDist(crossing.dist, 0); // static parts
      const a = this.placeAtDist(crossing.dist, 0); // moving parts
      // (just the flat part by the track; finishRoads lays the rest)
      const near = Math.min(crossing.near, ROAD_STRAIGHT), far = Math.min(crossing.far, ROAD_STRAIGHT);

      // Road (runs across the track along local x), with a dashed centre line
      const roadLen = near + far;
      const road = new THREE.Mesh(new THREE.PlaneGeometry(roadLen, 6.5), m.asphalt);
      road.rotation.x = -Math.PI / 2;
      road.position.set((far - near) / 2, 0.035, 0);
      s.add(road);
      for (let x = -near + 2; x < far - 2; x += 4) {
        if (Math.abs(x - 2.5) < 9) continue; // no paint across the tracks
        this.box(s, 2, 0.02, 0.15, m.paint, x, 0.05, 0);
      }
      // Concrete crossing panels over the ties of both tracks (main at x = 0,
      // adjacent at x = 5). Top sits at y ≈ −0.22: above the ties, below the rail heads.
      for (const x of [0, 5]) this.box(s, 3.4, 0.2, 6.5, m.concrete, x, 0.28, 0);

      // Two signal masts, on opposite road edges, each with a gate for the
      // lane that approaches it
      const lampMats = [m.lampRed.clone(), m.lampRed.clone()];
      lampMats.forEach((lm) => this.animatedMats.add(lm));
      const masts = [
        { x: -3.8, z: -3.6, armDir: 1 },  // left side, arm reaches +z
        { x: 8.8, z: 3.6, armDir: -1 },   // right side (past the adjacent track)
      ];
      for (const mast of masts) {
        this.cyl(s, 0.09, 0.11, 4.2, m.galvanized, mast.x, 2.1, mast.z, 8);
        // Crossbuck: two white boards in an X
        for (const r of [0.6, -0.6]) {
          const board = this.box(s, 0.04, 0.22, 1.5, m.white, mast.x - 0.08, 3.8, mast.z);
          board.rotation.x = r;
        }
        this.box(s, 0.05, 0.1, 1.3, m.darkMetal, mast.x - 0.06, 2.9, mast.z); // lamp bar
        this.box(s, 0.5, 0.5, 0.5, m.darkMetal, mast.x, 0.25, mast.z);        // gate motor box
        const lamps: THREE.Mesh[] = [];
        [-0.5, 0.5].forEach((lz, i) => {
          // Lamps that flash together share a material (one per crossing and
          // side), so they merge into one draw call; update() only changes
          // the material's brightness
          const lamp = this.box(a, 0.08, 0.28, 0.28, lampMats[i], mast.x - 0.12, 2.9, mast.z + lz);
          lamps.push(lamp);
        });
        crossing.lamps.push(lamps);
        // Gate arm: red and white stripes, pivoting at the mast
        const pivot = new THREE.Group();
        pivot.position.set(mast.x - 0.3, 1.0, mast.z);
        for (let i = 0; i < 6; i++) {
          this.box(pivot, 0.08, 0.1, 0.62, i % 2 ? m.white : m.red, 0, 0, mast.armDir * (0.35 + i * 0.62));
        }
        a.add(pivot);
        crossing.gates.push({ pivot, upSign: -mast.armDir });
      }
      // A street lamp on each corner of the crossing (they light the road at night)
      this.lamp(s, -7.5, -5.5, 1);
      this.lamp(s, 12.5, 5.5, -1);

      if (crossing.park) this.buildCarPark(s);

      // A car that drives back and forth along the road (waiting at the gates)
      this.buildCar(crossing.car);
      crossing.car.rotation.y = -Math.PI / 2; // facing −x (toward the track)
      crossing.car.position.set(crossing.carX, 0, 1.6);
      a.add(crossing.car);

      this.bakeGroup(s);
      this.group.add(a);
    }
  }

  /**
   * The beach car park: a paved deck behind a sea wall, with a ramp up from
   * the crossing, painted bays and a few parked cars. Everything on it is low:
   * the chase camera flies along above it. (`g` is the crossing's group)
   */
  private buildCarPark(g: THREE.Group): void {
    const m = this.mat;
    const deep = 2.6; // how far the walls go down, into the sea bed
    const wide = PARK_FAR - RAMP_TO, midX = -(PARK_FAR + RAMP_TO) / 2;
    // The deck: concrete with asphalt on top, inside a pale kerb
    this.box(g, wide, deep, PARK_HALF * 2, m.concrete, midX, PARK_TOP - deep / 2, 0);
    this.box(g, wide - 0.5, 0.06, PARK_HALF * 2 - 0.9, m.asphalt, midX + 0.2, PARK_TOP + 0.01, 0);
    // The ramp
    const run = RAMP_TO - RAMP_FROM, slope = Math.atan2(PARK_TOP, run);
    const ramp = this.box(g, Math.hypot(run, PARK_TOP) + 0.3, 0.8, ROAD_HALF * 2, m.asphalt,
      -(RAMP_FROM + RAMP_TO) / 2 - Math.sin(slope) * 0.4, PARK_TOP / 2 + 0.04 - Math.cos(slope) * 0.4, 0);
    ramp.rotation.z = -slope;

    // Bays: painted lines between them, and a wheel stop at the sea end of each
    const gap = BAYS[1] - BAYS[0];
    for (let i = 0; i <= BAYS.length; i++) this.box(g, 5, 0.02, 0.12, m.white, -BAY_X, PARK_TOP + 0.05, BAYS[0] + (i - 0.5) * gap);
    for (const z of BAYS) this.box(g, 0.2, 0.14, 1.7, m.concrete, -BAY_X - 2.5, PARK_TOP + 0.1, z);
    for (const z of TAKEN) {
      const car = new THREE.Group();
      this.buildCar(car, false);
      car.position.set(-BAY_X + (Math.random() - 0.5) * 0.4, PARK_TOP + 0.04, z + (Math.random() - 0.5) * 0.3);
      car.rotation.y = -Math.PI / 2;
      g.add(car);
    }

    // A low rail around the three sides over the water
    const y = PARK_TOP + 0.65, side = PARK_HALF - 0.2, end = PARK_FAR - 0.2;
    this.box(g, 0.08, 0.1, side * 2, m.galvanized, -end, y, 0);
    for (let z = -side; z <= side + 0.01; z += side / 5) this.box(g, 0.1, 0.7, 0.1, m.galvanized, -end, y - 0.33, z);
    for (const s of [-side, side]) {
      this.box(g, wide - 1, 0.1, 0.08, m.galvanized, midX, y, s);
      for (let x = RAMP_TO + 1; x < end; x += 2.6) this.box(g, 0.1, 0.7, 0.1, m.galvanized, -x, y - 0.33, s);
      this.box(g, 0.22, 0.2, 0.22, m.lampWarm, -end, y + 0.12, s); // small lights on the corners
      this.box(g, 0.22, 0.2, 0.22, m.lampWarm, -RAMP_TO - 1, y + 0.12, s);
    }
    // A blue parking sign by the ramp
    this.box(g, 0.08, 2.3, 0.08, m.galvanized, -11.6, 1.15, 4.1);
    const sign = new THREE.MeshStandardMaterial({ color: 0x2458a8, roughness: 0.7 });
    this.box(g, 0.06, 0.8, 0.8, sign, -11.6, 2.2, 4.1);
    for (const face of [-11.56, -11.64]) {
      // (a "P", made of four white strips; mirrored on the back so both faces read)
      const f = face > -11.6 ? 1 : -1;
      this.box(g, 0.02, 0.56, 0.1, m.white, face, 2.2, 4.1 + 0.15 * f);
      this.box(g, 0.02, 0.09, 0.32, m.white, face, 2.44, 4.1 + 0.02 * f);
      this.box(g, 0.02, 0.09, 0.32, m.white, face, 2.19, 4.1 + 0.02 * f);
      this.box(g, 0.02, 0.3, 0.1, m.white, face, 2.31, 4.1 - 0.13 * f);
    }

    // Boulders piled against the wall, to break the waves
    const boulder = (x: number, z: number) => {
      const r = 0.7 + Math.random() * 0.8;
      const rock = new THREE.Mesh(new THREE.DodecahedronGeometry(r, 0), m.stone);
      rock.position.set(x, 0.05 - r * 0.35, z);
      rock.rotation.set(Math.random() * 3, Math.random() * 3, 0);
      rock.scale.set(1, 0.75, 1);
      g.add(rock);
    };
    for (let z = -PARK_HALF - 0.5; z <= PARK_HALF + 0.5; z += 1.5) boulder(-PARK_FAR - 0.5 - Math.random() * 0.8, z);
    for (let x = 16; x < PARK_FAR; x += 1.6) for (const s of [-1, 1]) boulder(-x, s * (PARK_HALF + 0.4 + Math.random() * 0.8));
  }

  // ------------------------------------------------------------------
  // Street lamps and the warm pools of light under them
  // ------------------------------------------------------------------

  /** Ground spots (world x, z) and radii of the lamp light pools */
  private pools: { x: number; z: number; r: number; y: number }[] = [];
  private poolMat: THREE.MeshBasicMaterial | null = null;

  /**
   * A sodium street lamp: a pole with an arm and a glowing head.
   * @param dir - which way (local x) the arm reaches: toward the track/road
   * @param y - height of the ground it lights (above the old flat ground)
   */
  private lamp(g: THREE.Object3D, x: number, z: number, dir: number, y = 0.07): void {
    const m = this.mat;
    this.cyl(g, 0.07, 0.1, 6.2, m.darkMetal, x, 3.1, z, 6);
    this.box(g, 1.6, 0.08, 0.08, m.darkMetal, x + dir * 0.75, 6.1, z);
    this.box(g, 0.5, 0.12, 0.25, m.lampWarm, x + dir * 1.45, 6.0, z);
    // Where its light lands (worked out in world space now, before the bake)
    g.updateMatrixWorld(true);
    const spot = new THREE.Vector3(x + dir * 1.45, 0, z).applyMatrix4(g.matrixWorld);
    this.pools.push({ x: spot.x, z: spot.z, r: 6.5, y });
  }

  /** City: a line of street lamps beside the track (left side, clear of the ditch) */
  private buildStreetLamps(): void {
    const len = this.track.totalLength;
    for (let d = 30; d < len - 10; d += 42) {
      const g = this.placeAtDist(d, -10);
      if (this.onRoad(g.position.x, g.position.z, 3) || this.blocks(g.position.x, g.position.z)) continue;
      this.lamp(g, 0, 0, 1);
      this.bakeGroup(g);
    }
  }

  /**
   * Soft warm circles of light on the ground under every lamp: one
   * instanced, additive draw that fades in with the dark. (Cheaper than real
   * lights, which would make every material in the scene more expensive.)
   */
  private buildLightPools(): void {
    if (!this.pools.length || typeof document === 'undefined') return;
    const size = 64;
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = size;
    const ctx = canvas.getContext('2d')!;
    const grd = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
    grd.addColorStop(0, 'rgba(255,255,255,1)');
    grd.addColorStop(0.45, 'rgba(255,255,255,0.45)');
    grd.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = grd;
    ctx.fillRect(0, 0, size, size);
    const tex = new THREE.CanvasTexture(canvas);
    this.poolMat = new THREE.MeshBasicMaterial({
      map: tex, color: 0xffa850, transparent: true, opacity: 0,
      blending: THREE.AdditiveBlending, depthWrite: false, fog: true,
      // The roads are pulled toward the camera a little (see finishRoads): the light on them must be pulled further
      polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4,
    });
    const geo = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
    const inst = new THREE.InstancedMesh(geo, this.poolMat, this.pools.length);
    const mx = new THREE.Matrix4();
    this.pools.forEach((p, i) => {
      inst.setMatrixAt(i, mx.makeScale(p.r * 2, 1, p.r * 2).setPosition(p.x, GROUND_Y + p.y, p.z));
    });
    inst.instanceMatrix.needsUpdate = true;
    inst.computeBoundingSphere();
    inst.renderOrder = 2;
    inst.visible = false;
    this.group.add(inst);
    this.poolMesh = inst;
  }
  private poolMesh: THREE.InstancedMesh | null = null;

  /** @param lights - false for a parked car: its lamps don't glow at night */
  private buildCar(g: THREE.Group, lights = true): void {
    const colours = [0x2a5aa8, 0xa82a2a, 0xe0e0e0, 0x2a2a2a, 0x3a7a4a];
    const body = new THREE.MeshStandardMaterial({
      color: colours[Math.floor(Math.random() * colours.length)], metalness: 0.4, roughness: 0.4,
    });
    this.box(g, 1.8, 0.7, 4.2, body, 0, 0.65, 0);
    this.box(g, 1.6, 0.6, 2.2, body, 0, 1.3, -0.2);
    this.box(g, 1.62, 0.45, 2.0, this.mat.darkMetal, 0, 1.32, -0.2); // windows
    for (const x of [-0.85, 0.85]) for (const z of [-1.3, 1.3]) {
      const w = this.cyl(g, 0.33, 0.33, 0.25, this.mat.darkMetal, x, 0.33, z, 10);
      w.rotation.z = Math.PI / 2;
    }
    for (const x of [-0.6, 0.6]) this.box(g, 0.35, 0.18, 0.05, lights ? this.mat.lampWarm : this.mat.white, x, 0.75, 2.11); // headlights
    for (const x of [-0.6, 0.6]) this.box(g, 0.35, 0.15, 0.05, lights ? this.mat.lampRed : this.mat.red, x, 0.75, -2.11); // tail lights
  }

  // ------------------------------------------------------------------
  // Public
  // ------------------------------------------------------------------

  /**
   * The moving parts (windmill wheel, the cows' grazing heads, gate arms, cars)
   * can't join the big mesh of things that stand still, but they can all be
   * drawn together as parts of one model: see core/movingParts.ts. On the
   * prairie route that takes the landmarks from 31 draw calls to 9.
   */
  private bakeMovingParts(): void {
    // Everything that moves on its own. (The lighthouse beams are left out:
    // they are see-through and only there at night)
    const beams = new Set<THREE.Object3D>(this.beams);
    const movers = [
      ...this.spinners.map((s) => s.obj).filter((o) => !beams.has(o)),
      ...this.bobbers.map((b) => b.obj),
      ...this.crossings.flatMap((c) => [c.car, ...c.gates.map((g) => g.pivot)]),
    ];
    // The groups that hold them, and the street lamps' bulbs: those share
    // their material with the cars' headlights
    const lamps = new Set<THREE.Material>([this.mat.lampWarm, this.mat.lampRed]);
    const model = new THREE.Group();
    for (const child of [...this.group.children]) {
      const mesh = child as THREE.Mesh;
      if (!mesh.isMesh || lamps.has(mesh.material as THREE.Material)) model.add(child);
    }
    this.group.add(model);
    new MovingParts(model, movers, {
      vertexMaterial: createVertexPbrMaterial(), keep: beams, animated: new Set([...lamps, ...this.animatedMats]),
    });
  }

  /** Track distances of the level crossings */
  get crossingDistances(): number[] { return this.crossings.map((c) => c.dist); }

  /** How far along the track the beach car park is (null: this route has none) */
  get carParkAt(): number | null { return this.crossings.find((c) => c.park)?.dist ?? null; }

  /** Would a river along this line (`half` = half its width) run through a landmark? */
  inTheWayOf(line: AcrossLine, half: number, from: number): boolean {
    return this.blockers.some((b) => !b.plant && line.outAt(b.x) > from && line.distanceTo(b.x, b.z) < half + b.r + 1);
  }

  /** True if trees/rocks shouldn't be placed at (x, z): roads, landmarks and city blocks */
  blocks(x: number, z: number): boolean {
    for (const b of this.blockers) {
      const dx = x - b.x, dz = z - b.z;
      if (dx * dx + dz * dz < b.r * b.r) return true;
    }
    for (const p of this.pads) {
      const s = this.padSpot.set(x, 0, z).applyMatrix4(p.inverse);
      if (Math.abs(s.x - p.x) < p.across && Math.abs(s.z) < p.along) return true;
    }
    if (this.inCity(x, z)) return true;
    return this.onRoad(x, z, 2.5);
  }

  /**
   * Animate everything and run the crossings.
   * @param occupied - stretches of track a train is on or about to reach
   *                   (the grinder and any passing freight, with warning time)
   * @param grinderPosition - distance along the track of the consist (for the bell volume)
   * @param darkness - 0 (day) .. 1 (night) — lamps and windows glow in the dark
   * @returns crossing bell loudness 0..1 (for the audio)
   */
  update(dt: number, occupied: Occupancy[], grinderPosition: number, darkness: number): number {
    this.time += dt;
    for (const s of this.spinners) s.obj.rotation[s.axis] += s.speed * dt;
    for (const b of this.bobbers) {
      b.obj.rotation.x = 0.55 + Math.sin(this.time * 0.6 + b.phase) * 0.35; // grazing
    }

    // Lamps, windows and the lighthouse come alive at night
    this.mat.lampWarm.emissiveIntensity = darkness * 2.2;
    if (this.poolMat && this.poolMesh) {
      this.poolMat.opacity = THREE.MathUtils.smoothstep(darkness, 0.25, 0.85) * 0.5;
      this.poolMesh.visible = this.poolMat.opacity > 0.01;
    }
    if (this.mat.windows) this.mat.windows.emissiveIntensity = darkness * 1.5;
    if (this.beamMat) this.beamMat.opacity = THREE.MathUtils.smoothstep(darkness, 0.3, 0.8) * 0.12;
    for (const spin of this.beams) spin.visible = darkness > 0.3;

    let bell = 0;
    for (const c of this.crossings) {
      bell = Math.max(bell, this.updateCrossing(c, dt, occupied, grinderPosition));
    }
    return bell;
  }

  /**
   * Lights flash and gates drop while any train is on or approaching the
   * crossing. The car only drives over the tracks when the crossing is open
   * and both tracks are clear; otherwise it waits at the stop line.
   */
  private updateCrossing(c: Crossing, dt: number, occupied: Occupancy[], grinderPosition: number): number {
    const active = occupied.some((o) => o.from < c.dist && c.dist < o.to);
    if (active !== c.active) { c.active = active; c.timer = 0; }
    c.timer += dt;

    // Gates: lights flash for 2 s first, then the arms come down over ~3 s
    const target = active && c.timer > 2 ? 0 : 1;
    const step = dt / 3;
    c.gateAngle = target < c.gateAngle ? Math.max(target, c.gateAngle - step)
                                       : Math.min(target, c.gateAngle + step);
    const ease = c.gateAngle * c.gateAngle * (3 - 2 * c.gateAngle);
    for (const g of c.gates) g.pivot.rotation.x = g.upSign * ease * (Math.PI / 2);

    // Alternating red lamps, about once a second each
    const flashOn = active || c.gateAngle < 1;
    const phase = Math.floor(this.time * 2) % 2;
    for (const pair of c.lamps) {
      pair.forEach((lamp, i) => {
        (lamp.material as THREE.MeshStandardMaterial).emissiveIntensity = flashOn && i === phase ? 4 : 0;
      });
    }

    this.updateCar(c, dt, flashOn);

    // Bell is loudest when the consist is right at the crossing
    if (!flashOn) return 0;
    return Math.max(0.2, 1 - Math.abs(grinderPosition + 10 - c.dist) / 120);
  }

  /** Drive the crossing's car (see stepCrossingCar), then place its mesh */
  private updateCar(c: Crossing, dt: number, closed: boolean): void {
    stepCrossingCar(c, dt, closed);

    // Down by the sea: up the ramp, into a bay, and out again
    if (c.park && c.carX < -RAMP_FROM + 2) {
      const p = parkPose(c.carX, c.carDir);
      c.car.visible = true;
      c.car.position.set(p.x, parkHeight(p.x), p.z);
      // Tilted on the ramp (how steep it is, the way the car faces)
      const climb = (parkHeight(p.x - 0.5) - parkHeight(p.x + 0.5)) * -Math.sin(p.yaw);
      c.car.rotation.set(-Math.atan(climb), p.yaw, 0, 'YXZ');
      c.lane = p.z;
      return;
    }

    // Keep right: the lane (and the way the car faces) follows its direction.
    // That only ever changes out of sight, over the horizon, or in the car park
    c.lane = c.carDir < 0 ? 1.6 : -1.6;
    c.car.rotation.set(0, c.carDir < 0 ? -Math.PI / 2 : Math.PI / 2, 0);
    if (Math.abs(c.carX) <= ROAD_STRAIGHT) {
      c.car.visible = true;
      c.car.position.set(c.carX, 0, c.lane);
      return;
    }
    // Out on the open road: follow it over the land. Gone from sight at the horizon
    c.car.visible = c.carWait <= 0;
    if (!c.car.visible) return;
    const p = c.line.pointAt(c.carX);
    const dx = p.x - c.origin.x, dz = p.z - c.origin.z;
    const i = (c.carX + c.near) / ROAD_STEP, i0 = Math.max(0, Math.min(c.heights.length - 2, Math.floor(i)));
    const y = c.heights.length > 1 ? c.heights[i0] + (c.heights[i0 + 1] - c.heights[i0]) * Math.min(1, i - i0) : 0;
    c.car.position.set(dx * c.right.x + dz * c.right.z, y + 0.05, dx * c.forward.x + dz * c.forward.z + c.lane);
  }
}
