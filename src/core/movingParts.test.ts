/**
 * Tests for drawing a model with moving parts as one mesh: every corner must
 * land exactly where it would have been as separate meshes.
 */

import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import { MovingParts, MAX_PARTS } from './movingParts';
import { SHADOW_LAYER, createVertexPbrMaterial } from './bakeStatic';
import { castShadowLayer } from './shadowDepth';
import { PassingTrain } from '../world/PassingTrain';

/** Do in JavaScript what the shader does: where every corner of a mesh ends up in the world */
function cornersOf(mesh: THREE.Mesh): THREE.Vector3[] {
  const shader = { uniforms: {} as Record<string, { value: Float32Array }>, vertexShader: '', fragmentShader: '' };
  const mat = mesh.name === 'shadow-proxy' ? mesh.customDepthMaterial! : mesh.material as THREE.Material;
  mat.onBeforeCompile(shader as unknown as THREE.WebGLProgramParametersWithUniforms, null as unknown as THREE.WebGLRenderer);
  const places = shader.uniforms.uParts.value;
  const pos = mesh.geometry.getAttribute('position'), part = mesh.geometry.getAttribute('aPart');
  const m = new THREE.Matrix4();
  return Array.from({ length: pos.count }, (_, i) =>
    new THREE.Vector3().fromBufferAttribute(pos, i).applyMatrix4(m.fromArray(places, part.getX(i) * 16)).applyMatrix4(mesh.matrixWorld));
}

/** A model: a fixed base, and an arm with a hand on it, both moving */
function model() {
  const root = new THREE.Group();
  const steel = new THREE.MeshStandardMaterial({ color: 0x808080 });
  const paint = new THREE.MeshStandardMaterial({ color: 0xff0000 });
  const lamp = new THREE.MeshStandardMaterial({ emissive: 0xffffff });
  const box = (parent: THREE.Object3D, m: THREE.Material, x: number, y: number) => {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 2, 3), m);
    mesh.position.set(x, y, 0); mesh.rotation.z = 0.3; mesh.castShadow = true;
    parent.add(mesh);
    return mesh;
  };
  const arm = new THREE.Group(), hand = new THREE.Group();
  arm.position.set(1, 5, 0); hand.position.set(0, 4, 0);
  root.add(arm); arm.add(hand);
  const meshes = [box(root, steel, 0, 0), box(arm, paint, 0, 2), box(hand, steel, 0.5, 0), box(hand, lamp, 1, 1)];
  return { root, arm, hand, meshes, steel, paint, lamp };
}

function pose(m: ReturnType<typeof model>): void {
  m.root.position.set(100, 0, 900); m.root.rotation.y = 0.7;
  m.arm.rotation.x = 1.1; m.arm.position.y = 6;
  m.hand.rotation.set(0.4, -0.8, 0.2);
  m.root.updateMatrixWorld();
}

describe('moving parts drawn as one mesh', () => {
  it('makes the same model when it is merged a bit at a time', () => {
    const opts = (m: ReturnType<typeof model>) => ({ vertexMaterial: createVertexPbrMaterial(), animated: new Set<THREE.Material>([m.lamp]) });
    const a = model(), b = model();
    new MovingParts(a.root, [a.arm, a.hand], opts(a));
    const later = new MovingParts(b.root, [b.arm, b.hand], opts(b), true);
    expect(b.meshes[0].parent).toBe(b.root); // (nothing merged yet)
    let steps = 0;
    for (const _ of later.build()) steps++;
    expect(steps).toBeGreaterThan(1);
    pose(a); pose(b);
    const corners = (root: THREE.Object3D) => {
      const out: THREE.Vector3[][] = [];
      root.traverse((o) => { if ((o as THREE.Mesh).isMesh) out.push(cornersOf(o as THREE.Mesh)); });
      return out;
    };
    expect(corners(b.root)).toEqual(corners(a.root));
  });

  it('leaves no empty groups behind (Three.js would place them again every frame), but keeps the parts', () => {
    const m = model(), holder = new THREE.Group(), inside = new THREE.Group();
    m.root.add(holder); holder.add(inside); inside.add(new THREE.Mesh(new THREE.BoxGeometry(), m.steel));
    new MovingParts(m.root, [m.arm, m.hand], { vertexMaterial: createVertexPbrMaterial() });
    expect(holder.parent).toBeNull();
    expect(m.arm.parent).toBe(m.root);
    expect(m.hand.parent).toBe(m.arm);
  });

  it('puts every corner where the separate meshes had it, in any pose', () => {
    const apart = model(), together = model();
    new MovingParts(together.root, [together.arm, together.hand], { vertexMaterial: createVertexPbrMaterial(), animated: new Set([together.lamp]) });
    pose(apart); pose(together);
    const want: THREE.Vector3[] = [];
    for (const mesh of apart.meshes) {
      const p = mesh.geometry.getAttribute('position');
      for (let i = 0; i < p.count; i++) want.push(new THREE.Vector3().fromBufferAttribute(p, i).applyMatrix4(mesh.matrixWorld));
    }
    const drawn = together.root.children.filter((c) => (c as THREE.Mesh).isMesh && c.name !== 'shadow-proxy') as THREE.Mesh[];
    expect(drawn.length).toBe(2); // the paint and steel together, and the lamp (it changes brightness)
    const got = drawn.flatMap(cornersOf);
    expect(got.length).toBe(want.length);
    for (const w of want) expect(Math.min(...got.map((g) => g.distanceTo(w)))).toBeLessThan(1e-3);
    // and the shadow has the same shape, from one mesh the view's camera doesn't see
    const caster = together.root.children.find((c) => c.name === 'shadow-proxy') as THREE.Mesh;
    expect(caster.layers.mask).toBe(1 << SHADOW_LAYER);
    const shade = cornersOf(caster);
    expect(shade.length).toBe(want.length);
    for (const w of want) expect(Math.min(...shade.map((g) => g.distanceTo(w)))).toBeLessThan(1e-3);
  });

  it('a hidden part disappears, and comes back', () => {
    const m = model();
    new MovingParts(m.root, [m.arm, m.hand], { vertexMaterial: createVertexPbrMaterial() });
    const mesh = m.root.children.find((c) => (c as THREE.Mesh).isMesh) as THREE.Mesh;
    const size = () => new THREE.Box3().setFromPoints(cornersOf(mesh).filter((_, i) => mesh.geometry.getAttribute('aPart').getX(i) === 2))
      .getSize(new THREE.Vector3()).length();
    m.arm.visible = false; // (what's on the arm goes with it)
    m.root.updateMatrixWorld();
    expect(size()).toBe(0);
    m.arm.visible = true;
    m.root.updateMatrixWorld();
    expect(size()).toBeGreaterThan(1);
  });

  it('optional pieces are only drawn once shown, and paint can be changed', () => {
    const m = model();
    m.meshes[1].userData.optional = 'extra';
    const parts = new MovingParts(m.root, [m.arm, m.hand], { vertexMaterial: createVertexPbrMaterial() });
    const mesh = m.root.children.find((c) => (c as THREE.Mesh).isMesh) as THREE.Mesh;
    /** How many of the corners being drawn have this colour */
    const drawn = (hex: number) => {
      const want = new THREE.Color(hex), col = mesh.geometry.getAttribute('color'), index = mesh.geometry.index!;
      let n = 0;
      for (let i = 0; i < mesh.geometry.drawRange.count; i++) if (Math.abs(col.getX(index.getX(i)) - want.r) + Math.abs(col.getY(index.getX(i)) - want.g) < 1e-5) n++;
      return n;
    };
    expect(mesh.geometry.drawRange.count).toBe(36 * 3);
    expect(drawn(0xff0000)).toBe(0);
    parts.show('extra', true);
    expect(mesh.geometry.drawRange.count).toBe(36 * 4);
    expect(drawn(0xff0000)).toBe(36);
    m.paint.color.setHex(0x0000ff);
    parts.repaint(m.paint);
    expect(drawn(0x0000ff)).toBe(36);
    parts.show('extra', false);
    expect(mesh.geometry.drawRange.count).toBe(36 * 3);
  });

  it('frees everything with the group, and says so if there are too many parts', () => {
    const m = model();
    new MovingParts(m.root, [m.arm], { vertexMaterial: createVertexPbrMaterial() });
    const caster = m.root.children.find((c) => c.name === 'shadow-proxy') as THREE.Mesh;
    let freed = 0;
    caster.customDepthMaterial!.addEventListener('dispose', () => { freed++; });
    caster.geometry.dispose();
    expect(freed).toBe(1);
    const many = Array.from({ length: MAX_PARTS }, () => new THREE.Group());
    expect(() => new MovingParts(new THREE.Group(), many, { vertexMaterial: createVertexPbrMaterial() })).toThrow(/at most/);
  });

  it('a whole freight train is one draw call, and one more for its shadow', () => {
    const t = new PassingTrain();
    const meshes: THREE.Mesh[] = [];
    t.group.traverse((o) => { if ((o as THREE.Mesh).isMesh) meshes.push(o as THREE.Mesh); });
    // (the third is the pool of light ahead of the locomotive)
    expect(meshes.length).toBe(3);
    expect(meshes.filter((m) => m.castShadow).length).toBe(1);
  });
});

describe('shadow-only meshes', () => {
  it('are shown to the camera only while the shadow map is drawn', () => {
    const camera = new THREE.PerspectiveCamera();
    let during = 0;
    const shadowMap = { render: (_l: THREE.Light[], _s: THREE.Scene, c: THREE.Camera) => { during = c.layers.mask; } };
    castShadowLayer(shadowMap);
    shadowMap.render([], new THREE.Scene(), camera);
    expect(during & (1 << SHADOW_LAYER)).not.toBe(0);
    expect(camera.layers.mask).toBe(1); // and hidden again for the picture itself
  });
});
