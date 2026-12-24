/**
 * Lineside - The pole line and fences that run beside every railway.
 *
 *   TELEGRAPH POLES  a wooden pole every ~32 m with two crossarms and glass
 *                    insulators. Drawn as ONE InstancedMesh (one draw call,
 *                    one shadow draw), however long the route.
 *   WIRES            four wires sagging between each pair of poles, plus the
 *                    three strands of the fences, all in ONE LineSegments draw.
 *   FENCES           post-and-wire fences marking the railway's land, on long
 *                    stretches of both sides (one more InstancedMesh).
 *
 * Poles flicking past are what make speed feel like speed, and the drooping
 * wires are one of the most recognisable railway sights there is.
 *
 * Everything here is built once per job and never changes, so it costs nothing
 * per frame except the three draw calls.
 */

import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { RUN_ON, type RailTrack } from '../rail/RailTrack';

/** Distance between poles (m) */
const POLE_SPACING = 32;
/** Pole line: metres to the right of the track centre (beyond the freight track's ditch) */
const POLE_LATERAL = 15.4; // (just behind the side camera, which rides at 13 m)
const POLE_HEIGHT = 8.2;
/** Fences: metres from the track centre on each side */
const FENCE_LEFT = -19.5;
const FENCE_RIGHT = 26.5;
const FENCE_POST_SPACING = 4;
/** Past the ends of the job: the pole line goes on to the haze, fences as far as you'd notice them (m) */
const POLES_ON = RUN_ON - 20;
const FENCES_ON = 300;

export interface LinesideOptions {
  /** Ground height at a world position */
  ground: (x: number, z: number) => number;
  /** True where nothing may stand (landmarks, roads, structures, the sea) */
  skip: (x: number, z: number) => boolean;
  /** Side of the track kept clear (the sea): no fence there, poles on the other side */
  clearSide?: -1 | 1;
  /** Seeded 0..1 random numbers */
  random: () => number;
  /** The same for the line past the ends of the job (its own numbers, so the job's scenery never changes with it) */
  farRandom: () => number;
}

/** Give every vertex of a geometry one colour (so differently coloured parts can share a material) */
function paint(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = geo.getAttribute('position').count;
  const col = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { col[i * 3] = c.r; col[i * 3 + 1] = c.g; col[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return geo;
}

/** One telegraph pole (local: +y up, +x across the track, +z along it), base at y = 0 */
function poleGeometry(): THREE.BufferGeometry {
  const wood = 0x5b4632, arm = 0x4a3826, glass = 0x9fc4b8;
  const parts: THREE.BufferGeometry[] = [];
  parts.push(paint(new THREE.CylinderGeometry(0.09, 0.14, POLE_HEIGHT, 6).translate(0, POLE_HEIGHT / 2, 0), wood));
  // Two crossarms, the top one longer
  parts.push(paint(new THREE.BoxGeometry(2.6, 0.12, 0.12).translate(0, POLE_HEIGHT - 0.35, 0), arm));
  parts.push(paint(new THREE.BoxGeometry(1.8, 0.12, 0.12).translate(0, POLE_HEIGHT - 1.05, 0), arm));
  // Diagonal braces under the top arm
  for (const s of [-1, 1]) {
    const brace = new THREE.BoxGeometry(0.05, 0.9, 0.05);
    brace.rotateZ(s * 0.75).translate(s * 0.35, POLE_HEIGHT - 0.7, 0.07);
    parts.push(paint(brace, arm));
  }
  // Glass insulators (where the wires hang from)
  for (const x of INSULATORS_TOP) parts.push(paint(new THREE.CylinderGeometry(0.045, 0.06, 0.16, 5).translate(x, POLE_HEIGHT - 0.21, 0), glass));
  for (const x of INSULATORS_LOW) parts.push(paint(new THREE.CylinderGeometry(0.045, 0.06, 0.16, 5).translate(x, POLE_HEIGHT - 0.91, 0), glass));
  const merged = mergeGeometries(parts, false)!;
  for (const p of parts) p.dispose();
  return merged;
}
const INSULATORS_TOP = [-1.15, -0.55, 0.55, 1.15];
const INSULATORS_LOW = [-0.75, 0.75];

/** A fence post, base at y = 0 */
function postGeometry(): THREE.BufferGeometry {
  return paint(new THREE.BoxGeometry(0.1, 1.25, 0.1).translate(0, 0.55, 0), 0x6a5844);
}

export class Lineside {
  readonly group = new THREE.Group();

  constructor(track: RailTrack, opts: LinesideOptions) {
    const wire: number[] = []; // line segment end points (x, y, z pairs)
    this.buildPoles(track, opts, wire);
    this.buildFences(track, opts, wire);
    if (wire.length) {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(wire, 3));
      geo.computeBoundingSphere();
      const lines = new THREE.LineSegments(geo, new THREE.LineBasicMaterial({ color: 0x4a4854, fog: true, depthWrite: false }));
      lines.name = 'lineside-wires';
      this.group.add(lines);
    }
  }

  /**
   * Add a sagging wire from a to b (world space) as `segs` straight pieces.
   * The sag is a parabola, deepest in the middle.
   */
  private static sagWire(out: number[], a: THREE.Vector3, b: THREE.Vector3, sag: number, segs: number): void {
    let px = a.x, py = a.y, pz = a.z;
    for (let s = 1; s <= segs; s++) {
      const t = s / segs;
      const x = a.x + (b.x - a.x) * t;
      const z = a.z + (b.z - a.z) * t;
      const y = a.y + (b.y - a.y) * t - sag * 4 * t * (1 - t);
      out.push(px, py, pz, x, y, z);
      px = x; py = y; pz = z;
    }
  }

  private buildPoles(track: RailTrack, o: LinesideOptions, wire: number[]): void {
    const side = o.clearSide === 1 ? -1 : 1;
    const len = track.totalLength;
    const matrices: THREE.Matrix4[] = [];
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const e = new THREE.Euler();
    const one = new THREE.Vector3(1, 1, 1);
    const p = new THREE.Vector3();
    // Wire attachment points (local) on each pole
    const attach = [
      ...INSULATORS_TOP.map((x) => new THREE.Vector3(x, POLE_HEIGHT - 0.12, 0)),
      ...INSULATORS_LOW.map((x) => new THREE.Vector3(x, POLE_HEIGHT - 0.82, 0)),
    ];
    let prev: THREE.Vector3[] | null = null;
    /** Stand a pole at distance d and hang wires from it to the one before */
    const pole = (d: number, random: () => number, wirePieces: number) => {
      const tp = track.getTrackPoint(d + (random() - 0.5) * 2);
      p.copy(tp.position).addScaledVector(tp.right, side * (POLE_LATERAL + (random() - 0.5) * 0.6));
      if (o.skip(p.x, p.z)) { prev = null; return; } // a gap in the line (crossing, bridge, landmark)
      p.y = o.ground(p.x, p.z) - 0.15;
      // Line the arms up across the track, with a slight random lean (old poles never stand straight)
      e.set((random() - 0.5) * 0.05, Math.atan2(tp.forward.x, tp.forward.z), (random() - 0.5) * 0.06, 'YXZ');
      q.setFromEuler(e);
      const s = 0.92 + random() * 0.14;
      m.compose(p, q, one.set(1, s, 1));
      matrices.push(m.clone());
      const pts = attach.map((a) => a.clone().applyMatrix4(m));
      if (prev) {
        for (let w = 0; w < pts.length; w++) Lineside.sagWire(wire, prev[w], pts[w], 0.45 + (w % 3) * 0.06, wirePieces);
      }
      prev = pts;
    };
    let d = 6;
    for (; d < len - 2; d += POLE_SPACING) pole(d, o.random, 8);
    // On past the far end, then back from the first pole past the start
    for (; d < len + POLES_ON; d += POLE_SPACING) pole(d, o.farRandom, d < len + 150 ? 8 : 3);
    prev = null;
    for (d = 6; d > -POLES_ON; d -= POLE_SPACING) {
      if (d < 6) pole(d, o.farRandom, d > -150 ? 8 : 3);
      else if (matrices.length) prev = attach.map((a) => a.clone().applyMatrix4(matrices[0])); // hang on to the job's first pole
    }
    if (!matrices.length) return;
    const mat = new THREE.MeshLambertMaterial({ vertexColors: true });
    const poles = new THREE.InstancedMesh(poleGeometry(), mat, matrices.length);
    matrices.forEach((mx, i) => poles.setMatrixAt(i, mx));
    poles.instanceMatrix.needsUpdate = true;
    poles.computeBoundingSphere();
    poles.castShadow = true;
    poles.receiveShadow = true;
    poles.name = 'telegraph-poles';
    this.group.add(poles);
  }

  private buildFences(track: RailTrack, o: LinesideOptions, wire: number[]): void {
    const len = track.totalLength;
    const matrices: THREE.Matrix4[] = [];
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const up = new THREE.Vector3(0, 1, 0);
    const one = new THREE.Vector3(1, 1, 1);
    const strands = [0.35, 0.7, 1.05];
    for (const lateral of [FENCE_LEFT, FENCE_RIGHT]) {
      const side = lateral < 0 ? -1 : 1;
      if (o.clearSide === side) continue; // no fence on the beach
      // Fences run in long stretches with gaps between (fields, gates)
      let random = o.random;
      let run = false;
      let runLeft = 0;
      let prev: THREE.Vector3 | null = null;
      const post = (d: number) => {
        runLeft -= FENCE_POST_SPACING;
        if (runLeft <= 0) { run = !run; runLeft = run ? 80 + random() * 220 : 20 + random() * 60; prev = null; }
        if (!run) return;
        const tp = track.getTrackPoint(d);
        const p = tp.position.clone().addScaledVector(tp.right, lateral);
        if (o.skip(p.x, p.z)) { prev = null; return; }
        p.y = o.ground(p.x, p.z) - 0.1;
        q.setFromAxisAngle(up, Math.atan2(tp.forward.x, tp.forward.z) + (random() - 0.5) * 0.2);
        m.compose(p, q, one);
        matrices.push(m.clone());
        if (prev) {
          for (const h of strands) {
            const a = (prev as THREE.Vector3).clone(); a.y += h;
            const b = p.clone(); b.y += h;
            Lineside.sagWire(wire, a, b, 0.04, 1);
          }
        }
        prev = p;
      };
      run = random() < 0.7;
      runLeft = 60 + random() * 200;
      const startsFenced = run;
      let d = 0;
      for (; d < len; d += FENCE_POST_SPACING) post(d);
      // ...and on past the far end, then back past the start
      random = o.farRandom;
      for (; d < len + FENCES_ON; d += FENCE_POST_SPACING) post(d);
      run = startsFenced;
      runLeft = 60 + random() * 200;
      prev = null;
      for (d = 0; d > -FENCES_ON; d -= FENCE_POST_SPACING) post(d);
    }
    if (!matrices.length) return;
    const posts = new THREE.InstancedMesh(postGeometry(), new THREE.MeshLambertMaterial({ vertexColors: true }), matrices.length);
    matrices.forEach((mx, i) => posts.setMatrixAt(i, mx));
    posts.instanceMatrix.needsUpdate = true;
    posts.computeBoundingSphere();
    posts.receiveShadow = true;
    posts.name = 'fence-posts';
    this.group.add(posts);
  }
}
