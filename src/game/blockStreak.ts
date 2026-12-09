/**
 * blockStreak.ts - The "block restored" chime chain (IMPROVEMENTS.md #42).
 * Pure: no Three.js, no DOM (tested in blockStreak.test.ts).
 *
 * A section is made of 5 m blocks. Each block that reaches the target plays a
 * soft bell whose pitch climbs with every block in a row. This file decides
 *   - how strong the celebration is (blockStrength: 0.5 "just made it" ..
 *     1.5 "spot on"), and
 *   - when to ring (BlockStreak): several blocks finishing in the same moment
 *     ring ONE bell (with the strongest flare), and bells are at least
 *     CHIME_GAP seconds apart, so it never turns into a buzz.
 */

/** Shortest time between two block chimes (s) */
export const CHIME_GAP = 0.14;

/**
 * How well a block was finished, as a celebration strength.
 * @param accuracy - fraction of the profile within tolerance (0..1)
 * @param passAt - the accuracy needed to pass (COMPLETION_ACCURACY)
 * @returns 0.5 (just over the line) .. 1.5 (every point on target)
 */
export function blockStrength(accuracy: number, passAt: number): number {
  if (passAt >= 1) return 1.5;
  const t = Math.max(0, Math.min(1, (accuracy - passAt) / (1 - passAt)));
  return 0.5 + t;
}

/** What to play: the chime step (0 = first in a row) and the flare strength */
export interface BlockChime {
  step: number;
  strength: number;
}

export class BlockStreak {
  /** Blocks restored in a row (what the NEXT chime's pitch step will be) */
  step = 0;
  /** Blocks waiting to be announced, and the strongest of them */
  private pending = 0;
  private pendingStrength = 0;
  /** Seconds until another chime may ring */
  private cooldown = 0;

  /** A block just reached its target */
  restored(strength: number): void {
    this.pending++;
    this.pendingStrength = Math.max(this.pendingStrength, strength);
  }

  /** The chain broke (over-grind, overheat, combo lost): next chime starts low again */
  miss(): void {
    this.step = 0;
    this.pending = 0;
    this.pendingStrength = 0;
  }

  /**
   * Call every frame. Returns a chime to play now, or null.
   * Blocks that pile up while the cooldown runs ring together afterwards.
   */
  update(dt: number): BlockChime | null {
    this.cooldown = Math.max(0, this.cooldown - dt);
    if (this.pending === 0 || this.cooldown > 0) return null;
    const chime: BlockChime = { step: this.step, strength: this.pendingStrength };
    this.step += this.pending;
    this.pending = 0;
    this.pendingStrength = 0;
    this.cooldown = CHIME_GAP;
    return chime;
  }
}
