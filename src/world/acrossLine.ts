/**
 * AcrossLine - A road or a river that crosses the railway and carries on to
 * the horizon on both sides.
 *
 * Near the track it is dead straight and square to the rails (the gates,
 * bridge and crossing panels are built for that). Further out it eases round
 * until it runs straight across the map. That matters for the ground: its
 * grid has rows straight across the map too, so a river bed or a level road
 * can follow one row instead of cutting diagonally through big triangles.
 *
 * Pure maths (no Three.js), so it can be unit-tested.
 */

export interface AcrossOptions {
  /** Where it crosses the main track (world x, z) */
  x: number;
  z: number;
  /** The track's "right" there (unit length) */
  rightX: number;
  rightZ: number;
  /** It stays dead straight for this many metres either side of the track */
  straight: number;
  /** How far it wanders off its line further out (m): rivers do, roads don't */
  wander?: number;
  /** Where in its wandering it starts (0..1), so no two rivers look the same */
  phase?: number;
}

/** It has stopped turning about this many metres after the straight part */
const EASE = 60;

/** 0..1 with soft ends */
function smooth01(t: number): number {
  const c = Math.min(1, Math.max(0, t));
  return c * c * (3 - 2 * c);
}

export interface AcrossPoint { x: number; z: number }

export class AcrossLine {
  private readonly slope: number;
  /** Which way world x goes as you walk out to the right (+1 or -1) */
  private readonly sign: number;
  /** The straight part, measured along world x */
  private readonly straightX: number;
  /** The furthest its z ever gets from o.z, and how much longer "along z" can be than "straight across" (for farFrom) */
  private readonly mostOff: number;
  private readonly steepest: number;

  constructor(private readonly o: AcrossOptions) {
    this.sign = o.rightX >= 0 ? 1 : -1;
    // Measured flat: on banked track "right" points a little downhill, which
    // made it up to 1% short, and the road join the far road in the wrong place
    const flat = Math.hypot(o.rightX, o.rightZ) || 1;
    // (a railway that ran straight across the map would divide by zero)
    const across = Math.max(0.2, Math.abs(o.rightX) / flat) * this.sign;
    this.slope = o.rightZ / flat / across;
    this.straightX = o.straight * Math.abs(across);
    const wander = Math.abs(o.wander ?? 0);
    this.mostOff = Math.abs(this.slope) * (this.straightX + EASE) + wander;
    // (its bends: how steep the sine in centreZ can get, plus its soft start and end)
    this.steepest = Math.hypot(1, Math.abs(this.slope) + wander * (1 / 90 + 1.5 / 90 + 1.5 / 110));
  }

  /** z of its centre line at a world x */
  private centreZ(x: number): number {
    const o = this.o;
    const dx = x - o.x;
    const a = Math.abs(dx), s = Math.sign(dx);
    let z = o.z + this.slope * s * (a <= this.straightX ? a
      : this.straightX + EASE * Math.tanh((a - this.straightX) / EASE));
    if (o.wander) {
      // It starts to wander once clear of the bridge, and settles down again
      // further out, where the ground's grid is too coarse to follow a bend
      const w = smooth01((a - this.straightX) / 90) * (1 - smooth01((a - 150) / 110));
      z += o.wander * Math.sin(dx / 90 + (o.phase ?? 0) * Math.PI * 2) * w;
    }
    return z;
  }

  /** The point `out` metres to the right of the track (negative = left) */
  pointAt(out: number): AcrossPoint {
    const a = Math.abs(out);
    const straight = this.o.straight;
    const alongX = a <= straight ? a * (this.straightX / straight) : this.straightX + (a - straight);
    const x = this.o.x + Math.sign(out) * this.sign * alongX;
    return { x, z: this.centreZ(x) };
  }

  /** How far out to the right of the track a spot is, following the line (the reverse of pointAt) */
  outAt(x: number): number {
    const dx = (x - this.o.x) * this.sign;
    const a = Math.abs(dx);
    const out = a <= this.straightX ? a * (this.o.straight / this.straightX) : this.o.straight + (a - this.straightX);
    return Math.sign(dx) * out;
  }

  /**
   * Quick check, much cheaper than distanceTo: is a spot at this z certainly
   * more than `metres` from the line, whatever its x? (false = maybe not)
   */
  farFrom(z: number, metres: number): boolean {
    return Math.abs(z - this.o.z) > this.mostOff + metres * this.steepest;
  }

  /** Metres from (x, z) to the centre line */
  distanceTo(x: number, z: number): number {
    const slope = (this.centreZ(x + 1) - this.centreZ(x - 1)) / 2;
    return Math.abs(z - this.centreZ(x)) / Math.sqrt(1 + slope * slope);
  }
}
