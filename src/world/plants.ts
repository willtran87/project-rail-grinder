/**
 * plants - Shapes and colours for the scenery: grass, flowers, bushes,
 * trees and rocks.
 *
 * Environment decides WHERE things grow; this file decides what they LOOK
 * like. Two tricks do most of the work:
 *
 *   painted shading   every shape has light tops and dark undersides painted
 *                     into its vertices. A bush then looks round and rooted
 *                     to the ground even in flat light, for free.
 *   one draw call     all bushes (or all pines, …) are one InstancedMesh, and
 *                     each one gets its own colour from the route's palette.
 *
 * On snowy routes the paint changes: tops are white and the plant's own
 * colour only shows underneath, like real snow lying on branches.
 */

import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { SEASON_LOOK, type Season } from './Seasons';
import type { Region } from '../types/rail';

export interface PlantLook {
  /** Grass blade colours (each tuft picks one) */
  grass: number[];
  /** How thickly the grass grows: 1 = open grassland */
  grassAmount: number;
  /** Average blade height (m) */
  grassHeight: number;
  /** Wildflower colours ([] = none) */
  flowers: number[];
  bush: number[];
  bushAmount: number;
  pine: number[];
  /** Summer leaves (other seasons use Seasons.ts) */
  leaf: number[];
  rock: number[];
}

const LOOKS: Record<Region, PlantLook> = {
  prairie: {
    grass: [0xd9bc62, 0xc9a94e, 0xe6cd80, 0xb0a04c, 0x9a9c4a], grassAmount: 1, grassHeight: 0.62,
    flowers: [0xf6d13c, 0xffffff, 0xe8743c], bush: [0x7f8a3e, 0x96944a, 0x6b7d3a], bushAmount: 0.5,
    pine: [0x47703c], leaf: [0x6f9a3c, 0x86a544, 0x5d8a3a], rock: [0xa89a86, 0x938878],
  },
  mountain: {
    grass: [0x8fae58, 0xa8b868, 0x74994e], grassAmount: 0.6, grassHeight: 0.42,
    flowers: [0x8a7ae0, 0xf4f0ff, 0xf2c84a], bush: [0x5d8a48, 0x6f9650], bushAmount: 0.5,
    pine: [0x2f6a48, 0x3a7850, 0x28593f], leaf: [0x7aa348, 0xa8b050], rock: [0x9298a4, 0xa6a8ae, 0x7f8694],
  },
  city: {
    grass: [0x93a052, 0xb0ac62, 0x7d8f4a], grassAmount: 0.5, grassHeight: 0.4,
    flowers: [0xf6d13c, 0xffffff], bush: [0x64854a, 0x7a9150], bushAmount: 0.45,
    pine: [0x44704a], leaf: [0x6d9a4a, 0x82a552, 0x5c8646], rock: [0x9c9890, 0x86827c, 0xb0a698],
  },
  coast: {
    grass: [0xc2bd70, 0xa2b35c, 0xd8ce8c], grassAmount: 0.8, grassHeight: 0.6,
    flowers: [0xff9a3c, 0xff7a5a, 0xf8e060], bush: [0x7c9a54, 0x93a866, 0x688a50], bushAmount: 0.7,
    pine: [0x4a7a4c], leaf: [0x7f9e50, 0x6a8f4c], rock: [0xb3a48c, 0x9c9084],
  },
  desert: {
    grass: [0xdcb878, 0xc8a066, 0xb8a070], grassAmount: 0.3, grassHeight: 0.4,
    flowers: [0xffd24a, 0xf07aa0], bush: [0x9aa07a, 0xaaa47c, 0x86946c], bushAmount: 0.8,
    pine: [0x5f7a4c], leaf: [0x8c9a58], rock: [0xc98a62, 0xb67552, 0xd8a47c],
  },
  forest: {
    grass: [0x6f9a4a, 0x86ac56, 0x5a8644], grassAmount: 0.9, grassHeight: 0.5,
    flowers: [0xffffff, 0xd878c0], bush: [0x47783e, 0x5b8a48, 0x3c6c40], bushAmount: 1.1,
    pine: [0x2f6844, 0x3b7649, 0x265a40], leaf: [0x6c9c42, 0x86aa4c], rock: [0x8c918c, 0x7a827c],
  },
  appalachia: {
    grass: [0x90a852, 0xaeb666, 0x748f48], grassAmount: 0.8, grassHeight: 0.5,
    flowers: [0xffffff, 0xe884b0, 0xb090e8], bush: [0x5f8844, 0x779450, 0x4f7a40], bushAmount: 0.9,
    pine: [0x3a6c46, 0x47784c], leaf: [0x5f9040, 0x77a048, 0x8caa4e], rock: [0x958f84, 0x807c74],
  },
};

const SNOW = new THREE.Color(0xf4f8ff);

/** The colours of this route at this time of year */
export function plantLook(region: Region | null, season: Season): PlantLook {
  const look = LOOKS[region ?? 'forest'];
  if (season === 'summer') return look;
  const s = SEASON_LOOK[season];
  const tint = new THREE.Color(s.grass);
  // The desert hardly changes through the year; everywhere else follows it
  const k = s.grassAmount * (region === 'desert' ? 0.25 : 0.85);
  const shift = (list: number[], amount: number) =>
    list.map((hex) => new THREE.Color(hex).lerp(tint, amount).getHex());
  return {
    ...look,
    grass: shift(look.grass, k),
    bush: shift(look.bush, k * 0.8),
    leaf: s.canopy,
    flowers: season === 'spring' ? look.flowers : season === 'autumn' ? look.flowers.slice(0, 1) : [],
  };
}

/** Write a colour for every vertex, worked out from its position */
function paint(geo: THREE.BufferGeometry, colour: (x: number, y: number, z: number, out: THREE.Color) => void): void {
  const pos = geo.getAttribute('position');
  const col = new Float32Array(pos.count * 3);
  const c = new THREE.Color();
  for (let i = 0; i < pos.count; i++) {
    colour(pos.getX(i), pos.getY(i), pos.getZ(i), c);
    col[i * 3] = c.r; col[i * 3 + 1] = c.g; col[i * 3 + 2] = c.b;
  }
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
}

const smooth = (a: number, b: number, x: number) => {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/** Merge parts into one shape and free them */
function join(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const flat = parts.map((p) => {
    const g = p.index ? p.toNonIndexed() : p;
    g.deleteAttribute('uv');
    return g;
  });
  const out = mergeGeometries(flat, false)!;
  for (const p of [...parts, ...flat]) p.dispose();
  return out;
}

/**
 * A tuft of grass: thin pointed blades fanning out from one root, dark at
 * the ground and light at the tips. 1 m tall: scale it to size.
 * Every blade is there twice, facing both ways. (A two-sided material would
 * flip the light on the back faces and turn half the blades black.)
 */
export function grassGeometry(blades = 7): THREE.BufferGeometry {
  const pos: number[] = [], nor: number[] = [], col: number[] = [];
  for (let b = 0; b < blades; b++) {
    const a = (b / blades) * Math.PI * 2 * 2 + 0.4;   // twice round, so neighbours differ
    const lean = 0.12 + (b % 4) * 0.12;
    const h = 1 - (b % 3) * 0.22;
    const w = 0.05;
    const dx = Math.cos(a), dz = Math.sin(a);
    const root = 0.04 + (b % 3) * 0.05;
    const l = [-dz * w + dx * root, 0, dx * w + dz * root];
    const r = [dz * w + dx * root, 0, -dx * w + dz * root];
    const tip = [dx * lean, h, dz * lean];
    const shade = 0.94 + (b % 2) * 0.12;
    for (const tri of [[l, r, tip], [r, l, tip]]) {
      for (const p of tri) {
        pos.push(...p);
        nor.push(0, 1, 0); // straight up, so a tuft is lit exactly like the ground it grows from
        const v = (p === tip ? 1.2 : 0.66) * shade;
        col.push(v, v, v);
      }
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  return g;
}

/** Three little flower heads at different heights (stems are lost in the grass) */
export function flowerGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  for (const [x, y, z, r] of [[0, 0.42, 0, 0.075], [0.16, 0.3, 0.08, 0.06], [-0.1, 0.34, 0.15, 0.065]]) {
    parts.push(new THREE.OctahedronGeometry(r, 0).scale(1, 0.6, 1).translate(x, y, z));
  }
  const g = join(parts);
  paint(g, (_x, _y, _z, c) => c.setRGB(1, 1, 1));
  return g;
}

/** Lumps heaped together: a bush, or the leaves of a tree */
function heap(lumps: number[][], detail: number, floor: number, top: number, snow: number, own: THREE.Color): THREE.BufferGeometry {
  const g = join(lumps.map(([x, y, z, r, squash]) =>
    new THREE.IcosahedronGeometry(r, detail).rotateY(x * 7 + z * 3).scale(1, squash, 1).translate(x, y, z)));
  paint(g, (_x, y, _z, c) => {
    const k = smooth(floor, top, y);
    if (snow > 0) c.copy(own).multiplyScalar(0.7 + 0.3 * k).lerp(SNOW, smooth(0.25, 0.75, k) * snow);
    else c.setScalar(0.58 + 0.56 * k);
  });
  return g;
}

/** A low bush, about 1.4 m wide and 0.8 m tall, sitting on y = 0 */
export function bushGeometry(snow: number, own: THREE.Color): THREE.BufferGeometry {
  return heap([
    [0, 0.34, 0, 0.5, 0.85], [0.42, 0.22, 0.1, 0.36, 0.8], [-0.38, 0.24, -0.12, 0.38, 0.8],
    [0.05, 0.2, 0.4, 0.33, 0.8], [-0.08, 0.2, -0.42, 0.3, 0.8],
  ], 1, -0.05, 0.75, snow, own);
}

/** A broadleaf crown, centred on y = 0, about 2.4 m across */
export function crownGeometry(snow: number, own: THREE.Color): THREE.BufferGeometry {
  return heap([
    [0, 0.12, 0, 0.92, 0.9], [0.62, -0.12, 0.2, 0.62, 0.85], [-0.58, -0.08, -0.22, 0.66, 0.85],
    [0.1, -0.14, -0.64, 0.58, 0.85], [-0.14, -0.05, 0.62, 0.6, 0.85], [0.2, 0.62, 0.05, 0.56, 0.85],
  ], 1, -0.7, 1.0, snow, own);
}

/** A leafless winter crown: branches fanning up and out, centred like crownGeometry */
export function bareCrownGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const up = new THREE.Vector3(0, 1, 0);
  const branch = (from: THREE.Vector3, dir: THREE.Vector3, len: number, r: number) => {
    const g = new THREE.ConeGeometry(r, len, 4, 1, true).translate(0, len / 2, 0);
    g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(up, dir.clone().normalize()));
    parts.push(g.translate(from.x, from.y, from.z));
  };
  for (let i = 0; i < 7; i++) {
    const a = (i / 7) * Math.PI * 2 + (i % 2) * 0.4;
    const out = i === 6 ? 0.08 : 0.55 + (i % 3) * 0.2;
    const from = new THREE.Vector3(0, -0.9 + (i % 3) * 0.22, 0);
    const dir = new THREE.Vector3(Math.cos(a) * out, 1, Math.sin(a) * out).normalize();
    const len = 1.35 + (i % 3) * 0.25;
    branch(from, dir, len, 0.075);
    // Two twigs off each branch
    for (const [t, turn] of [[0.45, 0.8], [0.65, -0.9]]) {
      const at = from.clone().addScaledVector(dir, len * t);
      branch(at, dir.clone().applyAxisAngle(up, turn).add(new THREE.Vector3(Math.cos(a + turn) * 0.5, 0.1, Math.sin(a + turn) * 0.5)), len * 0.45, 0.04);
    }
  }
  const g = join(parts);
  paint(g, (_x, y, _z, c) => c.setScalar(0.8 + 0.3 * smooth(-1, 1, y)));
  return g;
}

/**
 * A fir: four skirts of branches, each lighter at its drooping hem and dark
 * where it disappears under the skirt above. 1 wide (radius) × 2.6 tall,
 * standing on y = -1.
 */
export function pineGeometry(snow: number, own: THREE.Color): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const tiers = [[1, 0.95, -1], [0.82, 0.9, -0.46], [0.6, 0.85, 0.08], [0.38, 0.95, 0.62]];
  tiers.forEach(([r, h, y], i) => {
    const g = new THREE.ConeGeometry(r, h, 8, 1, true).rotateY(i * 0.5).translate(0, y + h / 2, 0).toNonIndexed();
    paint(g, (_x, vy, _z, c) => {
      const k = (vy - y) / h;                     // 0 at the hem, 1 at the point
      const last = i === tiers.length - 1;
      if (snow > 0) c.copy(own).multiplyScalar(0.75).lerp(SNOW, (k > 0.5 ? 0.95 : 0.12) * snow);
      else c.setScalar((k < 0.5 ? 1.02 : last ? 1.2 : 0.6) * (0.86 + i * 0.07));
    });
    parts.push(g);
  });
  return join(parts);
}

/** A boulder about 1 m across, a third of it below y = 0 so it looks settled in */
export function rockGeometry(snow: number, own: THREE.Color): THREE.BufferGeometry {
  const g = join([
    new THREE.IcosahedronGeometry(0.5, 0).scale(1.15, 0.8, 0.95).rotateY(0.4).translate(0, 0.14, 0),
    new THREE.IcosahedronGeometry(0.28, 0).scale(1.1, 0.8, 1).rotateY(1.7).translate(0.46, 0.04, 0.2),
  ]);
  paint(g, (_x, y, _z, c) => {
    const k = smooth(-0.1, 0.5, y);
    if (snow > 0) c.copy(own).multiplyScalar(0.8 + 0.2 * k).lerp(SNOW, smooth(0.4, 0.8, k) * snow);
    else c.setScalar(0.66 + 0.44 * k);
  });
  return g;
}

/** The matching material: soft shading, painted vertices, a colour per plant */
export function plantMaterial(flat: boolean, sway: boolean, room: number): THREE.MeshLambertMaterial {
  const m = new THREE.MeshLambertMaterial({
    vertexColors: true, flatShading: flat,
  });
  if (sway) m.userData.sway = true; // Environment adds the wind (see Atmos.applyWindSway)
  m.userData.room = room; // metres it keeps clear of the camera (see Atmos.applyMakeRoom)
  return m;
}

/**
 * Build one InstancedMesh from a list of places, each tinted with a colour
 * from `palette` and nudged a little lighter or darker so no two match.
 * On snowy routes the colour is already in the paint, so the tint is near white.
 */
export function plantField(
  geo: THREE.BufferGeometry, mat: THREE.Material, places: THREE.Matrix4[], palette: number[],
  snow: number, random: () => number,
): THREE.InstancedMesh | null {
  if (!places.length || !palette.length) { geo.dispose(); mat.dispose(); return null; }
  const inst = new THREE.InstancedMesh(geo, mat, places.length);
  const colours = palette.map((hex) => new THREE.Color(hex));
  const white = new THREE.Color(1, 1, 1);
  const c = new THREE.Color();
  places.forEach((m, i) => {
    inst.setMatrixAt(i, m);
    c.copy(colours[Math.floor(random() * colours.length) % colours.length]).lerp(white, snow > 0 ? 1 : 0);
    inst.setColorAt(i, c.multiplyScalar(0.88 + random() * 0.24));
  });
  inst.instanceMatrix.needsUpdate = true;
  if (inst.instanceColor) inst.instanceColor.needsUpdate = true;
  inst.computeBoundingSphere();
  return inst;
}
