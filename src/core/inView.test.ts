/**
 * Tests for drawing only what is in view: nothing that can be seen may ever be
 * left out, from any place, and most of what can't be seen must be.
 */

import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import { fitCopies, fitStrip, ViewFitter } from './inView';

/** A camera and a sun over a scene. `look` moves them there and does what happens just before a frame is drawn */
function setUp() {
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(50, 16 / 9, 0.5, 300);
  const sun = new THREE.DirectionalLight();
  sun.castShadow = true;
  Object.assign(sun.shadow.camera, { left: -35, right: 35, top: 35, bottom: -35, near: 1, far: 200 });
  scene.add(sun, sun.target);
  const fitter = new ViewFitter(scene, sun);
  const look = (z: number, turn: number) => {
    camera.position.set(-15, 5, z);
    camera.rotation.set(0, turn, 0);
    sun.target.position.set(0, 0, z);
    sun.position.set(30, 60, z + 20);
    scene.updateMatrixWorld();
    camera.updateMatrixWorld();
    (scene.onBeforeRender as (r: unknown, s: unknown, c: THREE.Camera) => void)(null, scene, camera);
  };
  const eye = () => new THREE.Frustum().setFromProjectionMatrix(new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
  const shade = () => { sun.shadow.updateMatrices(sun); return sun.shadow.getFrustum(); };
  return { scene, sun, fitter, look, eye, shade };
}

/** 2000 boxes strewn along a 1 km line; the red of a box's colour is its number */
function field(): { mesh: THREE.InstancedMesh; places: THREE.Matrix4[] } {
  const mesh = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 2, 1), new THREE.MeshBasicMaterial(), 2000);
  mesh.castShadow = true;
  const places: THREE.Matrix4[] = [];
  let seed = 7;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (let i = 0; i < 2000; i++) {
    const m = new THREE.Matrix4().makeRotationY(random() * 6).setPosition((random() - 0.5) * 100, 0, random() * 1000);
    places.push(m);
    mesh.setMatrixAt(i, m);
    mesh.setColorAt(i, new THREE.Color(i, 0, 0));
  }
  return { mesh, places };
}

/** Ask the mesh for its shadow the way Three.js does, and hand back how many copies it would draw */
function shadowCount(mesh: THREE.InstancedMesh): number {
  const hooks = mesh as unknown as { onBeforeShadow(): void; onAfterShadow(): void };
  hooks.onBeforeShadow();
  const n = mesh.count;
  hooks.onAfterShadow();
  return n;
}

const VIEWS: [number, number][] = [];
for (let i = 0; i < 40; i++) VIEWS.push([20 + i * 24, i * 0.9]);

describe('copies in view', () => {
  it('draws every copy that can be seen or casts a shadow, whole and in its own colour, and few others', () => {
    const { scene, fitter, look, eye, shade } = setUp();
    const { mesh, places } = field();
    fitCopies(mesh);
    scene.add(mesh);
    fitter.find();
    const ball = new THREE.Sphere(new THREE.Vector3(), Math.hypot(0.5, 1, 0.5));
    let drawn = 0, shaded = 0;
    for (const [z, turn] of VIEWS) {
      look(z, turn);
      const at = new Map<number, number>(); // number of the box → where it is in the list
      const m = new THREE.Matrix4(), c = new THREE.Color();
      let intact = true;
      for (let k = 0; k < mesh.count; k++) {
        mesh.getColorAt(k, c); mesh.getMatrixAt(k, m);
        at.set(c.r, k);
        intact &&= m.elements.every((e, i) => Math.abs(e - places[c.r].elements[i]) < 1e-3);
      }
      expect(intact).toBe(true);
      expect(at.size).toBe(mesh.count); // nothing twice
      const shadows = shadowCount(mesh);
      const e = eye(), s = shade();
      places.forEach((p, i) => {
        ball.center.setFromMatrixPosition(p);
        if (e.intersectsSphere(ball) && !at.has(i)) throw new Error(`box ${i} should be in the picture`);
        if (s.intersectsSphere(ball) && !(at.get(i)! < shadows)) throw new Error(`box ${i} should cast a shadow`);
      });
      drawn += mesh.count; shaded += shadows;
    }
    expect(drawn / VIEWS.length).toBeLessThan(2000 * 0.5);
    expect(shaded / VIEWS.length).toBeLessThan(2000 * 0.25);
  });

  it('only sends the list again when something new comes into view', () => {
    const { scene, fitter, look } = setUp();
    const { mesh } = field();
    fitCopies(mesh);
    scene.add(mesh);
    fitter.find();
    look(200, 2);
    const before = mesh.instanceMatrix.version;
    for (let i = 0; i < 60; i++) look(200 + i * 0.08, 2); // a second at 5 m/s
    expect(mesh.instanceMatrix.version - before).toBeLessThanOrEqual(2);
  });

  it('leaves everything in place while warming up, or with nothing to fit', () => {
    const { scene, fitter, look } = setUp();
    const { mesh } = field();
    look(0, 0); // (no scenery yet)
    fitCopies(mesh);
    scene.add(mesh);
    fitter.find();
    fitter.enabled = false;
    look(0, 0);
    expect(mesh.count).toBe(2000);
    expect(shadowCount(mesh)).toBe(2000);
  });
});

describe('the stretch of a long mesh in view', () => {
  it('keeps every triangle that can be seen, and leaves out most of the rest', () => {
    const { scene, fitter, look, eye, shade } = setUp();
    const geo = new THREE.PlaneGeometry(60, 1000, 6, 200).rotateX(-Math.PI / 2).translate(0, 0, 500);
    const all = new Set<string>();
    const key = (i: number, a: ArrayLike<number>) => `${a[i]},${a[i + 1]},${a[i + 2]}`;
    for (let i = 0; i < geo.index!.count; i += 3) all.add(key(i, geo.index!.array));
    const mesh = new THREE.Mesh(geo, new THREE.MeshBasicMaterial());
    mesh.castShadow = true;
    fitStrip(mesh);
    const index = geo.index!.array;
    const kept = new Set<string>();
    for (let i = 0; i < index.length; i += 3) kept.add(key(i, index));
    expect(kept).toEqual(all); // sorted, but the same triangles
    scene.add(mesh);
    fitter.find();
    const pos = geo.getAttribute('position'), box = new THREE.Box3(), v = new THREE.Vector3();
    const check = (f: THREE.Frustum) => {
      const { start, count } = geo.drawRange;
      for (let i = 0; i < index.length; i += 3) {
        box.makeEmpty();
        for (let c = 0; c < 3; c++) box.expandByPoint(v.fromBufferAttribute(pos, index[i + c]));
        if (f.intersectsBox(box) && !(i >= start && i < start + count)) throw new Error(`triangle ${i / 3} should be drawn`);
      }
      return count / index.length;
    };
    let seen = 0, shaded = 0;
    const hooks = mesh as unknown as { onBeforeShadow(): void; onAfterShadow(): void };
    for (const [z, turn] of VIEWS) {
      look(z, turn);
      seen += check(eye());
      hooks.onBeforeShadow();
      shaded += check(shade());
      hooks.onAfterShadow();
      check(eye()); // (back to the picture's stretch)
    }
    expect(seen / VIEWS.length).toBeLessThan(0.5);
    expect(shaded / VIEWS.length).toBeLessThan(0.2);
  });
});
