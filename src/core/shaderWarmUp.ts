/**
 * shaderWarmUp.ts - Get every shader ready while a job loads, a few per frame.
 *
 * WHY: the graphics card needs a small program (a shader) for every kind of
 * material, and makes it the first time that material is drawn. During play
 * that's a hitch, so the game asks for all of them while loading. Three.js can
 * do that (renderer.compile), but in one go (0.15 s of frozen page), and it
 * leaves out the shaders for shadows: those were only made when the first
 * shadow was drawn, with the whole page waiting for the graphics card.
 *
 * HOW:
 *   1. list what has to be compiled (`shaderTargets`): each material once for
 *      every KIND of thing it's used on, and the same for the shadow materials
 *   2. ask for them, about 8 ms per frame. The browser works on them meanwhile
 *   3. wait until all are ready, without holding anything up
 *   4. read back each shader's list of settings, and send the textures
 *   5. draw everything once where nobody sees it (`drawOnce`, a few models per
 *      frame): that sends the models themselves to the graphics card
 * After that, drawing the scene has nothing left to wait for.
 */

import * as THREE from 'three';
import { FrameBudget, nextFrame } from './slices';

/** Something to compile. shadowSide is only there for shadow materials */
export interface ShaderTarget { object: THREE.Object3D; shadowSide?: THREE.Side }

/** Three.js draws the BACK of things into the shadow map (fewer speckles), and that's another shader */
const SHADOW_SIDE = { [THREE.FrontSide]: THREE.BackSide, [THREE.BackSide]: THREE.FrontSide, [THREE.DoubleSide]: THREE.DoubleSide };

/** Milliseconds per frame this may use */
const BUDGET = 8;

type Drawable = THREE.Mesh<THREE.BufferGeometry, THREE.Material | THREE.Material[]>;

/** Everything about an object (besides its material) that asks for a different shader */
function kindOf(o: Drawable): string {
  const inst = o as unknown as THREE.InstancedMesh;
  const batch = o as unknown as THREE.BatchedMesh;
  return [
    o.type, inst.isInstancedMesh === true, !!inst.instanceColor, batch.isBatchedMesh === true, o.receiveShadow,
    ...Object.keys(o.geometry?.attributes ?? {}).sort(),
  ].join();
}

/**
 * The objects to compile, so that together they need every shader in the
 * scene, without asking for the same one twice.
 */
export function shaderTargets(scene: THREE.Object3D, camera: THREE.Camera): ShaderTarget[] {
  const seen = new Set<string>();
  const out: ShaderTarget[] = [];
  const add = (o: Drawable, material: THREE.Material | THREE.Material[], kind: string, shadowSide?: THREE.Side) => {
    const id = (Array.isArray(material) ? material : [material]).map((m) => m.uuid).join() + `|${kind}|${shadowSide}`;
    if (seen.has(id)) return;
    seen.add(id);
    // The object itself, or a stand-in for it that wears its shadow material
    const object = o.material === material ? o : Object.create(o, { material: { value: material } }) as Drawable;
    out.push({ object, shadowSide });
  };
  scene.traverse((obj) => {
    const o = obj as Drawable;
    if (!o.isMesh && !(obj as THREE.Points).isPoints && !(obj as THREE.Line).isLine && !(obj as THREE.Sprite).isSprite) return;
    const kind = kindOf(o);
    if (o.material && o.layers.test(camera.layers)) add(o, o.material, kind);
    if (o.castShadow && o.customDepthMaterial && !Array.isArray(o.material)) {
      add(o, o.customDepthMaterial, kind, o.material.shadowSide ?? SHADOW_SIDE[o.material.side]);
    }
  });
  return out;
}

/** What Three.js keeps about a shader (it has no types for this) */
interface Program { isReady(): boolean; getUniforms(): unknown; getAttributes(): unknown }

/**
 * See the top of this file.
 * @param target - what the scene is drawn into (shaders for the screen itself are different ones)
 * @param wanted - return false to stop halfway (another job is loading already)
 * @param fullScreen - what's drawn over the whole picture afterwards (glow, output), and into what (null = the screen)
 */
export async function warmUpShaders(
  renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera,
  target: THREE.WebGLRenderTarget, wanted: () => boolean,
  fullScreen: { object: THREE.Object3D; target: THREE.WebGLRenderTarget | null }[] = [],
): Promise<void> {
  const budget = new FrameBudget(BUDGET);
  const programs = () => (renderer.info.programs ?? []) as unknown as Program[];

  // Shadows are drawn without fog: the same scene and lights, seen without it
  const forShadows = Object.create(scene, { fog: { value: null }, environment: { value: null } }) as THREE.Scene;
  const compile = (object: THREE.Object3D, within: THREE.Scene, into: THREE.WebGLRenderTarget | null) => {
    const before = renderer.getRenderTarget();
    renderer.setRenderTarget(into);
    // (`compile` only walks through what it's given, so this list of one will do for a scene)
    const one = { traverse: (f: (o: THREE.Object3D) => void) => f(object), traverseVisible: () => {} };
    renderer.compile(one as unknown as THREE.Object3D, camera, within);
    renderer.setRenderTarget(before);
  };
  const nowhere = new THREE.Scene(); // (no lights, no fog)
  for (const f of fullScreen) compile(f.object, nowhere, f.target);
  for (const { object, shadowSide } of shaderTargets(scene, camera)) {
    if (shadowSide !== undefined) ((object as THREE.Mesh).material as THREE.Material).side = shadowSide;
    compile(object, shadowSide === undefined ? scene : forShadows, target);
    await budget.rest();
    if (!wanted()) return;
  }

  while (!programs().every((p) => p.isReady())) {
    await new Promise((r) => setTimeout(r, 10));
    if (!wanted()) return;
  }
  for (const p of [...programs()]) {
    p.getUniforms();
    p.getAttributes();
    await budget.rest();
    if (!wanted()) return;
  }

  for (const t of texturesOf(scene)) {
    renderer.initTexture(t);
    await budget.rest();
    if (!wanted()) return;
  }
}

/** Every texture the materials in a scene use (not the ones a shader makes for itself) */
function texturesOf(scene: THREE.Object3D): Set<THREE.Texture> {
  const out = new Set<THREE.Texture>();
  scene.traverse((o) => {
    const { material } = o as Drawable;
    for (const m of Array.isArray(material) ? material : material ? [material] : []) {
      for (const v of Object.values(m)) {
        const t = v as THREE.Texture | null;
        if (t?.isTexture && !(t as { isRenderTargetTexture?: boolean }).isRenderTargetTexture && t.image) out.add(t);
      }
    }
  });
  return out;
}

/** Send at most about this much of the models to the graphics card per frame (bytes) */
const BATCH_BYTES = 4e6;

/**
 * Draw everything in the scene once, a few objects per frame: also what's
 * hidden, out of view or empty now. `render` draws the scene as it is at that moment.
 */
export async function drawOnce(scene: THREE.Scene, render: () => void, wanted: () => boolean): Promise<void> {
  const batches: Set<THREE.Object3D>[] = [new Set()];
  const counted = new Set<unknown>();
  let bytes = 0;
  scene.traverse((o) => {
    const { geometry } = o as Drawable;
    if (!geometry) return;
    if (bytes > BATCH_BYTES) { batches.push(new Set()); bytes = 0; }
    batches[batches.length - 1].add(o);
    const { instanceMatrix, instanceColor } = o as THREE.InstancedMesh;
    for (const a of [...Object.values(geometry.attributes), geometry.index, instanceMatrix, instanceColor]) {
      const array = (a as THREE.BufferAttribute | null | undefined)?.array;
      if (array && !counted.has(array)) { counted.add(array); bytes += array.byteLength; }
    }
  });
  for (const batch of batches) {
    drawBatch(scene, batch, render);
    await nextFrame();
    if (!wanted()) return;
  }
}

/** Draw only these objects, whatever state they're in; then put everything back as it was */
function drawBatch(scene: THREE.Scene, batch: Set<THREE.Object3D>, render: () => void): void {
  const undo: (() => void)[] = [];
  scene.traverse((o) => {
    if (!o.visible) { o.visible = true; undo.push(() => { o.visible = false; }); }
    if ((o as Drawable).geometry && !batch.has(o)) {
      const mask = o.layers.mask;
      o.layers.mask = 0; // (on no layer: not drawn, but what hangs under it still is)
      undo.push(() => { o.layers.mask = mask; });
      return;
    }
    if (o.frustumCulled) { o.frustumCulled = false; undo.push(() => { o.frustumCulled = true; }); }
    const inst = o as THREE.InstancedMesh;
    if (inst.isInstancedMesh && inst.count === 0) { inst.count = 1; undo.push(() => { inst.count = 0; }); }
  });
  try { render(); } finally { for (const f of undo) f(); }
}
