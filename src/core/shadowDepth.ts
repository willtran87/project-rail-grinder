/**
 * shadowDepth.ts - Give each kind of mesh its own shadow material.
 *
 * WHY: to draw the shadow map, Three.js renders every shadow-casting mesh
 * with ONE shared depth material. A plain mesh and an instanced mesh (one
 * draw of many copies, like the trees or telegraph poles) need different
 * shader programs for it. When they take turns, Three.js notices "this
 * material is now used differently" and re-checks the whole shader setup,
 * several times every frame. Each check builds a big settings object, so it
 * made tens of megabytes of garbage a second (and the stutters when the
 * browser cleans that up).
 *
 * Giving each kind of mesh its own depth material means none of them ever
 * switches, so the check never runs. The shadows look exactly the same.
 * "Kind" includes whether an instanced mesh has per-copy colours
 * (instanceColor): that also needs a different shader.
 *
 * It also means the game knows every shadow material by name, so it can get
 * their shaders ready while loading (see shaderWarmUp.ts).
 */

import * as THREE from 'three';
import { SHADOW_LAYER } from './bakeStatic';

/**
 * Let the meshes on SHADOW_LAYER cast their shadows.
 *
 * Three.js only draws something into the shadow map if the camera you LOOK
 * through can see it too (it compares layers with that camera, not with the
 * sun's). The shadow-only meshes are hidden from that camera on purpose, so
 * for a while the train cast no shadow at all. This shows them to it just
 * while the shadow map is being drawn. By then Three.js has already listed what
 * to draw on screen, so they still never appear there.
 */
export function castShadowLayer(shadowMap: { render(lights: THREE.Light[], scene: THREE.Scene, camera: THREE.Camera): void }): void {
  const draw = shadowMap.render;
  shadowMap.render = (lights, scene, camera) => {
    const before = camera.layers.mask;
    camera.layers.enable(SHADOW_LAYER);
    draw.call(shadowMap, lights, scene, camera);
    camera.layers.mask = before;
  };
}

/** One shadow material per kind of mesh (made the first time it's needed) */
const depthByKind = new Map<string, THREE.MeshDepthMaterial>();
function depthFor(kind: string): THREE.MeshDepthMaterial {
  let m = depthByKind.get(kind);
  if (!m) { m = new THREE.MeshDepthMaterial(); depthByKind.set(kind, m); }
  return m;
}

/** Meshes already given the switch below (so a repeat walk skips them) */
const handled = new WeakSet<THREE.Object3D>();

/**
 * Walk the scene and give each kind of mesh its own shadow material. The choice is made fresh on every shadow draw (a mesh can get
 * per-copy colours, or start casting shadows, after it was built), and costs
 * a lookup. Cheap; Engine calls it after each job loads and once a second.
 */
export function separateShadowMaterials(root: THREE.Object3D): void {
  root.traverse((o) => {
    if (!(o as THREE.Mesh).isMesh || handled.has(o)) return;
    const instanced = (o as THREE.InstancedMesh).isInstancedMesh === true;
    const batched = (o as THREE.BatchedMesh).isBatchedMesh === true;
    if (o.customDepthMaterial) return; // it brought its own
    handled.add(o);
    Object.defineProperty(o, 'customDepthMaterial', {
      configurable: true,
      get(): THREE.Material | undefined {
        const mat = (this as THREE.Mesh).material as THREE.Material | THREE.Material[];
        // Cut-out materials (leaves drawn from a texture) need their texture in
        // the shadow pass too: leave those to Three.js, which handles them itself
        if (Array.isArray(mat) || mat.alphaTest > 0) return undefined;
        if (batched) return depthFor('batched');
        if (!instanced) return depthFor('plain');
        return depthFor((this as THREE.InstancedMesh).instanceColor ? 'instanced+colour' : 'instanced');
      },
      set() { /* fixed by this module */ },
    });
  });
}
