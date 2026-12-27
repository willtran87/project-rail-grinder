/**
 * cityPlan - Where the city's streets and blocks go (Chicago route).
 *
 * The city stands to the right of the railway on a street grid, square to the
 * map like the real Chicago's. The line winds a little; the grid doesn't.
 *
 *   avenues   run along the railway's general direction, STREET_GAP_X apart
 *   streets   run across it. The level crossings' roads ARE two of the
 *             streets: the spacing is chosen so that they fall on the grid
 *   blocks    fill the squares in between, wherever there's room beside the
 *             railway. A river cuts them back to its banks
 *
 * This file only decides the layout (pure maths, no Three.js, so it can be
 * unit-tested). CityStreets builds it.
 *
 * Coordinates are the world's x and z. `side` is +1 if the railway's right
 * hand is toward +x.
 */

/** Distance between avenues (m) */
export const STREET_GAP_X = 62;
/** Roughly the distance between streets (m): stretched to meet the crossings */
const STREET_GAP_Z = 60;
/** Half the width of a street, kerb to kerb (m) */
export const STREET_HALF = 4.6;
/** Columns of blocks, counted away from the railway */
const COLUMNS = 4;
/** No block comes closer to the railway than this (m) */
export const TRACK_CLEAR = 56;
/** Blocks stop this far short of the water (m): there's a path along the river */
export const BANK_CLEAR = 6;
/** A block cut back by the river to less than this isn't worth building on (m) */
const SMALLEST = 15;

export type BlockKind = 'towers' | 'offices' | 'shops' | 'park' | 'parking';

/** One city block, kerb to kerb (metres, world coordinates; x0 < x1, z0 < z1) */
export interface CityBlock {
  x0: number; x1: number; z0: number; z1: number;
  /** Column and row on the grid */
  col: number; row: number;
  kind: BlockKind;
  /** 0 = the edge of town .. 1 = right downtown */
  downtown: number;
}

/** A stretch of street between two corners */
export interface StreetPiece {
  /** Points along its centre line, corner to corner */
  line: { x: number; z: number }[];
  /** 'avenue' runs along the railway, 'street' across it */
  way: 'avenue' | 'street';
  /** A crossing's road runs along it (and paints its own centre line) */
  road: boolean;
}

export interface CityPlan {
  blocks: CityBlock[];
  pieces: StreetPiece[];
  /** Corners where streets meet, by grid line: where they are, and how many streets meet there */
  corners: { col: number; row: number; x: number; z: number; arms: number; crossing: boolean }[];
}

export interface CityOptions {
  /** The railway's centre x at a given z */
  centre: (z: number) => number;
  /** +1 if the railway's right is toward +x */
  side: 1 | -1;
  /** The stretch of railway the city stands beside (z) */
  zFrom: number;
  zTo: number;
  /** The crossings' roads: z at a given x (they ease onto the grid) */
  roads: ((x: number) => number)[];
  /** Metres to the nearest river's edge (negative = in the water) */
  river: (x: number, z: number) => number;
  random: () => number;
}

export function planCity(o: CityOptions): CityPlan {
  const { side } = o;
  // ---- The avenues: the first one stands clear of the railway's furthest reach ----
  let reach = -Infinity;
  for (let z = o.zFrom; z <= o.zTo; z += 10) reach = Math.max(reach, o.centre(z) * side);
  // (the first column only has room where the line bends 25 m or more away from there)
  const firstX = reach + TRACK_CLEAR - 25 - STREET_HALF;
  const avenueX = (col: number) => (firstX + col * STREET_GAP_X) * side;

  // ---- The streets: the crossings' roads fall on grid lines ----
  const far = avenueX(COLUMNS); // the roads run dead straight by here
  const fixed = o.roads.map((r) => r(far)).sort((a, b) => a - b);
  let gap = STREET_GAP_Z, start = (o.zFrom + o.zTo) / 2;
  if (fixed.length) start = fixed[0];
  if (fixed.length > 1) {
    const apart = fixed[1] - fixed[0];
    gap = apart / Math.max(1, Math.round(apart / STREET_GAP_Z));
  }
  const firstRow = Math.ceil((o.zFrom - start) / gap), lastRow = Math.floor((o.zTo - start) / gap);
  /** Which crossing road runs along this grid line (if any) */
  const roadOn = (row: number) => o.roads.find((r) => Math.abs(r(far) - (start + row * gap)) < 2);
  /** z of a street at x: near the railway a crossing's road is still easing onto the grid, and its neighbours give way */
  const streetZ = (row: number, x: number): number => {
    let z = start + row * gap;
    for (const r of o.roads) {
      const at = (r(far) - start) / gap;
      const share = Math.max(0, 1 - Math.abs(row - at) / 2);
      z += (r(x) - r(far)) * share;
    }
    return z;
  };

  // ---- The blocks ----
  const blocks: CityBlock[] = [];
  const middle = o.zFrom + (o.zTo - o.zFrom) * 0.52, spread = (o.zTo - o.zFrom) * 0.3;
  const built = new Set<string>(); // squares with something on them
  for (let row = firstRow; row < lastRow; row++) {
    for (let col = 0; col < COLUMNS; col++) {
      const xa = avenueX(col), xb = avenueX(col + 1);
      const x0 = Math.min(xa, xb) + STREET_HALF, x1 = Math.max(xa, xb) - STREET_HALF;
      const z0 = Math.max(streetZ(row, x0), streetZ(row, x1)) + STREET_HALF;
      const z1 = Math.min(streetZ(row + 1, x0), streetZ(row + 1, x1)) - STREET_HALF;
      // Room beside the railway?
      const near = side > 0 ? x0 : x1;
      let room = true;
      for (let z = z0 - 10; z <= z1 + 10; z += 5) if ((near - o.centre(z)) * side < TRACK_CLEAR) room = false;
      if (!room) continue;
      // Cut back by the river: keep the dry stretches
      const downtown = Math.exp(-(((z0 + z1) / 2 - middle) ** 2) / (2 * spread * spread)) * (col === 0 ? 0.55 : col === 1 ? 0.8 : 1);
      for (const [a, b] of dryStretches(x0, x1, z0, z1, o.river)) {
        blocks.push({ x0, x1, z0: a, z1: b, col, row, downtown, kind: kindOf(downtown, b - a, o.random()) });
        built.add(`${col},${row}`);
      }
    }
  }

  // ---- The streets around them (each piece once), and the corners ----
  const pieces: StreetPiece[] = [];
  const arms = new Map<string, { col: number; row: number; arms: number }>();
  const meet = (col: number, row: number) => {
    const k = `${col},${row}`;
    const c = arms.get(k) ?? { col, row, arms: 0 };
    c.arms++;
    arms.set(k, c);
  };
  const has = (col: number, row: number) => built.has(`${col},${row}`);
  /** Is this square only empty because the river takes it up, with city on both banks? Then the avenues bridge it */
  const riverRow = (col: number, row: number) => !has(col, row) && has(col, row - 1) && has(col, row + 1)
    && o.river((avenueX(col) + avenueX(col + 1)) / 2, (streetZ(row, avenueX(col)) + streetZ(row + 1, avenueX(col))) / 2) < gap / 2;
  for (let row = firstRow; row <= lastRow; row++) {
    for (let col = 0; col <= COLUMNS; col++) {
      const x = avenueX(col);
      // The avenue from this corner to the next street
      if (has(col - 1, row) || has(col, row) || riverRow(col - 1, row) || riverRow(col, row)) {
        pieces.push({ line: [{ x, z: streetZ(row, x) }, { x, z: streetZ(row + 1, x) }], way: 'avenue', road: false });
        meet(col, row); meet(col, row + 1);
      }
      // The street from this corner to the next avenue
      if (col < COLUMNS && (has(col, row - 1) || has(col, row))) {
        const line = [0, 1, 2, 3, 4, 5, 6].map((i) => {
          const px = x + ((avenueX(col + 1) - x) * i) / 6;
          return { x: px, z: streetZ(row, px) };
        });
        if (line.some((p) => o.river(p.x, p.z) < STREET_HALF + 1)) continue; // (a street can't run along in the river)
        pieces.push({ line, way: 'street', road: !!roadOn(row) });
        meet(col, row); meet(col + 1, row);
      }
    }
  }
  const corners = [...arms.values()].map((c) => {
    const x = avenueX(c.col), road = roadOn(c.row);
    return { ...c, x, z: streetZ(c.row, x), crossing: !!road };
  });
  return { blocks, pieces, corners };
}

/** The stretches of a square (z from, to) that stay clear of the river all the way across */
function dryStretches(x0: number, x1: number, z0: number, z1: number, river: (x: number, z: number) => number): [number, number][] {
  const out: [number, number][] = [];
  let from: number | null = null;
  const step = 1;
  for (let z = z0; z <= z1 + 1e-6; z += step) {
    let dry = true;
    for (let i = 0; i <= 6 && dry; i++) if (river(x0 + ((x1 - x0) * i) / 6, z) < BANK_CLEAR) dry = false;
    if (dry && from === null) from = z;
    if ((!dry || z + step > z1) && from !== null) {
      const to = dry ? z1 : z - step;
      if (to - from >= SMALLEST) out.push([from, to]);
      from = null;
    }
  }
  return out;
}

/** What gets built on a block: towers downtown, shops and parking toward the edge of town */
function kindOf(downtown: number, depth: number, r: number): BlockKind {
  if (depth < 24) return r < 0.5 ? 'park' : 'shops';
  if (r < 0.09) return 'park';
  if (downtown > 0.62) return r < 0.72 ? 'towers' : 'offices';
  if (downtown > 0.34) return r < 0.2 ? 'parking' : r < 0.75 ? 'offices' : 'shops';
  return r < 0.28 ? 'parking' : r < 0.4 ? 'park' : 'shops';
}
