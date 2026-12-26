/**
 * weld.ts - Store corners that several triangles share only once.
 *
 * WHY: the easy way to build a mesh is to write down three corners for every
 * triangle. But neighbours share corners, so most are stored (and worked out
 * by the graphics card) up to six times. With an "index" each corner is
 * stored once, and the triangles just say which corners they use.
 *
 * Only corners that are the same in every bit are joined, so not a single
 * pixel of the picture changes.
 */

import * as THREE from 'three';

/**
 * Turn a geometry without an index into one with. All its data must be
 * 32-bit floats (positions, colours...).
 */
export function weld(geo: THREE.BufferGeometry): THREE.BufferGeometry {
  if (geo.index) return geo;
  const parts = Object.values(geo.attributes) as THREE.BufferAttribute[];
  const count = geo.getAttribute('position').count;
  // (compared as whole numbers: the bits themselves, so 0 and -0 stay apart)
  const bits = parts.map((a) => new Int32Array(a.array.buffer, a.array.byteOffset, a.array.length));
  const sizes = parts.map((a) => a.itemSize);

  const same = (a: number, b: number) => {
    for (let p = 0; p < bits.length; p++) {
      for (let c = 0, n = sizes[p]; c < n; c++) if (bits[p][a * n + c] !== bits[p][b * n + c]) return false;
    }
    return true;
  };

  // A lookup table (a "hash table"): a corner's bits, scrambled into one
  // number, say where in the table to look for a corner like it
  let size = 1024;
  while (size < count * 2) size *= 2;
  const table = new Int32Array(size).fill(-1); // → the first corner that looked like this
  const place = new Uint32Array(count);        // that corner's new number
  const kept = new Uint32Array(count);
  const index = new Uint32Array(count);
  let n = 0;
  for (let i = 0; i < count; i++) {
    let h = 17;
    for (let p = 0; p < bits.length; p++) {
      for (let c = 0, s = sizes[p]; c < s; c++) { h = Math.imul(h ^ bits[p][i * s + c], 0x01000193); h ^= h >>> 15; }
    }
    let at = h & (size - 1);
    while (table[at] >= 0 && !same(table[at], i)) at = (at + 1) & (size - 1);
    if (table[at] < 0) { table[at] = i; place[i] = n; kept[n++] = i; }
    index[i] = place[table[at]];
  }

  const names = Object.keys(geo.attributes);
  parts.forEach((a, p) => {
    const s = a.itemSize, out = new Float32Array(n * s);
    for (let i = 0; i < n; i++) for (let c = 0; c < s; c++) out[i * s + c] = a.array[kept[i] * s + c];
    geo.setAttribute(names[p], new THREE.BufferAttribute(out, s));
  });
  geo.setIndex(new THREE.BufferAttribute(n < 65536 ? new Uint16Array(index) : index, 1));
  return geo;
}
