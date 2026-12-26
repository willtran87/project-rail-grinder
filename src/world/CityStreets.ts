/**
 * CityStreets - Paves the city laid out by cityPlan: streets with markings,
 * raised blocks with pavements, bridges over the river, little parks, parking
 * lots and parked cars. It also decides what stands on each block (see
 * cityBuildings); Landmarks puts those buildings up.
 *
 * Everything here is painted in plain colours into ONE mesh, the same one as
 * the far roads, so the whole street plan costs no extra draw calls.
 */

import * as THREE from 'three';
import { STREET_HALF, type CityBlock, type CityPlan } from './cityPlan';
import type { Steps } from '../core/slices';

/** Height of the streets above the ground, and of the pavements (m) */
const STREET_Y = 0.05;
const KERB_Y = 0.2;
/** Width of the pavement around a block (m) */
export const PAVEMENT = 3;

/** Collects flat-coloured shapes for one mesh. Heights are in world metres. */
export class Paint {
  readonly pos: number[] = [];
  readonly col: number[] = [];
  readonly idx: number[] = [];

  /** Four corners, in order around the shape */
  quad(a: number[], b: number[], c: number[], d: number[], colour: THREE.Color): void {
    const n = this.pos.length / 3, { r, g, b: blue } = colour;
    this.pos.push(a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2], d[0], d[1], d[2]);
    this.col.push(r, g, blue, r, g, blue, r, g, blue, r, g, blue);
    this.idx.push(n, n + 1, n + 2, n, n + 2, n + 3);
  }

  /** A level rectangle, seen from above */
  flat(x0: number, x1: number, z0: number, z1: number, y: number, colour: THREE.Color): void {
    this.quad([x0, y, z0], [x0, y, z1], [x1, y, z1], [x1, y, z0], colour);
  }

  /** A box (no underside) */
  box(x0: number, x1: number, y0: number, y1: number, z0: number, z1: number, colour: THREE.Color): void {
    this.flat(x0, x1, z0, z1, y1, colour);
    this.quad([x0, y0, z0], [x0, y1, z0], [x1, y1, z0], [x1, y0, z0], colour);
    this.quad([x1, y0, z1], [x1, y1, z1], [x0, y1, z1], [x0, y0, z1], colour);
    this.quad([x0, y0, z1], [x0, y1, z1], [x0, y1, z0], [x0, y0, z0], colour);
    this.quad([x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [x1, y0, z1], colour);
  }

  /** A small fir in a park or a planter: a trunk and two cones */
  tree(x: number, y: number, z: number, tall: number, green: THREE.Color, trunk: THREE.Color): void {
    this.box(x - 0.12, x + 0.12, y, y + tall * 0.3, z - 0.12, z + 0.12, trunk);
    for (const [from, to, r] of [[0.2, 0.7, 0.26], [0.5, 1, 0.18]]) {
      const n = this.pos.length / 3, sides = 6;
      this.pos.push(x, y + tall * to, z);
      for (let i = 0; i < sides; i++) {
        const a = (i / sides) * Math.PI * 2;
        this.pos.push(x + Math.cos(a) * tall * r, y + tall * from, z + Math.sin(a) * tall * r);
      }
      for (let i = 0; i <= sides; i++) this.col.push(green.r, green.g, green.b);
      for (let i = 0; i < sides; i++) this.idx.push(n, n + 1 + ((i + 1) % sides), n + 1 + i);
    }
  }
}

const C = {
  street: new THREE.Color(0x4c4c50), // (the same grey as the roads out of town: they join)
  lot: new THREE.Color(0x56565a),
  pavement: new THREE.Color(0xa8a297),
  kerb: new THREE.Color(0xc2bcb0),
  yellow: new THREE.Color(0xe8e0a0),
  white: new THREE.Color(0xe4e2da),
  concrete: new THREE.Color(0x968f84),
  glass: new THREE.Color(0x2a3038),
  tyre: new THREE.Color(0x1c1c20),
  fir: new THREE.Color(0x3a7650),
  trunk: new THREE.Color(0x5a4230),
  path: new THREE.Color(0xb8ab92),
};
const CAR_COLOURS = [0x2a5aa8, 0xa82a2a, 0xd8d8d8, 0x34363a, 0x3a7a4a, 0xc89a34, 0x8a9098].map((h) => new THREE.Color(h));

/**
 * Lay the streets and the blocks.
 * @param ground - the height of the (level) ground the city stands on
 * @param river - metres to the nearest river's edge (negative = in the water)
 * (In steps, because there's a lot of it: see core/slices.ts)
 */
export function* paveCity(p: Paint, plan: CityPlan, ground: number, river: (x: number, z: number) => number, random: () => number): Steps {
  const y = ground + STREET_Y;
  const parkedCar = (x: number, z: number, along: 'x' | 'z', at: number) => {
    const c = CAR_COLOURS[Math.floor(random() * CAR_COLOURS.length)];
    const part = (l0: number, l1: number, w: number, y0: number, y1: number, colour: THREE.Color) => (along === 'x'
      ? p.box(x + l0, x + l1, at + y0, at + y1, z - w, z + w, colour)
      : p.box(x - w, x + w, at + y0, at + y1, z + l0, z + l1, colour));
    part(-1.7, 1.7, 0.8, 0, 0.35, C.tyre);
    part(-2.1, 2.1, 0.9, 0.3, 0.95, c);
    part(-1.2, 0.95, 0.78, 0.95, 1.4, C.glass);
    part(-1.05, 0.8, 0.8, 1.4, 1.5, c);
  };

  // ---- Streets ----
  for (const piece of plan.pieces) {
    const { line, way } = piece;
    for (let i = 1; i < line.length; i++) {
      const a = line[i - 1], b = line[i];
      if (way === 'avenue') p.flat(a.x - STREET_HALF, a.x + STREET_HALF, a.z, b.z, y, C.street);
      else {
        p.quad([a.x, y, a.z - STREET_HALF], [a.x, y, a.z + STREET_HALF], [b.x, y, b.z + STREET_HALF], [b.x, y, b.z - STREET_HALF], C.street);
      }
    }
    // Walk along it: centre line, parked cars, and a bridge where there's water
    const from = line[0], to = line[line.length - 1];
    const length = Math.hypot(to.x - from.x, to.z - from.z);
    const at = (s: number) => {
      const k = Math.min(line.length - 2, Math.floor((s / length) * (line.length - 1)));
      const t = (s / length) * (line.length - 1) - k;
      return { x: line[k].x + (line[k + 1].x - line[k].x) * t, z: line[k].z + (line[k + 1].z - line[k].z) * t };
    };
    const corner = STREET_HALF + 3.5; // (kept clear for the crosswalks)
    if (!piece.road) {
      for (let s = corner + 1; s < length - corner - 2; s += 4) {
        const m = at(s + 1);
        if (way === 'avenue') p.flat(m.x - 0.08, m.x + 0.08, m.z - 1, m.z + 1, y + 0.03, C.yellow);
        else p.flat(m.x - 1, m.x + 1, m.z - 0.08, m.z + 0.08, y + 0.03, C.yellow);
      }
    }
    for (let s = corner + 3; s < length - corner - 3; s += 6.4) {
      for (const edge of [-1, 1]) {
        if (random() > 0.34) continue;
        const m = at(s), out = edge * (STREET_HALF - 1.15);
        const x = way === 'avenue' ? m.x + out : m.x, z = way === 'avenue' ? m.z : m.z + out;
        if (river(x, z) > 8) parkedCar(x, z, way === 'avenue' ? 'z' : 'x', y);
      }
    }
    if (way === 'avenue') bridges(p, from.x, Math.min(from.z, to.z), Math.max(from.z, to.z), y, river);
    yield 0.2;
  }

  // ---- Crosswalks where streets meet ----
  for (const c of plan.corners) {
    if (c.arms < 3 && !c.crossing) continue;
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const x = c.x + dx * (STREET_HALF + 1.6), z = c.z + dz * (STREET_HALF + 1.6);
      if (!onStreet(plan, x + dx * 3, z + dz * 3) || river(x, z) < 5) continue;
      for (let k = -3; k <= 3; k++) {
        if (dx) p.flat(x - 1.1, x + 1.1, z + k * 1.2 - 0.3, z + k * 1.2 + 0.3, y + 0.03, C.white);
        else p.flat(x + k * 1.2 - 0.3, x + k * 1.2 + 0.3, z - 1.1, z + 1.1, y + 0.03, C.white);
      }
    }
  }

  yield 0.4;

  // ---- A pavement along the outside of the city's edge, too ----
  const verge = (x0: number, x1: number, z0: number, z1: number) => {
    if (river((x0 + x1) / 2, (z0 + z1) / 2) < 5) return;
    p.box(x0, x1, ground - 0.3, ground + KERB_Y, z0, z1, C.kerb);
  };
  const inBlock = (x: number, z: number) => plan.blocks.some((b) => x > b.x0 - 1 && x < b.x1 + 1 && z > b.z0 - 1 && z < b.z1 + 1);
  const W = 1.8; // how wide it is
  for (const { line, way } of plan.pieces) {
    const from = line[0], to = line[line.length - 1];
    const length = Math.hypot(to.x - from.x, to.z - from.z);
    const steps = Math.max(1, Math.round((length - STREET_HALF * 2) / 6));
    for (const s of [-1, 1]) {
      for (let i = 0; i < steps; i++) {
        const a = STREET_HALF + ((length - STREET_HALF * 2) * i) / steps, b = STREET_HALF + ((length - STREET_HALF * 2) * (i + 1)) / steps;
        const near = s * STREET_HALF, out = s * (STREET_HALF + W);
        if (way === 'avenue') {
          if (!inBlock(from.x + out, from.z + (a + b) / 2)) verge(from.x + Math.min(near, out), from.x + Math.max(near, out), from.z + a, from.z + b);
        } else {
          const t = (a + b) / 2 / length, z = from.z + (to.z - from.z) * t, dir = Math.sign(to.x - from.x);
          if (!inBlock(from.x + (to.x - from.x) * t, z + out)) {
            verge(Math.min(from.x + dir * a, from.x + dir * b), Math.max(from.x + dir * a, from.x + dir * b), z + Math.min(near, out), z + Math.max(near, out));
          }
        }
      }
    }
  }
  yield 0.5;
  // (and across the corners that nothing leads out of)
  for (const c of plan.corners) {
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const x = c.x + dx * (STREET_HALF + W / 2), z = c.z + dz * (STREET_HALF + W / 2);
      if ((dx && c.crossing) || onStreet(plan, x + dx * 3, z + dz * 3)) continue;
      const hx = dx ? W / 2 : STREET_HALF, hz = dz ? W / 2 : STREET_HALF;
      verge(x - hx, x + hx, z - hz, z + hz);
    }
  }

  // ---- Blocks ----
  for (const b of plan.blocks) {
    yield 0.7;
    const top = ground + KERB_Y;
    const slab = (x0: number, x1: number, z0: number, z1: number, colour: THREE.Color) => {
      p.box(x0, x1, ground - 1.2, top, z0, z1, C.kerb); // (its sides go down into the ground, or the river bank)
      p.flat(x0 + 0.3, x1 - 0.3, z0 + 0.3, z1 - 0.3, top + 0.02, colour);
    };
    if (b.kind !== 'park') slab(b.x0, b.x1, b.z0, b.z1, C.pavement);
    else {
      // A pavement around the edge, the real ground inside, two paths and some trees
      slab(b.x0, b.x1, b.z0, b.z0 + PAVEMENT, C.pavement);
      slab(b.x0, b.x1, b.z1 - PAVEMENT, b.z1, C.pavement);
      slab(b.x0, b.x0 + PAVEMENT, b.z0 + PAVEMENT, b.z1 - PAVEMENT, C.pavement);
      slab(b.x1 - PAVEMENT, b.x1, b.z0 + PAVEMENT, b.z1 - PAVEMENT, C.pavement);
      const mx = (b.x0 + b.x1) / 2, mz = (b.z0 + b.z1) / 2;
      p.flat(mx - 1, mx + 1, b.z0 + PAVEMENT, b.z1 - PAVEMENT, ground + 0.06, C.path);
      p.flat(b.x0 + PAVEMENT, b.x1 - PAVEMENT, mz - 1, mz + 1, ground + 0.07, C.path);
      const area = (b.x1 - b.x0) * (b.z1 - b.z0);
      for (let i = 0; i < area / 95; i++) {
        const x = b.x0 + 5 + random() * (b.x1 - b.x0 - 10), z = b.z0 + 5 + random() * (b.z1 - b.z0 - 10);
        if (Math.abs(x - mx) > 2.4 && Math.abs(z - mz) > 2.4) p.tree(x, ground, z, 4 + random() * 3.5, C.fir, C.trunk);
      }
    }
    if (b.kind === 'parking') {
      // Asphalt with rows of bays (front to front), about half of them taken
      const x0 = b.x0 + PAVEMENT, x1 = b.x1 - PAVEMENT, z0 = b.z0 + PAVEMENT, z1 = b.z1 - PAVEMENT;
      p.flat(x0, x1, z0, z1, top + 0.05, C.lot);
      for (let row = z0 + 3; row < z1 - 3; row += 8.6) {
        for (let x = x0 + 2; x <= x1 - 2; x += 2.8) {
          p.flat(x - 0.06, x + 0.06, row - 2.4, row + 2.4, top + 0.08, C.white);
          if (x + 2.8 <= x1 - 2 && random() < 0.5) parkedCar(x + 1.4, row, 'z', top + 0.05);
        }
      }
    }
    // Trees in planters along the kerb by the railway and downtown
    if (b.kind === 'offices' || b.kind === 'towers') {
      for (let z = b.z0 + 7; z < b.z1 - 5; z += 11) {
        for (const x of [b.x0 + 1.2, b.x1 - 1.2]) {
          p.box(x - 0.6, x + 0.6, top, top + 0.4, z - 0.6, z + 0.6, C.concrete);
          p.tree(x, top + 0.3, z, 3 + random(), C.fir, C.trunk);
        }
      }
    }
  }
}

/** Is there a street here? */
function onStreet(plan: CityPlan, x: number, z: number): boolean {
  return plan.pieces.some(({ line, way }) => {
    const a = line[0], b = line[line.length - 1];
    if (way === 'avenue') return Math.abs(x - a.x) < STREET_HALF && z > Math.min(a.z, b.z) && z < Math.max(a.z, b.z);
    return Math.abs(z - (a.z + b.z) / 2) < STREET_HALF && x > Math.min(a.x, b.x) && x < Math.max(a.x, b.x);
  });
}

/** Low concrete bridges wherever an avenue (running along z) meets the water */
function bridges(p: Paint, x: number, z0: number, z1: number, y: number, river: (x: number, z: number) => number): void {
  let from: number | null = null;
  const wet = (z: number) => Math.min(river(x - STREET_HALF, z), river(x, z), river(x + STREET_HALF, z)) < 3;
  for (let z = z0; z <= z1; z += 1) {
    if (wet(z) && from === null) from = z;
    if (from !== null && (!wet(z) || z + 1 > z1)) {
      const w = STREET_HALF + 0.9;
      for (const s of [-1, 1]) {
        const a = x + s * STREET_HALF, b = x + s * w;
        p.box(Math.min(a, b), Math.max(a, b), y - 0.75, y + 0.95, from - 2, z + 2, C.concrete); // side walls
      }
      p.flat(x - w, x + w, from - 2, z + 2, y - 0.04, C.concrete);
      for (let q = from + 5; q < z - 3; q += 8) p.box(x - w + 0.4, x + w - 0.4, y - 2.4, y - 0.1, q - 0.5, q + 0.5, C.concrete); // piers
      from = null;
    }
  }
}

/** Something to put up on a block (metres; x, z = its middle) */
export interface Building {
  x: number; z: number;
  /** Across the railway, up, and along it */
  w: number; h: number; d: number;
  /** Number of a facade colour */
  facade: number;
  antenna: boolean;
}

/** What stands on every block: rows of buildings facing the streets, tallest downtown */
export function cityBuildings(plan: CityPlan, random: () => number): Building[] {
  const out: Building[] = [];
  for (const b of plan.blocks) out.push(...blockBuildings(b, random));
  return out;
}

function blockBuildings(b: CityBlock, random: () => number): Building[] {
  if (b.kind === 'park' || b.kind === 'parking') return [];
  const out: Building[] = [];
  const x0 = b.x0 + PAVEMENT, x1 = b.x1 - PAVEMENT, z0 = b.z0 + PAVEMENT, z1 = b.z1 - PAVEMENT;
  // Lots: two deep across the block, each about 17 m of street front
  const across = 2, along = Math.max(1, Math.round((z1 - z0) / 17));
  const lotX = (x1 - x0) / across, lotZ = (z1 - z0) / along;
  for (let i = 0; i < across; i++) {
    for (let j = 0; j < along; j++) {
      const r = random();
      if (b.kind === 'shops' && r < 0.16) continue; // an empty lot
      let h: number, inset: number;
      if (b.kind === 'towers' && r < 0.6) {
        h = 26 + 58 * b.downtown * (0.25 + 0.75 * random());
        inset = 1.5 + random() * 2.5;
      } else if (b.kind === 'shops') {
        h = 6 + random() * 6.5;
        inset = 0.3 + random() * 0.8;
      } else {
        h = 12 + (8 + 16 * b.downtown) * random();
        inset = 0.4 + random() * 1.2;
      }
      // (its street side stands on the pavement's edge; the gap is behind and beside it)
      const w = lotX - inset * 2, d = lotZ - inset * 1.4;
      out.push({
        x: x0 + (i + 0.5) * lotX + (i === 0 ? -1 : 1) * inset * 0.8, z: z0 + (j + 0.5) * lotZ,
        w, h, d, facade: Math.floor(random() * 6), antenna: h > 45 && random() < 0.4,
      });
    }
  }
  return out;
}
