/**
 * RailTrack - Manages a full track that follows a curved spline path
 * with superelevation (banking) on curves.
 *
 * The track is defined as a CatmullRom spline through control points.
 * Rail segments, ties, and ballast are placed along the curve with
 * proper rotation and banking angles.
 *
 * THE LINE DOESN'T STOP AT THE JOB. Your sections are a stretch of a railway
 * that goes on in both directions, so the track carries on for RUN_ON metres
 * past each end (distances below 0 and above totalLength). Nothing there is
 * scored: it's the rest of the line, running off into the haze.
 *
 * Scale: 1 scene unit ≈ 1 meter.
 */

import * as THREE from 'three';
import { RailProfile } from './RailProfile';
import { RailSegment, getGrindMarkTexture } from './RailSegment';
import { RailBatch } from './RailBatch';
import { createBallastGeometry, createBallastMaterial } from '../world/trackBed';
import { disposeObject3D } from '../core/dispose';
import { part, runNow, type Steps } from '../core/slices';
import { fitCopies, fitStrip } from '../core/inView';
import { seededRandom } from '../game/defects';

const GAUGE_WIDTH = 1.6;
export const VISUAL_SEGMENT_LENGTH = 5; // must match RailSegment.SEGMENT_LENGTH
export const GAME_SECTION_LENGTH = 20;  // gameplay sections (scoring, defects)
const TIE_SPACING = 0.6;

/** How far the railway carries on past each end of the job (m): out into the haze */
export const RUN_ON = 700;
/** ...and how much of that is drawn in full detail (beyond it nobody could tell) */
const RUN_ON_RAILS = 100;
const RUN_ON_TIES = 260;
/** A bend at the end of the job straightens out (and its banking eases) over this distance (m) */
const RUN_ON_STRAIGHTEN = 180;
const RUN_ON_UNBANK = 40;

export interface TrackPoint {
  position: THREE.Vector3;
  forward: THREE.Vector3;   // tangent direction
  up: THREE.Vector3;        // up direction (tilted for banking)
  right: THREE.Vector3;     // lateral direction
  bank: number;             // superelevation angle in radians
  t: number;                // parameter along curve [0, 1]
}

export class RailTrack {
  readonly group: THREE.Group;
  /** Ties, ballast and far rails, freed in dispose() */
  private bedMeshes: THREE.Object3D[] = [];
  readonly leftSegments: RailSegment[] = [];
  readonly rightSegments: RailSegment[] = [];
  readonly leftProfiles: RailProfile[] = [];
  readonly rightProfiles: RailProfile[] = [];

  /** All rail segments in one mesh (see RailBatch) */
  private batch!: RailBatch;
  /** Segments that are cooling down or flashing (the only ones updated per frame) */
  private activeSegments = new Set<RailSegment>();

  // getTrackPoint lookup table: the spline sampled every LUT_STEP metres,
  // built once. (Asking the spline directly means an arc-length search plus
  // several new vectors per call — and the game makes ~130 calls a frame.)
  private static readonly LUT_STEP = 0.25;
  private lutPos!: Float32Array;   // x, y, z per sample
  private lutFwd!: Float32Array;   // unit tangent per sample
  private lutCount = 0;
  /** Number of samples before distance 0 (the run-on at the start) */
  private static readonly LUT_BEFORE = RUN_ON / RailTrack.LUT_STEP;
  // Results come from a small rotating pool, so a couple of calls in a row
  // (e.g. front and rear bogie) don't overwrite each other
  private static readonly POOL = 16;
  private tpPool: TrackPoint[] = [];
  private tpNext = 0;
  private _tpWorldUp = new THREE.Vector3(0, 1, 0);
  private _tpBankQuat = new THREE.Quaternion();

  /** The spline path the track follows */
  readonly path: THREE.CatmullRomCurve3;
  /** Length of the job's own track (m). The line itself runs on past both ends: see RUN_ON */
  readonly totalLength: number;
  /** Number of visual segments (short, for smooth curves) */
  readonly segmentCount: number;
  /** Number of game sections (longer, for scoring/defects) */
  readonly sectionCount: number;
  /** Distance along track where game sections begin (lead-in before first section) */
  readonly sectionOffset: number;

  /** Banking angle at each control point (radians). Positive = right rail higher. */
  private bankAngles: number[];

  /**
   * @param later - don't build the rails, ties and ballast yet: the caller
   *   does that with build(), a bit per frame (see core/slices.ts)
   */
  constructor(controlPoints: THREE.Vector3[], bankAngles?: number[], maxSections?: number, sectionOffset: number = 0, later = false) {
    this.group = new THREE.Group();

    this.path = new THREE.CatmullRomCurve3(controlPoints, false, 'catmullrom', 0.3);
    this.path.arcLengthDivisions = 1000;
    this.totalLength = this.path.getLength();
    this.segmentCount = Math.max(1, Math.floor(this.totalLength / VISUAL_SEGMENT_LENGTH));
    // If maxSections specified, cap the game section count (extra track is just run-out)
    const computedSections = Math.max(1, Math.floor(this.totalLength / GAME_SECTION_LENGTH));
    this.sectionCount = maxSections ? Math.min(computedSections, maxSections) : computedSections;
    this.sectionOffset = sectionOffset;

    // Default banking: compute from curvature
    this.bankAngles = bankAngles ?? this.computeBankAngles(controlPoints.length);
    this.buildLookup();
    if (!later) runNow(this.build());
  }

  /** Build all track elements along the curve */
  *build(): Steps {
    yield* part(this.buildRails(), 0, 0.7);
    this.buildTies();
    yield 0.9;
    this.buildBallast();
  }

  /** Sample the whole line once: the run-on, the job's spline, the run-on (see getTrackPoint) */
  private buildLookup(): void {
    const step = RailTrack.LUT_STEP;
    const before = RailTrack.LUT_BEFORE;
    const n = Math.ceil((this.totalLength + RUN_ON) / step) + 1 + before;
    this.lutCount = n;
    this.lutPos = new Float32Array(n * 3);
    this.lutFwd = new Float32Array(n * 3);
    const put = (i: number, p: THREE.Vector3, f: THREE.Vector3) => {
      this.lutPos[i * 3] = p.x; this.lutPos[i * 3 + 1] = p.y; this.lutPos[i * 3 + 2] = p.z;
      this.lutFwd[i * 3] = f.x; this.lutFwd[i * 3 + 1] = f.y; this.lutFwd[i * 3 + 2] = f.z;
    };
    const p = new THREE.Vector3(), f = new THREE.Vector3();
    const last = Math.floor(this.totalLength / step); // last sample on the spline itself
    for (let i = 0; i <= last; i++) {
      const t = Math.min(1, (i * step) / this.totalLength);
      this.path.getPointAt(t, p);
      this.path.getTangentAt(t, f).normalize();
      put(before + i, p, f);
    }
    // Past each end: carry on the way the track was heading, easing out of
    // any bend until it runs straight up the map (+z), like the routes do
    for (const dir of [-1, 1]) {
      this.path.getPointAt(dir < 0 ? 0 : 1, p);
      this.path.getTangentAt(dir < 0 ? 0 : 1, f);
      const heading = Math.atan2(f.x, f.z);
      let u = 0; // metres past the end
      const end = dir < 0 ? 0 : this.totalLength;
      for (let i = dir < 0 ? before - 1 : before + last + 1; i >= 0 && i < n; i += dir) {
        const next = ((i - before) * step - end) * dir;
        const ease = Math.min(1, next / RUN_ON_STRAIGHTEN);
        const h = heading * (1 - ease * ease * (3 - 2 * ease));
        f.set(Math.sin(h), 0, Math.cos(h));
        p.addScaledVector(f, dir * (next - u));
        u = next;
        put(i, p, f);
      }
    }
    for (let i = 0; i < RailTrack.POOL; i++) {
      this.tpPool.push({
        position: new THREE.Vector3(), forward: new THREE.Vector3(),
        up: new THREE.Vector3(), right: new THREE.Vector3(), bank: 0, t: 0,
      });
    }
  }

  /**
   * Get a point along the track at a given distance from the start. Below 0
   * and past totalLength you get the rest of the line, up to RUN_ON metres out.
   * Interpolated from a table sampled every 25 cm (error well under a millimetre).
   * NOTE: the returned object is reused after 16 more calls — copy anything
   * you need to keep.
   */
  getTrackPoint(distance: number): TrackPoint {
    const d = Math.max(-RUN_ON, Math.min(this.totalLength + RUN_ON, distance));
    const t = Math.max(0, Math.min(1, d / this.totalLength));
    const f = Math.min(this.lutCount - 1.000001, d / RailTrack.LUT_STEP + RailTrack.LUT_BEFORE);
    const i = Math.floor(f), k = f - i;
    const a = i * 3, b = a + 3;
    const P = this.lutPos, F = this.lutFwd;

    const tp = this.tpPool[this.tpNext];
    this.tpNext = (this.tpNext + 1) % RailTrack.POOL;
    tp.position.set(P[a] + (P[b] - P[a]) * k, P[a + 1] + (P[b + 1] - P[a + 1]) * k, P[a + 2] + (P[b + 2] - P[a + 2]) * k);
    const forward = tp.forward.set(F[a] + (F[b] - F[a]) * k, F[a + 1] + (F[b + 1] - F[a + 1]) * k, F[a + 2] + (F[b + 2] - F[a + 2]) * k).normalize();

    const right = tp.right.crossVectors(this._tpWorldUp, forward).normalize();
    const up = tp.up.crossVectors(forward, right).normalize();

    // Apply banking
    const past = Math.max(-d, d - this.totalLength, 0);
    const bank = this.getBankAtT(t) * Math.max(0, 1 - past / RUN_ON_UNBANK);
    this._tpBankQuat.setFromAxisAngle(forward, bank);
    up.applyQuaternion(this._tpBankQuat);
    right.applyQuaternion(this._tpBankQuat);
    tp.bank = bank;
    tp.t = t;
    return tp;
  }

  /**
   * Update the rail segments that are animating (hot rail cooling down,
   * completion flash). Idle segments are skipped entirely.
   */
  updateSegments(dt: number): void {
    for (const seg of this.activeSegments) {
      if (!seg.update(dt)) this.activeSegments.delete(seg);
    }
  }

  /** Get the visual segment index for a distance along the track */
  getSegmentIndex(distance: number): number {
    return Math.max(0, Math.min(this.segmentCount - 1,
      Math.floor(distance / VISUAL_SEGMENT_LENGTH)));
  }

  /** Get the game section index (for scoring/defects) for a distance */
  /**
   * Which game section a track distance falls in.
   * Returns -1 for the lead-in and run-out track outside the scored sections,
   * so grinding there can't count toward (or complete) a section.
   */
  getSectionIndex(distance: number): number {
    const idx = Math.floor((distance - this.sectionOffset) / GAME_SECTION_LENGTH);
    return idx >= 0 && idx < this.sectionCount ? idx : -1;
  }

  /** Get all visual segment indices that belong to a game section */
  getSegmentsForSection(sectionIndex: number): number[] {
    const ratio = Math.round(GAME_SECTION_LENGTH / VISUAL_SEGMENT_LENGTH);
    const start = Math.round(this.sectionOffset / VISUAL_SEGMENT_LENGTH) + sectionIndex * ratio;
    const indices: number[] = [];
    for (let i = start; i < start + ratio && i < this.segmentCount; i++) {
      indices.push(i);
    }
    return indices;
  }

  getProfile(segmentIndex: number = 0, rail: 'left' | 'right' = 'left'): RailProfile {
    const profiles = rail === 'left' ? this.leftProfiles : this.rightProfiles;
    return profiles[Math.max(0, Math.min(segmentIndex, profiles.length - 1))];
  }

  rebuildSegment(segmentIndex: number = 0, rail: 'left' | 'right' = 'left'): void {
    const segments = rail === 'left' ? this.leftSegments : this.rightSegments;
    const profiles = rail === 'left' ? this.leftProfiles : this.rightProfiles;
    const idx = Math.max(0, Math.min(segmentIndex, segments.length - 1));
    segments[idx].setProfile(profiles[idx]);
  }

  /** Compute banking angles from track curvature at evenly spaced points */
  private computeBankAngles(count: number): number[] {
    const angles: number[] = [];
    const sampleStep = 0.001;

    for (let i = 0; i < count; i++) {
      const t = i / (count - 1);
      // Approximate curvature from tangent change
      const t0 = Math.max(0, t - sampleStep);
      const t1 = Math.min(1, t + sampleStep);
      const tan0 = this.path.getTangentAt(t0);
      const tan1 = this.path.getTangentAt(t1);

      // Cross product magnitude indicates how much the tangent is turning
      const cross = new THREE.Vector3().crossVectors(tan0, tan1);
      // Sign: positive y component means turning left, negative means right
      const curvature = cross.y / (2 * sampleStep);

      // Superelevation proportional to curvature, clamped
      // Real railroads bank up to ~6 inches (150mm) over gauge width
      // At our scale that's about 6 degrees max
      const maxBank = 0.12; // ~7 degrees in radians
      const bank = Math.max(-maxBank, Math.min(maxBank, curvature * 2.0));
      angles.push(bank);
    }

    return angles;
  }

  /** Interpolate bank angle at parameter t along the curve */
  private getBankAtT(t: number): number {
    if (this.bankAngles.length < 2) return 0;
    const f = t * (this.bankAngles.length - 1);
    const i = Math.floor(f);
    const frac = f - i;
    const a = this.bankAngles[Math.min(i, this.bankAngles.length - 1)];
    const b = this.bankAngles[Math.min(i + 1, this.bankAngles.length - 1)];
    return a + (b - a) * frac;
  }

  /**
   * Build the rails: one RailSegment per 5 m per rail, all drawn together by
   * a single RailBatch. Slots 0..n-1 are the left rail, n..2n-1 the right.
   */
  private *buildRails(): Steps {
    const transforms: THREE.Matrix4[] = [];
    const basis = new THREE.Matrix4();
    const quat = new THREE.Quaternion();
    const one = new THREE.Vector3(1, 1, 1);
    const pos = new THREE.Vector3();
    const addSegment = (lateralDir: number, i: number) => {
      const tp = this.getTrackPoint(i * VISUAL_SEGMENT_LENGTH);
      // Offset laterally from the track centre, aligned with direction and banking
      pos.copy(tp.position).addScaledVector(tp.right, lateralDir * GAUGE_WIDTH / 2);
      quat.setFromRotationMatrix(basis.makeBasis(tp.right, tp.up, tp.forward));
      transforms.push(new THREE.Matrix4().compose(pos, quat, one));
    };
    for (const lateralDir of [-1, 1]) {
      for (let i = 0; i < this.segmentCount; i++) addSegment(lateralDir, i);
    }
    // The first stretch past each end: the same rail (it has to match right
    // where the job's own rail stops), in slots 2n and up
    const more = RUN_ON_RAILS / VISUAL_SEGMENT_LENGTH;
    for (const lateralDir of [-1, 1]) {
      for (let i = 1; i <= more; i++) {
        addSegment(lateralDir, -i);
        addSegment(lateralDir, this.segmentCount - 1 + i);
      }
    }

    const pointCount = new RailProfile().points.length;
    yield 0.1;
    this.batch = new RailBatch(transforms, VISUAL_SEGMENT_LENGTH, pointCount, getGrindMarkTexture(), this.segmentCount);
    const activate = (seg: RailSegment) => this.activeSegments.add(seg);
    for (let i = 0; i < this.segmentCount; i++) {
      const lp = new RailProfile(), rp = new RailProfile();
      this.leftProfiles.push(lp);
      this.rightProfiles.push(rp);
      this.leftSegments.push(new RailSegment(lp, this.batch, i, activate));
      this.rightSegments.push(new RailSegment(rp, this.batch, this.segmentCount + i, activate));
      if (i % 20 === 19) yield 0.2 + 0.6 * (i / this.segmentCount);
    }
    yield 0.8;
    const plain = new RailProfile();
    for (let slot = this.segmentCount * 2; slot < transforms.length; slot++) new RailSegment(plain, this.batch, slot);
    this.batch.finishBuild();
    fitStrip(this.batch.railMesh, 20, 0.1); // (10 cm: grinding takes a little off the top)
    this.group.add(this.batch.railMesh, this.batch.shineMesh);
    this.buildFarRails(this.segmentCount * VISUAL_SEGMENT_LENGTH + RUN_ON_RAILS);
  }

  /**
   * The rails from there out to the haze: two thin steel strips per end. From
   * 100 m away the full rail shape would only cost time, it can't be seen.
   * @param after - where the detailed rail stops at the far end (m)
   */
  private buildFarRails(after: number): void {
    const positions: number[] = [];
    const indices: number[] = [];
    const STEP = 10;
    // Across the rail (m from its middle, m above its foot): side, top, side
    const shape = [[-0.035, -0.2], [-0.035, 0], [0.035, 0], [0.035, -0.2]];
    const p = new THREE.Vector3();
    for (const [from, to] of [[-RUN_ON, -RUN_ON_RAILS], [after, this.totalLength + RUN_ON]]) {
      const count = Math.ceil((to - from) / STEP);
      for (const side of [-1, 1]) {
        for (let i = 0; i <= count; i++) {
          const tp = this.getTrackPoint(Math.min(to, from + i * STEP));
          const base = positions.length / 3;
          for (const [x, y] of shape) {
            p.copy(tp.position).addScaledVector(tp.right, side * GAUGE_WIDTH / 2 + x);
            positions.push(p.x, p.y + y, p.z);
          }
          if (i === count) continue;
          for (let k = 0; k < 3; k++) indices.push(base + k, base + k + 4, base + k + 1, base + k + 1, base + k + 4, base + k + 5);
        }
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setIndex(indices);
    geo.computeVertexNormals();
    const far = new THREE.Mesh(geo, new THREE.MeshLambertMaterial({ color: 0x8a8078 }));
    far.name = 'far-rails';
    this.group.add(far);
    this.bedMeshes.push(far);
  }

  /**
   * Place ties along the curve. One InstancedMesh = one draw call for all
   * ~700 ties (instead of 700 separate meshes). Each tie gets a slightly
   * different wood tone so the track doesn't look copy-pasted.
   */
  private buildTies(): void {
    const tieGeometry = new THREE.BoxGeometry(GAUGE_WIDTH + 1.0, 0.12, 0.18);
    const tieMaterial = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.9, metalness: 0.0 });

    const tieCount = Math.floor(this.totalLength / TIE_SPACING);
    const more = Math.round(RUN_ON_TIES / TIE_SPACING); // past each end
    const ties = new THREE.InstancedMesh(tieGeometry, tieMaterial, tieCount + more * 2);
    // (the run-on has its own random numbers, so it never changes the job's own look)
    const farRandom = seededRandom(4711);
    const matrix = new THREE.Matrix4();
    const basis = new THREE.Matrix4();
    const quat = new THREE.Quaternion();
    const pos = new THREE.Vector3();
    const one = new THREE.Vector3(1, 1, 1);
    const tone = new THREE.Color();
    for (let i = 0; i < ties.count; i++) {
      const random = i < tieCount ? Math.random : farRandom;
      // the job's ties first, then the ones past the far end, then before the start
      const k = i < tieCount + more ? i : tieCount + more - 1 - i;
      const tp = this.getTrackPoint(k * TIE_SPACING);
      pos.copy(tp.position);
      pos.y -= 0.30;
      // Align tie perpendicular to track direction with banking
      quat.setFromRotationMatrix(basis.makeBasis(tp.right, tp.up, tp.forward));
      ties.setMatrixAt(i, matrix.compose(pos, quat, one));
      // Weathered wood: brown with random lightness / greyness
      tone.setHSL(0.07 + random() * 0.03, 0.22 + random() * 0.15, 0.2 + random() * 0.1, THREE.SRGBColorSpace);
      ties.setColorAt(i, tone);
    }
    ties.instanceMatrix.needsUpdate = true;
    ties.receiveShadow = true;
    fitCopies(ties); // only draw the ones in view
    this.group.add(ties);
    this.bedMeshes.push(ties);
  }

  /**
   * Ballast: the sloped bed of crushed stone under the ties, built from
   * textured trapezoid "prism" pieces that follow the curve (one draw call).
   */
  /** The ballast's material (Game makes it darker and glossier when wet) */
  ballastMaterial: THREE.MeshStandardMaterial | null = null;

  private buildBallast(): void {
    const chunkLength = 5;            // metres per piece
    const pieceLength = chunkLength + 0.3; // slight overlap hides seams on curves
    const geometry = createBallastGeometry(GAUGE_WIDTH + 1.4, GAUGE_WIDTH + 3.0, 0.4, pieceLength);
    const material = createBallastMaterial(0xe6e0d6);
    this.ballastMaterial = material;

    // (all the way out: from far off, the bed is what you see of a railway)
    const first = -RUN_ON / chunkLength;
    const chunkCount = Math.floor((this.totalLength + RUN_ON) / chunkLength) - first;
    const ballast = new THREE.InstancedMesh(geometry, material, chunkCount);
    const matrix = new THREE.Matrix4();
    const basis = new THREE.Matrix4();
    const quat = new THREE.Quaternion();
    const pos = new THREE.Vector3();
    const one = new THREE.Vector3(1, 1, 1);
    for (let i = 0; i < chunkCount; i++) {
      const tp = this.getTrackPoint((first + i) * chunkLength + chunkLength / 2);
      pos.copy(tp.position);
      pos.y -= 0.33; // top of the stones just under the tie tops
      quat.setFromRotationMatrix(basis.makeBasis(tp.right, tp.up, tp.forward));
      ballast.setMatrixAt(i, matrix.compose(pos, quat, one));
    }
    ballast.instanceMatrix.needsUpdate = true;
    ballast.receiveShadow = true;
    fitCopies(ballast);
    this.group.add(ballast);
    this.bedMeshes.push(ballast);
  }

  dispose(): void {
    this.batch.dispose();
    this.activeSegments.clear();
    // Ties and ballast (instanced meshes this track owns)
    for (const m of this.bedMeshes) disposeObject3D(m);
  }
}
