/**
 * BlockChimes - "Block restored" moments (IMPROVEMENTS.md #42).
 *
 * A 20 m section is four 5 m blocks of rail. Every time one of them reaches
 * its target profile while you grind it:
 *   - a soft bell rings (audio.blockChime), climbing the scale with each block
 *     in a row; an over-grind, overheat or lost combo starts the scale again
 *   - the sparks flare and the glow pulses (grindEffects.celebrateBlock),
 *     stronger the closer the block is to perfect
 *
 * Same rule as the section pass (rules.ts sectionPasses): accurate enough AND
 * no tall hump left. Blocks that were already fine before you touched them
 * don't ring. The timing (one bell for blocks finishing together, a short
 * gap between bells) is in game/blockStreak.ts.
 *
 * Runs every frame of play (Moments.update), after GrindingController has
 * cut the metal, so it only reads the game.
 */

import type { Game } from '../Game';
import { COMPLETION_ACCURACY, sectionPasses } from '../game/rules';
import { OVERHEAT } from '../game/scoring';
import { BlockStreak, blockStrength } from '../game/blockStreak';
import { RAILS } from './JobSession';

/** How often the blocks are measured (s): plenty for a 5 m block at 1-3 m/s */
const CHECK_EVERY = 0.1;

export class BlockChimes {
  private streak = new BlockStreak();
  /** Blocks (visual segment index) already restored or already fine: never ring again */
  private done = new Set<number>();
  /** Sections whose already-fine blocks have been noted */
  private seeded = new Set<number>();
  private timer = 0;
  /** Combo count last frame (a drop = combo lost = the scale starts again) */
  private lastCombo = 0;

  constructor(private game: Game) {}

  /** A new job (or a restart): forget every block */
  reset(): void {
    this.streak = new BlockStreak();
    this.done.clear();
    this.seeded.clear();
    this.timer = 0;
    this.lastCombo = 0;
  }

  /** Every frame of play */
  update(dt: number): void {
    const g = this.game;
    const s = g.session;

    // Misses: over-grinding (blue sparks), overheating, or the combo breaking
    const combo = s.combo.count;
    if ((g.isGrinding && g.grindEffects.sparkMode === 'over') || g.stoneHeat >= OVERHEAT || combo < this.lastCombo) {
      this.streak.miss();
    }
    this.lastCombo = combo;

    // Ring a bell (if one is due)
    const chime = this.streak.update(dt);
    if (chime) {
      if (g.audioReady) g.audio.blockChime(chime.step);
      g.grindEffects.celebrateBlock(chime.strength);
    }

    this.timer += dt;
    if (this.timer < CHECK_EVERY) return;
    this.timer = 0;
    if (!g.isGrinding) return;
    const sec = g.track.getSectionIndex(g.grinderPosition);
    if (sec < 0) return;

    // First visit: blocks that already meet the target don't count
    const seeding = !this.seeded.has(sec);
    if (seeding) this.seeded.add(sec);

    for (const vi of g.track.getSegmentsForSection(sec)) {
      if (this.done.has(vi) || vi >= g.track.leftSegments.length) continue;
      const accuracy = this.blockAccuracy(vi);
      if (accuracy < 0) continue; // not there yet
      this.done.add(vi);
      if (!seeding) this.streak.restored(blockStrength(accuracy, COMPLETION_ACCURACY));
    }
  }

  /**
   * How good one 5 m block is if it passes (worst of its two rails, 0..1),
   * or -1 if it doesn't pass yet.
   */
  private blockAccuracy(vi: number): number {
    const g = this.game;
    const target = g.targetProfile;
    let worst = 1;
    let hump = 0;
    for (const rail of RAILS) {
      // (compare() reuses one result object: read it straight away)
      const cmp = g.track.getProfile(vi, rail).compare(target);
      worst = Math.min(worst, cmp.withinTolerance);
      for (const d of cmp.pointDeviations) if (d > hump) hump = d;
    }
    return sectionPasses(worst, hump, target.tolerance) && worst > COMPLETION_ACCURACY ? worst : -1;
  }
}
