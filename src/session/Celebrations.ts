/**
 * Celebrations - Finishing a section shows up in the world (IMPROVEMENTS.md #46).
 *
 * The payoff of rail grinding is seeing trains run fast on your work, so
 * when a section is finished:
 *   - its slow-order sign spins to CLEAR and is then pulled (tips over and
 *     disappears: world/SlowOrderSigns.ts, started by JobSession)
 *   - work crews and lineside people nearby wave
 *   - a little later a freight runs past at full track speed with a
 *     toot-toot over the fresh rail. Not every time (it would get old):
 *     every 2nd-3rd section, and always for the last one (that one runs
 *     alongside the inspection pass). Timing rule: game/planning.ts.
 *   - a set piece's section finished with 3 stars pays its bonus
 *
 * JobSession.completeSegment announces a finished section on the event bus
 * ('section-complete'); this listens for it.
 */

import type { Game } from '../Game';
import { eventBus } from '../core/EventBus';
import { GAME_SECTION_LENGTH } from '../rail/RailTrack';
import { freightDue, nextFreightGap } from '../game/planning';
import type { SetPieceDirector } from './SetPieceDirector';

/** What JobSession sends with 'section-complete' */
export interface SectionCompleteInfo {
  section: number;
  stars: number;
  /** A practice retry (not scored) */
  practiced: boolean;
  /** The job's last section */
  last: boolean;
}

/** Seconds after the section is done before the freight is sent */
const FREIGHT_DELAY = 0.5;

export class Celebrations {
  /** Sections finished since the last celebration freight, and the gap wanted */
  private sinceFreight = 0;
  private gap = 2;
  /** Seconds until a freight is sent (-1 = none waiting) */
  private freightIn = -1;
  /** The last section is done: send a freight alongside the inspection pass */
  private finale = false;

  constructor(private game: Game, private setPieces: SetPieceDirector) {
    eventBus.on('section-complete', (info) => this.sectionDone(info as SectionCompleteInfo));
  }

  /** A new job */
  reset(): void {
    this.sinceFreight = 0;
    this.gap = 2;
    this.freightIn = -1;
    this.finale = false;
  }

  private sectionDone(info: SectionCompleteInfo): void {
    const g = this.game;
    const mid = g.track.sectionOffset + (info.section + 0.5) * GAME_SECTION_LENGTH;
    // Everyone nearby waves
    g.world.crews?.cheer(mid);
    g.world.bystanders?.cheer(mid);

    // A set piece's section: its bonus for 3 stars
    const bonus = this.setPieces.sectionDone(info.section, info.stars, info.practiced);
    if (bonus) {
      setTimeout(() => g.floatingScore.show(`★★★ ${bonus}`, '#ffd84a', undefined, undefined, 'high'), 1400);
    }

    // The celebration freight
    this.sinceFreight++;
    if (info.last) { this.finale = true; return; }
    if (freightDue(this.sinceFreight, this.gap, false) && this.freightIn < 0) {
      this.freightIn = FREIGHT_DELAY;
    }
  }

  /** Every frame of play */
  update(dt: number): void {
    if (this.freightIn < 0) return;
    this.freightIn -= dt;
    if (this.freightIn > 0) return;
    this.freightIn = -1;
    // (If a train is already passing, wait for the next section instead)
    if (this.game.world.passingTrain.celebratePass(this.game.grinderPosition, 480, 38)) {
      this.sinceFreight = 0;
      this.gap = nextFreightGap(this.gap);
    }
  }

  /**
   * Every frame of the end-of-job inspection pass (the consist runs the line
   * at 25 m/s): the finale freight starts just behind and overtakes it.
   */
  updateInspection(): void {
    if (!this.finale) return;
    this.finale = false;
    this.game.world.passingTrain.celebratePass(this.game.grinderPosition, 70, 38);
  }
}
