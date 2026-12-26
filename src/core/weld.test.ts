/** Tests for storing shared corners once: the triangles must stay exactly the same */

import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { weld } from './weld';
import { buildRidgelines } from '../world/Ridgelines';

/** The numbers of every corner of every triangle, in the order they're drawn */
function corners(geo: THREE.BufferGeometry, name: string): number[] {
  const a = geo.getAttribute(name), out: number[] = [];
  const n = geo.index?.count ?? a.count;
  for (let i = 0; i < n; i++) for (let c = 0; c < a.itemSize; c++) out.push(a.array[(geo.index ? geo.index.getX(i) : i) * a.itemSize + c]);
  return out;
}

describe('welding corners', () => {
  it('keeps every triangle exactly as it was, with fewer corners', () => {
    const geo = new THREE.SphereGeometry(5, 40, 30).toNonIndexed();
    geo.setAttribute('color', new THREE.BufferAttribute(geo.getAttribute('position').array.slice().map(Math.fround), 3));
    const before = ['position', 'normal', 'uv', 'color'].map((n) => corners(geo, n)), count = geo.getAttribute('position').count;
    weld(geo);
    expect(['position', 'normal', 'uv', 'color'].map((n) => corners(geo, n))).toEqual(before);
    expect(geo.getAttribute('position').count).toBeLessThan(count / 4);
  });

  it('never joins corners that differ in anything at all', () => {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute([1, 2, 3, 1, 2, 3, 1, 2, 3.0000002], 3));
    geo.setAttribute('color', new THREE.Float32BufferAttribute([1, 0, 0, 1, 0.5, 0, 1, 0, 0], 3));
    weld(geo);
    expect(geo.getAttribute('position').count).toBe(3);
  });

  it('leaves a geometry that already has an index alone', () => {
    const geo = new THREE.BoxGeometry(), index = geo.index;
    expect(weld(geo).index).toBe(index);
  });

  it('the hills are stored without repeats', () => {
    for (const snow of [0, 1]) {
      const hills = buildRidgelines({
        centre: () => 0, rightSign: 1, zStart: 0, zEnd: 600, region: 'mountain', scale: 1, snow, seed: 5,
      } as unknown as Parameters<typeof buildRidgelines>[0])!;
      const { index, attributes } = hills.geometry;
      expect(index).not.toBeNull();
      expect(attributes.position.count).toBeLessThan(index!.count / 2);
      expect(attributes.normal).toBeUndefined(); // (flat shading doesn't read them)
      expect((hills.material as THREE.MeshLambertMaterial).flatShading).toBe(true);
    }
  });
});
