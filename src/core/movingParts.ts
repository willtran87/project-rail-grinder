/**
 * movingParts.ts - Draw a model whose parts move on their own as ONE mesh.
 *
 * WHY: every mesh is a separate "draw call", and preparing draw calls is what
 * costs this game the most time. bakeStatic.ts merges parts that sit still
 * relative to each other. But the 9 cars of the train each follow the curve on
 * their own, their stones tilt, gate arms swing, cows nod: those stayed separate
 * meshes, and the train alone was 47 draw calls (over 100 with every upgrade).
 *
 * HOW: all the parts go into one big mesh after all. Every corner (vertex)
 * remembers the number of the part it belongs to, in the attribute `aPart`. Each
 * frame we send one short list with where every part is now, and the graphics
 * card moves each corner to its own part's place. It is the same idea as the
 * bones of an animated character, only simpler: one part per corner.
 *
 * The parts stay in the scene as (now empty) groups, so the code that moves them
 * doesn't change at all: set `group.position` or `group.rotation` as always.
 * Hiding a part (`group.visible = false`) works too.
 *
 * The rules:
 *   - parts may move and turn, but not stretch (the light would fall wrong)
 *   - a material used here must not be used by meshes outside the model: it
 *     carries this model's list of places
 */

import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { SHADOW_LAYER, addMaterialAttributes, castsVisibleShadow, isPlain, prepare, type ShadowLimits } from './bakeStatic';
import { runNow, type Steps } from './slices';

/**
 * The most parts one model can have, counting the model itself (its fixed
 * pieces). One number for every model, so they all share the same shaders. 24
 * places take up 96 of the at least 256 slots every graphics card has.
 */
export const MAX_PARTS = 24;

export interface MovingPartsOptions extends ShadowLimits {
  /** Things to leave alone (with everything inside them): they aren't merged */
  keep?: Set<THREE.Object3D>;
  /** Merge all plain materials into this one (made by createVertexPbrMaterial) */
  vertexMaterial: THREE.MeshStandardMaterial;
  /** Materials whose brightness or colour changes every frame: these stay separate */
  animated?: Set<THREE.Material>;
  /**
   * One extra number per corner, worked out from the part's old material (for a
   * shader that treats some materials differently: see the paint in RailGrinder)
   */
  extra?: { name: string; value: (m: THREE.Material) => number };
}

/** A run of corners that came from one material (for `repaint`) */
interface PaintRun { material: THREE.MeshStandardMaterial; from: number; count: number }
/** A run of triangles that can be switched on and off (for `show`) */
interface OptionalRun { key: string; from: number; count: number }
interface Batch { mesh: THREE.Mesh; paint: PaintRun[]; always: number; optional: OptionalRun[]; index: ArrayLike<number> }

export class MovingParts {
  /** Where every part is, as the shaders read it: 16 numbers per part */
  private readonly places = new Float32Array(MAX_PARTS * 16);
  private readonly uniform = { value: this.places };
  private readonly parts: THREE.Object3D[];
  private readonly batches: Batch[] = [];
  private readonly shown = new Set<string>();

  /**
   * @param root - the model. Every mesh in it is merged, except `keep`
   * @param movers - the groups inside it that move on their own. Pieces that
   *   aren't inside any of them count as fixed to the root
   *
   * Pieces with `userData.optional = 'some name'` start hidden: see `show`.
   * @param later - don't merge yet: the caller does that with build(), a bit
   *   per frame (see slices.ts)
   */
  constructor(private readonly root: THREE.Object3D, movers: Iterable<THREE.Object3D>, private readonly opts: MovingPartsOptions, later = false) {
    this.parts = [root, ...movers];
    if (this.parts.length > MAX_PARTS) {
      throw new Error(`MovingParts: ${this.parts.length} parts, but at most ${MAX_PARTS} fit in one model`);
    }
    for (let i = 0; i < MAX_PARTS; i++) _m.identity().toArray(this.places, i * 16);
    if (!later) runNow(this.build());
  }

  /** Merge everything */
  *build(): Steps {
    const { root } = this;
    yield* this.merge(this.opts);
    // Three.js works out where everything is just before it draws a frame:
    // the moment to note down where the parts are
    root.updateMatrixWorld = (force?: boolean) => {
      THREE.Object3D.prototype.updateMatrixWorld.call(root, force);
      if (root.visible) this.follow();
    };
  }

  /** Show or hide the pieces marked `userData.optional = key` */
  show(key: string, on: boolean): void {
    if (this.shown.has(key) === on) return;
    if (on) this.shown.add(key); else this.shown.delete(key);
    for (const b of this.batches) if (b.optional.some((r) => r.key === key)) this.chooseTriangles(b);
  }

  /** The material's colour was changed: give the merged pieces that used it the new one */
  repaint(material: THREE.MeshStandardMaterial): void {
    const { r, g, b } = material.color;
    for (const batch of this.batches) {
      const colour = batch.mesh.geometry.getAttribute('color') as THREE.BufferAttribute | undefined;
      if (!colour) continue; // (the shadow, or a material that wasn't merged with others)
      for (const run of batch.paint) {
        if (run.material !== material) continue;
        for (let i = run.from; i < run.from + run.count; i++) colour.setXYZ(i, r, g, b);
        colour.needsUpdate = true;
      }
    }
  }

  /** Note down where every part is now, seen from the root */
  private follow(): void {
    _inv.copy(this.root.matrixWorld).invert();
    for (let i = 1; i < this.parts.length; i++) {
      const part = this.parts[i];
      let visible = true;
      for (let o: THREE.Object3D | null = part; o && o !== this.root; o = o.parent) visible &&= o.visible;
      // (a hidden part is squeezed to nothing: no pixels, no cost)
      if (visible) _m.multiplyMatrices(_inv, part.matrixWorld).toArray(this.places, i * 16);
      else _nowhere.toArray(this.places, i * 16);
    }
  }

  private *merge(opts: MovingPartsOptions): Steps {
    const { root } = this;
    root.updateMatrixWorld(true);
    const inverse = this.parts.map((p) => p.matrixWorld.clone().invert());

    // Every mesh, with the part it belongs to
    const found: { mesh: THREE.Mesh; part: number }[] = [];
    const walk = (o: THREE.Object3D, part: number) => {
      if (opts.keep?.has(o)) return;
      const own = this.parts.indexOf(o);
      if (own >= 0) part = own;
      const mesh = o as THREE.Mesh;
      if (mesh.isMesh && !(mesh as THREE.InstancedMesh).isInstancedMesh && !Array.isArray(mesh.material)) found.push({ mesh, part });
      for (const c of o.children) walk(c, part);
    };
    walk(root, 0);
    // Pieces that can be hidden go last (see chooseTriangles)
    const optional = (m: THREE.Mesh) => (m.userData.optional as string | undefined) ?? '';
    found.sort((a, b) => (optional(a.mesh) < optional(b.mesh) ? -1 : optional(a.mesh) > optional(b.mesh) ? 1 : 0));

    interface Pile { material: THREE.Material; receive: boolean; pieces: { geo: THREE.BufferGeometry; from: THREE.Material; key: string }[] }
    const piles = new Map<string, Pile>();
    const shadow: Pile = { material: shadowOnly, receive: false, pieces: [] };
    let done = 0;
    for (const { mesh, part } of found) {
      if (++done % 100 === 0) yield 0.7 * (done / found.length);
      const geo = prepare(mesh.geometry, _m.multiplyMatrices(inverse[part], mesh.matrixWorld));
      const corners = geo.getAttribute('position').count;
      const from = mesh.material as THREE.Material;
      const key = optional(mesh);
      geo.setAttribute('aPart', new THREE.BufferAttribute(new Float32Array(corners).fill(part), 1));
      if (mesh.castShadow && castsVisibleShadow(geo, opts)) {
        const s = new THREE.BufferGeometry();
        s.setAttribute('position', geo.getAttribute('position').clone());
        s.setAttribute('aPart', geo.getAttribute('aPart').clone());
        s.setIndex(geo.index!.clone());
        shadow.pieces.push({ geo: s, from, key });
      }
      let material = from;
      if (isPlain(from, opts.animated)) {
        addMaterialAttributes(geo, from);
        if (opts.extra) geo.setAttribute(opts.extra.name, new THREE.BufferAttribute(new Float32Array(corners).fill(opts.extra.value(from)), 1));
        material = opts.vertexMaterial;
      }
      const id = `${material.uuid}|${mesh.receiveShadow}`;
      let pile = piles.get(id);
      if (!pile) piles.set(id, pile = { material, receive: mesh.receiveShadow, pieces: [] });
      pile.pieces.push({ geo, from, key });
    }
    const old = new Set(found.map((f) => f.mesh.geometry));
    for (const { mesh } of found) mesh.removeFromParent();
    // Groups with nothing left in them: Three.js would still work out where they are, every frame
    const empty: THREE.Object3D[] = [];
    root.traverse((o) => { if (o.type === 'Group' && !o.children.length && !this.parts.includes(o)) empty.push(o); });
    for (let o of empty) {
      while (o.parent && o.type === 'Group' && !o.children.length && !this.parts.includes(o)) {
        const above = o.parent;
        o.removeFromParent();
        o = above;
      }
    }
    root.traverse((o) => { old.delete((o as THREE.Mesh).geometry); }); // (still used by something in `keep`)
    for (const g of old) g.dispose();

    const patched = new Set<THREE.Material>();
    for (const pile of piles.values()) {
      yield 0.8;
      const mesh = this.addBatch(pile.pieces, pile.material);
      if (!mesh) continue;
      mesh.receiveShadow = pile.receive;
      if (!patched.has(pile.material)) { patched.add(pile.material); this.moveWithParts(pile.material); }
    }
    yield 0.9;
    // All shadows from one mesh that only the shadow map ever draws
    const caster = this.addBatch(shadow.pieces, shadow.material);
    if (caster) {
      caster.name = 'shadow-proxy';
      caster.castShadow = true;
      caster.layers.set(SHADOW_LAYER);
      const depth = new THREE.MeshDepthMaterial();
      this.moveWithParts(depth);
      caster.customDepthMaterial = depth;
      caster.geometry.addEventListener('dispose', () => depth.dispose());
    }
  }

  private addBatch(pieces: { geo: THREE.BufferGeometry; from: THREE.Material; key: string }[], material: THREE.Material): THREE.Mesh | null {
    if (!pieces.length) return null;
    const merged = mergeGeometries(pieces.map((p) => p.geo), false);
    const batch: Batch = { mesh: new THREE.Mesh(merged, material), paint: [], always: 0, optional: [], index: [] };
    let corner = 0, tri = 0;
    for (const { geo, from, key } of pieces) {
      const corners = geo.getAttribute('position').count, n = geo.index!.count;
      batch.paint.push({ material: from as THREE.MeshStandardMaterial, from: corner, count: corners });
      if (key) batch.optional.push({ key, from: tri, count: n }); else batch.always += n;
      corner += corners; tri += n;
      geo.dispose();
    }
    if (batch.optional.length) { batch.index = merged.index!.array.slice(); this.chooseTriangles(batch); }
    const { mesh } = batch;
    mesh.matrixAutoUpdate = false; // the mesh itself never moves inside the model, only its parts do
    mesh.frustumCulled = false;    // (Three.js can't know where the parts are)
    this.root.add(mesh);
    this.batches.push(batch);
    return mesh;
  }

  /** Put the triangles that are shown at the front of the list, and draw only those */
  private chooseTriangles(b: Batch): void {
    const index = b.mesh.geometry.index!;
    let n = b.always;
    for (const run of b.optional) {
      if (!this.shown.has(run.key)) continue;
      for (let i = 0; i < run.count; i++) index.setX(n++, b.index[run.from + i]);
    }
    index.needsUpdate = true;
    b.mesh.geometry.setDrawRange(0, n);
  }

  /** Teach a material's shader to put every corner in its part's place */
  private moveWithParts(mat: THREE.Material): void {
    const before = mat.onBeforeCompile;
    const key = mat.customProgramCacheKey.bind(mat);
    // (worked out now: a material without a key of its own uses the text of its
    // onBeforeCompile, which is about to change)
    const name = key();
    mat.onBeforeCompile = (shader, renderer) => {
      before.call(mat, shader, renderer);
      shader.uniforms.uParts = this.uniform;
      shader.vertexShader = `attribute float aPart;\nuniform mat4 uParts[${MAX_PARTS}];\n` + shader.vertexShader
        .replace('#include <beginnormal_vertex>', '#include <beginnormal_vertex>\n  objectNormal = mat3(uParts[int(aPart)]) * objectNormal;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\n  transformed = (uParts[int(aPart)] * vec4(transformed, 1.0)).xyz;');
    };
    mat.customProgramCacheKey = () => `${name}|parts`;
    mat.needsUpdate = true;
  }
}

const _m = new THREE.Matrix4();
const _inv = new THREE.Matrix4();
/** Every corner in one point: nothing to see */
const _nowhere = new THREE.Matrix4().makeScale(0, 0, 0);
/** For the shadow-only meshes (never drawn on screen) */
const shadowOnly = new THREE.MeshBasicMaterial();
