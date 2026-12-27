/** Tests for the shader warm-up: everything the scene needs gets compiled, once, and nothing is left changed */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { drawOnce, shaderTargets, warmUpShaders } from './shaderWarmUp';
import { separateShadowMaterials } from './shadowDepth';

beforeEach(() => {
  vi.stubGlobal('document', { visibilityState: 'visible' });
  vi.stubGlobal('requestAnimationFrame', (f: () => void) => { queueMicrotask(f); return 1; });
});
afterEach(() => vi.unstubAllGlobals());

const box = () => new THREE.BoxGeometry();

function scene() {
  const s = new THREE.Scene();
  s.fog = new THREE.Fog(0xffffff);
  const steel = new THREE.MeshStandardMaterial(), leaf = new THREE.MeshLambertMaterial({ side: THREE.DoubleSide });
  const a = new THREE.Mesh(box(), steel), b = new THREE.Mesh(box(), steel), c = new THREE.Mesh(box(), leaf);
  const copies = new THREE.InstancedMesh(box(), steel, 3);
  for (const o of [a, b, c, copies]) o.castShadow = true;
  b.visible = false;
  copies.count = 0;
  s.add(a, b, c, copies);
  separateShadowMaterials(s);
  return { s, a, b, c, copies, steel, leaf };
}

const isDepth = (o: THREE.Object3D) => ((o as THREE.Mesh).material as THREE.Material).type === 'MeshDepthMaterial';

describe('shader warm-up', () => {
  it('lists every material once per kind of object, and the shadow materials too', () => {
    const { s } = scene();
    const targets = shaderTargets(s, new THREE.PerspectiveCamera());
    const seen = targets.filter((t) => !isDepth(t.object));
    expect(seen).toHaveLength(3); // steel, steel on copies, leaf (a and b need the same shader)
    const shadows = targets.filter((t) => isDepth(t.object));
    expect(shadows.length).toBeGreaterThanOrEqual(3); // one-sided, two-sided, copies
    // Three.js draws the back of one-sided things into the shadow map
    expect(new Set(shadows.map((t) => t.shadowSide))).toEqual(new Set([THREE.BackSide, THREE.DoubleSide]));
  });

  it('compiles shadows without fog, everything into the right target, and stops when it is no longer wanted', async () => {
    const { s } = scene();
    const target = {} as THREE.WebGLRenderTarget;
    const calls: { fog: boolean; depth: boolean }[] = [];
    let current: unknown = null, ready = false, read = 0;
    const renderer = {
      info: { programs: [{ isReady: () => ready, getUniforms: () => { read++; }, getAttributes: () => {} }] },
      getRenderTarget: () => current, setRenderTarget: (t: unknown) => { current = t; }, initTexture: () => {},
      compile: (one: THREE.Object3D, _c: THREE.Camera, in_: THREE.Scene) => {
        expect(current).toBe(target);
        one.traverse((o) => calls.push({ fog: !!in_.fog, depth: isDepth(o) }));
        setTimeout(() => { ready = true; }, 15);
      },
    } as unknown as THREE.WebGLRenderer;
    await warmUpShaders(renderer, s, new THREE.PerspectiveCamera(), target, () => true);
    expect(calls.length).toBeGreaterThanOrEqual(6);
    expect(calls.every((c) => c.fog === !c.depth)).toBe(true);
    expect(read).toBe(1);        // (only read back once it was ready)
    expect(current).toBe(null);  // (what was being drawn to before)
    calls.length = 0;
    vi.spyOn(performance, 'now').mockImplementation((() => { let t = 0; return () => (t += 100); })());
    await warmUpShaders(renderer, s, new THREE.PerspectiveCamera(), target, () => false);
    expect(calls).toHaveLength(1);
    vi.restoreAllMocks();
  });

  it('compiles the full-screen steps into their own targets, with no lights or fog', async () => {
    const quad = new THREE.Mesh(box(), new THREE.MeshBasicMaterial());
    let current: unknown = 'picture';
    const seen: [unknown, unknown, number][] = [];
    const renderer = {
      info: { programs: [] }, getRenderTarget: () => current, setRenderTarget: (t: unknown) => { current = t; }, initTexture: () => {},
      compile: (one: THREE.Object3D, _c: THREE.Camera, in_: THREE.Scene) => one.traverse((o) => { if (o === quad) seen.push([current, in_.fog, in_.children.length]); }),
    } as unknown as THREE.WebGLRenderer;
    await warmUpShaders(renderer, new THREE.Scene(), new THREE.PerspectiveCamera(), {} as THREE.WebGLRenderTarget, () => true, [{ object: quad, target: null }]);
    expect(seen).toEqual([[null, null, 0]]);
    expect(current).toBe('picture');
  });

  it('draws everything once, also what is hidden or empty, and puts it all back', async () => {
    const { s, a, b, c, copies } = scene();
    const big = [0, 1, 2].map(() => {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(1.5e6), 3));
      const m = new THREE.Mesh(geo, new THREE.MeshBasicMaterial());
      s.add(m);
      return m;
    });
    const state = () => { const l: unknown[] = []; s.traverse((o) => l.push(o.visible, o.layers.mask, o.frustumCulled, (o as THREE.InstancedMesh).count)); return l; };
    const before = state();
    const drawn = new Map<THREE.Object3D, number>();
    const camera = new THREE.PerspectiveCamera();
    let draws = 0;
    await drawOnce(s, () => {
      draws++;
      s.traverseVisible((o) => {
        if (!(o as THREE.Mesh).isMesh || !o.layers.test(camera.layers) || o.frustumCulled || (o as THREE.InstancedMesh).count === 0) return;
        drawn.set(o, (drawn.get(o) ?? 0) + 1);
      });
    }, () => true);
    expect(state()).toEqual(before);
    for (const o of [a, b, c, copies, ...big]) expect(drawn.get(o)).toBe(1);
    expect(draws).toBeGreaterThan(1); // (6 MB each: not in one go)
  });
});
