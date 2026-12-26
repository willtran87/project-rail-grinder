/**
 * inView.ts - Only draw the part of the scenery that can be seen.
 *
 * WHY: the grass is 14,000 tufts in one draw call. That is quick to ask for,
 * but Three.js can only draw all of it or none of it, and some of it is always
 * in view. So the graphics card worked through every tuft on the whole route,
 * also the ones behind the camera, and through every tree again for shadows
 * hundreds of metres from any shadow you could see.
 *
 * HOW, for a mesh with many copies (fitCopies: grass, trees, ties):
 *   - sort the copies into squares on the map, once
 *   - each frame, look which squares the camera sees and which the sun's shadow
 *     box touches. Only when one of those isn't loaded yet: put the copies of
 *     the squares that matter at the front of the list, and draw just those
 *   - squares are loaded a little before they're needed (MARGIN), so on a
 *     moving train the list is only rewritten every few seconds
 * and for one long mesh (fitStrip: the ground, the rails):
 *   - sort its triangles along the line, once
 *   - each frame, draw only the stretch from the first to the last piece in view
 *
 * The picture is exactly the same, and so is the number of draw calls: only
 * things outside the picture are left out. Engine runs all of it (ViewFitter).
 */

import * as THREE from 'three';

/** Load a square when it is this close to coming into view (m) */
const MARGIN = 14;

/**
 * What a camera sees is a box with six sides (a "frustum"). Here as plain
 * numbers, four per side: its direction (x, y, z) and its distance from 0.
 * This runs for a thousand squares every frame, so it has to be quick.
 */
type Sides = Float64Array;
function sidesOf(f: THREE.Frustum, out: Sides): Sides {
  f.planes.forEach((p, i) => { out[i * 4] = p.normal.x; out[i * 4 + 1] = p.normal.y; out[i * 4 + 2] = p.normal.z; out[i * 4 + 3] = p.constant; });
  return out;
}

/** Can some of a ball be seen? Stops at the first side it is completely behind (mostly the first or second) */
function seesBall(f: Sides, x: number, y: number, z: number, radius: number): boolean {
  for (let i = 0; i < 24; i += 4) if (f[i] * x + f[i + 1] * y + f[i + 2] * z + f[i + 3] < -radius) return false;
  return true;
}

/** The same for a box, stored as six numbers from `at`: lowest x, y, z and highest x, y, z */
function seesBox(f: Sides, box: Float32Array, at: number): boolean {
  for (let i = 0; i < 24; i += 4) {
    const a = f[i], b = f[i + 1], c = f[i + 2];
    // (the corner that is furthest inside this side)
    if (a * box[a > 0 ? at + 3 : at] + b * box[b > 0 ? at + 4 : at + 1] + c * box[c > 0 ? at + 5 : at + 2] + f[i + 3] < 0) return false;
  }
  return true;
}

interface Fit { fit(eye: Sides, sun: Sides | null): void }

const HIDDEN = 0, SEEN = 1, SHADED = 2;

/** See the top of this file: a mesh with many copies that never move */
class CopyCells implements Fit {
  /** Every copy's place (and colour), sorted by square */
  private readonly places: Float32Array;
  private readonly colours: Float32Array | null;
  /** Per square: middle (x, y, z) and radius of a ball around everything in it */
  private readonly balls: Float32Array;
  /** Per square: its first copy (and one extra entry: the total) */
  private readonly first: Uint32Array;
  /** Per square: is it loaded now, and is it among the ones that cast shadows? */
  private readonly loaded: Uint8Array;
  private readonly wanted: Uint8Array;
  /** The first so many copies are drawn into the shadow map */
  private shadeCount = 0;

  constructor(private readonly mesh: THREE.InstancedMesh, cell: number, reach: number) {
    const n = mesh.count;
    const from = mesh.instanceMatrix.array as Float32Array;
    mesh.updateWorldMatrix(true, false);
    mesh.geometry.computeBoundingSphere();
    const ball = mesh.geometry.boundingSphere!;

    // Which square is each copy in?
    const squares = new Map<number, number[]>();
    for (let i = 0; i < n; i++) {
      const key = Math.floor(from[i * 16 + 12] / cell) * 100000 + Math.floor(from[i * 16 + 14] / cell);
      const list = squares.get(key);
      if (list) list.push(i); else squares.set(key, [i]);
    }
    const colour = mesh.instanceColor?.array as Float32Array | undefined;
    this.places = new Float32Array(n * 16);
    this.colours = colour ? new Float32Array(n * 3) : null;
    this.balls = new Float32Array(squares.size * 4);
    this.first = new Uint32Array(squares.size + 1);
    this.loaded = new Uint8Array(squares.size).fill(SHADED); // everything, until the first look
    this.wanted = new Uint8Array(squares.size);
    this.shadeCount = n;

    // (plain numbers instead of Vector3s: this runs for 20,000 copies while loading)
    const all = new THREE.Sphere(), { x: bx, y: by, z: bz } = ball.center;
    let k = 0, s = 0;
    for (const list of squares.values()) {
      this.first[s] = k;
      let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
      for (const i of list) {
        const a = i * 16, b = k * 16;
        for (let c = 0; c < 16; c++) this.places[b + c] = from[a + c];
        if (this.colours) for (let c = 0; c < 3; c++) this.colours[k * 3 + c] = colour![i * 3 + c];
        // A ball around this copy: its middle, and its radius at the copy's largest size
        const x = from[a] * bx + from[a + 4] * by + from[a + 8] * bz + from[a + 12];
        const y = from[a + 1] * bx + from[a + 5] * by + from[a + 9] * bz + from[a + 13];
        const z = from[a + 2] * bx + from[a + 6] * by + from[a + 10] * bz + from[a + 14];
        const size = Math.sqrt(Math.max(
          from[a] ** 2 + from[a + 1] ** 2 + from[a + 2] ** 2,
          from[a + 4] ** 2 + from[a + 5] ** 2 + from[a + 6] ** 2,
          from[a + 8] ** 2 + from[a + 9] ** 2 + from[a + 10] ** 2));
        const r = ball.radius * size + reach;
        x0 = Math.min(x0, x - r); y0 = Math.min(y0, y - r); z0 = Math.min(z0, z - r);
        x1 = Math.max(x1, x + r); y1 = Math.max(y1, y + r); z1 = Math.max(z1, z + r);
        k++;
      }
      all.center.set((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2);
      all.radius = Math.hypot(x1 - x0, y1 - y0, z1 - z0) / 2;
      all.applyMatrix4(mesh.matrixWorld);
      this.balls.set([all.center.x, all.center.y, all.center.z, all.radius], s * 4);
      s++;
    }
    this.first[s] = k;

    // The shadow map only needs the copies near the camera, which come first
    let shown = 0;
    mesh.onBeforeShadow = () => { shown = mesh.count; mesh.count = Math.min(shown, this.shadeCount); };
    mesh.onAfterShadow = () => { mesh.count = shown; };
  }

  /** Is a square needed that isn't loaded? (The loaded ones don't even have to be looked at) */
  private missing(eye: Sides, sun: Sides | null): boolean {
    const { balls, loaded } = this;
    for (let s = 0; s < loaded.length; s++) {
      if (loaded[s] === SHADED) continue;
      const x = balls[s * 4], y = balls[s * 4 + 1], z = balls[s * 4 + 2], r = balls[s * 4 + 3];
      if (sun && seesBall(sun, x, y, z, r)) return true;
      if (loaded[s] === HIDDEN && seesBall(eye, x, y, z, r)) return true;
    }
    return false;
  }

  fit(eye: Sides, sun: Sides | null): void {
    const { mesh, balls, loaded, wanted, first } = this;
    if (!mesh.castShadow) sun = null;
    if (this.started && !this.missing(eye, sun)) return;
    this.started = true;
    for (let s = 0; s < loaded.length; s++) {
      const x = balls[s * 4], y = balls[s * 4 + 1], z = balls[s * 4 + 2], r = balls[s * 4 + 3] + MARGIN;
      wanted[s] = sun && seesBall(sun, x, y, z, r) ? SHADED : seesBall(eye, x, y, z, r) ? SEEN : HIDDEN;
    }

    // Copy what matters to the front: first what casts shadows, then the rest
    const places = mesh.instanceMatrix, colours = mesh.instanceColor;
    let k = 0;
    for (const kind of [SHADED, SEEN]) {
      for (let s = 0; s < wanted.length; s++) {
        if (wanted[s] !== kind) continue;
        (places.array as Float32Array).set(this.places.subarray(first[s] * 16, first[s + 1] * 16), k * 16);
        if (this.colours) (colours!.array as Float32Array).set(this.colours.subarray(first[s] * 3, first[s + 1] * 3), k * 3);
        k += first[s + 1] - first[s];
      }
      if (kind === SHADED) this.shadeCount = k;
    }
    loaded.set(wanted);
    mesh.count = k;
    if (k === 0) return;
    places.clearUpdateRanges(); places.addUpdateRange(0, k * 16); places.needsUpdate = true;
    if (this.colours) { colours!.clearUpdateRanges(); colours!.addUpdateRange(0, k * 3); colours!.needsUpdate = true; }
  }
  private started = false;
}

/** See the top of this file: one long mesh that never moves */
class Strip implements Fit {
  /** Per piece: the box around it (see seesBox) */
  private readonly boxes: Float32Array;
  private readonly pieces: number;
  /** Per piece: its first corner in the list of triangles (and one extra entry: the total) */
  private readonly first: number[] = [];

  private readonly geo: THREE.BufferGeometry;

  constructor(private readonly mesh: THREE.Mesh, piece: number, reach: number) {
    const geo = this.geo = mesh.geometry;
    const pos = geo.getAttribute('position').array;
    const index = geo.index!.array;
    const old = index.slice();
    // Which piece is each triangle in? (by the middle of the triangle)
    const count = old.length / 3;
    const at = new Int32Array(count);
    let lo = Infinity, hi = -Infinity;
    for (let t = 0; t < count; t++) {
      at[t] = Math.floor((pos[old[t * 3] * 3 + 2] + pos[old[t * 3 + 1] * 3 + 2] + pos[old[t * 3 + 2] * 3 + 2]) / 3 / piece);
      if (at[t] < lo) lo = at[t];
      if (at[t] > hi) hi = at[t];
    }
    const sizes = new Uint32Array(hi - lo + 1);
    for (let t = 0; t < count; t++) sizes[at[t] - lo]++;
    let k = 0;
    for (const size of sizes) { this.first.push(k * 3); k += size; }
    this.first.push(k * 3);
    const boxes = Array.from(sizes, () => new THREE.Box3());
    // Sort them (keeping their order within a piece), and measure every piece
    const next = this.first.slice();
    for (let t = 0; t < count; t++) {
      const p = at[t] - lo, { min, max } = boxes[p];
      for (let c = 0; c < 3; c++) {
        const v = old[t * 3 + c], x = pos[v * 3], y = pos[v * 3 + 1], z = pos[v * 3 + 2];
        index[next[p]++] = v;
        if (x < min.x) min.x = x;
        if (y < min.y) min.y = y;
        if (z < min.z) min.z = z;
        if (x > max.x) max.x = x;
        if (y > max.y) max.y = y;
        if (z > max.z) max.z = z;
      }
    }
    geo.index!.needsUpdate = true;
    mesh.updateWorldMatrix(true, false);
    this.pieces = boxes.length;
    this.boxes = new Float32Array(boxes.length * 6);
    boxes.forEach((b, i) => {
      if (!b.isEmpty()) b.applyMatrix4(mesh.matrixWorld).expandByScalar(reach + 0.01); // (a hair more: these are rounded)
      this.boxes.set([b.min.x, b.min.y, b.min.z, b.max.x, b.max.y, b.max.z], i * 6);
    });

    mesh.onBeforeShadow = () => { geo.setDrawRange(this.shade[0], this.shade[1]); };
    mesh.onAfterShadow = () => { geo.setDrawRange(this.see[0], this.see[1]); };
  }
  /** What to draw (first corner, how many): on screen, and into the shadow map */
  private readonly see: [number, number] = [0, Infinity];
  private readonly shade: [number, number] = [0, Infinity];

  fit(eye: Sides, sun: Sides | null): void {
    this.stretch(eye, this.see);
    if (sun && this.mesh.castShadow) this.stretch(sun, this.shade);
    this.geo.setDrawRange(this.see[0], this.see[1]);
  }

  /** From the first to the last piece inside this frustum */
  private stretch(f: Sides, out: [number, number]): void {
    let a = 0, b = this.pieces;
    while (a < b && !seesBox(f, this.boxes, a * 6)) a++;
    while (b > a && !seesBox(f, this.boxes, (b - 1) * 6)) b--;
    out[0] = this.first[a]; out[1] = this.first[b] - this.first[a];
  }
}

/**
 * Only draw the copies in view. The copies must stay where they are from now on.
 * @param cell - size of the squares (m)
 * @param reach - how far a shader may move the copies' corners (m), like the wind does
 */
export function fitCopies(mesh: THREE.InstancedMesh, cell = 20, reach = 0): void {
  if (mesh.count > 0) mesh.userData.viewFit = new CopyCells(mesh, cell, reach);
}

/**
 * Only draw the stretch in view of a mesh that runs along the line (z).
 * Its shape may change a little afterwards, but by no more than `reach` metres.
 */
export function fitStrip(mesh: THREE.Mesh, piece = 20, reach = 0): void {
  if (mesh.geometry.index) mesh.userData.viewFit = new Strip(mesh, piece, reach);
}

/** Keeps everything made with fitCopies / fitStrip in step with the camera */
export class ViewFitter {
  private fits: Fit[] = [];
  /** Off while everything is drawn once to warm up the shaders (Engine.warmDraw) */
  enabled = true;
  private readonly eye = new THREE.Frustum();
  private readonly eyeSides: Sides = new Float64Array(24);
  private readonly sunSides: Sides = new Float64Array(24);
  private readonly m = new THREE.Matrix4();

  constructor(private readonly scene: THREE.Scene, private readonly sun: THREE.DirectionalLight) {
    // The moment just before Three.js lists what to draw: everything (the
    // camera and the sun too) is in its place for this frame
    scene.onBeforeRender = (_renderer, _scene, camera) => this.fit(camera);
  }

  /** The scenery was rebuilt: look through the scene again */
  find(): void {
    this.fits = [];
    this.scene.traverse((o) => { if (o.userData.viewFit) this.fits.push(o.userData.viewFit as Fit); });
  }

  private fit(camera: THREE.Camera): void {
    if (!this.enabled || !this.fits.length) return;
    this.eye.setFromProjectionMatrix(this.m.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
    sidesOf(this.eye, this.eyeSides);
    let shade: Sides | null = null;
    if (this.sun.castShadow) {
      this.sun.shadow.updateMatrices(this.sun); // (Three.js does the same again when it draws the shadows)
      shade = sidesOf(this.sun.shadow.getFrustum(), this.sunSides);
    }
    for (const f of this.fits) f.fit(this.eyeSides, shade);
  }
}
