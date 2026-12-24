/**
 * Signals - The lamps in the railway signals beside (and above) the line.
 *
 * A signal guards the stretch of track beyond it. While a train is anywhere
 * on that stretch it shows red; otherwise green. So as a freight runs past,
 * the signal drops to red behind its locomotive, and clears again once the
 * train is out of sight down the line. Only one lamp is ever lit.
 *
 * The posts are built with the scenery (Environment, Landmarks); this class
 * draws just the lamps: one InstancedMesh, so one draw call for all of them.
 */

import * as THREE from 'three';

export interface SignalHead {
  /** Where it stands: distance along the track (m) */
  dist: number;
  /** Which track it's for: yours, or the freight track next to it */
  track: 'main' | 'next';
  /** The two lamps' places in the world */
  green: THREE.Vector3;
  red: THREE.Vector3;
}

/** A stretch of track with a train on it (distances along the track, either way round) */
export interface TrainOn { front: number; rear: number }

/** Length of track each signal guards (m) */
export const SIGNAL_BLOCK = 700;

/** Is the stretch beyond the signal clear? (Pure logic, unit-tested) */
export function signalIsGreen(dist: number, train: TrainOn | null): boolean {
  if (!train) return true;
  const from = Math.min(train.front, train.rear), to = Math.max(train.front, train.rear);
  return to < dist || from > dist + SIGNAL_BLOCK;
}

// (green is brighter than 1, so it glows a little. Red must stay low: the
// picture's colour processing turns a bright red orange)
const GREEN_LIT = new THREE.Color(0.25, 2.2, 0.6);
const RED_LIT = new THREE.Color(0.45, 0, 0);
const GREEN_DARK = new THREE.Color(0.02, 0.06, 0.03);
const RED_DARK = new THREE.Color(0.07, 0.02, 0.02);

export class Signals {
  readonly mesh: THREE.InstancedMesh;
  /** What each signal shows now (null = not set yet) */
  private green: (boolean | null)[];

  constructor(private heads: SignalHead[]) {
    this.green = heads.map(() => null);
    this.mesh = new THREE.InstancedMesh(new THREE.SphereGeometry(0.16, 8, 6),
      new THREE.MeshBasicMaterial({ color: 0xffffff }), Math.max(1, heads.length * 2));
    this.mesh.count = heads.length * 2;
    this.mesh.name = 'signal-lamps';
    const m = new THREE.Matrix4();
    heads.forEach((h, i) => {
      this.mesh.setMatrixAt(i * 2, m.makeTranslation(h.green.x, h.green.y, h.green.z));
      this.mesh.setMatrixAt(i * 2 + 1, m.makeTranslation(h.red.x, h.red.y, h.red.z));
    });
    this.mesh.instanceMatrix.needsUpdate = true;
    this.mesh.computeBoundingSphere();
    this.update(null, null);
  }

  /**
   * @param main - the train on your track (your own), @param next - the one on the freight track
   */
  update(main: TrainOn | null, next: TrainOn | null): void {
    let changed = false;
    this.heads.forEach((h, i) => {
      const green = signalIsGreen(h.dist, h.track === 'main' ? main : next);
      if (green === this.green[i]) return;
      this.green[i] = green;
      this.mesh.setColorAt(i * 2, green ? GREEN_LIT : GREEN_DARK);
      this.mesh.setColorAt(i * 2 + 1, green ? RED_DARK : RED_LIT);
      changed = true;
    });
    if (changed && this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
  }
}
